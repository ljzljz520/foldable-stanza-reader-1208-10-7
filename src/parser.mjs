// Incremental parser for the raw markup stream.
//
// Markup grammar (ASCII markers, never legal inside verse text):
//   <<S:<id>>>            open stanza/scene with proofread id (the id is a
//                         positive integer; ids may be non-sequential after a
//                         split)
//   <<E>>                 close the current stanza/scene
//   <<SPLIT:<newId>>>     split the current stanza: the next content byte
//                         starts a new stanza while the stream is continuous
//
// Role-rehearsal markers (director annotations, see src/roles.mjs):
//   <<CAST:<roleId>:<actor>>>  bind a role number to an actor in this scene
//   <<R:<roleId>[:<actor>]>>>  the following line is spoken solo by that role
//   <<C:<roleA>:<roleB>>>      open a chorus block for two role numbers
//   <<CE>>                     close the chorus block (the last line is the
//                              shared tail)
//   <<D>>                      the following line is a stage direction
//
// The parser works on raw UTF-8 bytes. A chunk may end inside a multi-byte
// character or inside a marker; unconsumed bytes are retained and rescanned
// when the continuation arrives. No stanza is created or finalized until a
// marker is fully received, so a half-delivered SPLIT/S instruction cannot
// mutate stanza state.

import { decodeBytes } from './utf8.mjs';

const MARKER_START = [0x3c, 0x3c]; // '<<'
const MARKER_END = [0x3e, 0x3e]; // '>>'

export class IncompleteMarkerError extends Error {
  constructor(pendingBytes) {
    super('stream ended while a markup marker was still pending');
    this.name = 'IncompleteMarkerError';
    this.pendingBytes = pendingBytes;
  }
}

export class MarkupError extends Error {}

function indexOfCloseMarker(buf, from) {
  for (let i = from; i + 1 < buf.length; i += 1) {
    if (buf[i] === MARKER_END[0] && buf[i + 1] === MARKER_END[1]) return i;
  }
  return -1;
}

export class StreamingParser {
  // handlers: { onText, onOpen, onClose, onSplit }
  // Every handler receives the absolute raw byte offset at which the event
  // boundary sits, so callers can prove chunked and whole-stream equivalence.
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.pending = new Uint8Array(0);
    this.rawOffset = 0; // bytes of the input stream already consumed
    this.open = false;
    this.openId = null;
  }

  push(chunk) {
    const merged = new Uint8Array(this.pending.length + chunk.length);
    merged.set(this.pending, 0);
    merged.set(chunk, this.pending.length);
    let pos = 0;

    while (pos < merged.length) {
      const b = merged[pos];
      if (b === MARKER_START[0]) {
        // A lone '<' that never becomes '<<' is ordinary verse text.
        if (pos + 1 === merged.length) break; // wait for the next byte
        if (merged[pos + 1] !== MARKER_START[1]) {
          this.#emitText(merged, pos, pos + 1);
          pos += 1;
          continue;
        }
        const closeAt = indexOfCloseMarker(merged, pos + 2);
        if (closeAt === -1) break; // incomplete marker: wait for continuation
        const body = this.#parseBody(merged, pos, closeAt);
        this.#dispatch(body, this.rawOffset + pos, this.rawOffset + closeAt + 2);
        pos = closeAt + 2;
      } else {
        let next = pos + 1;
        while (next < merged.length && merged[next] !== MARKER_START[0]) next += 1;
        this.#emitText(merged, pos, next);
        pos = next;
      }
    }

    // Retain only the unconsumed tail; everything before it is accounted for.
    this.pending = merged.subarray(pos);
    this.rawOffset += pos;
  }

  finish() {
    if (this.pending.length > 0) {
      // If the tail itself looks like the start of a marker, the stream was
      // cut mid-instruction. Anything else is just trailing verse text.
      if (
        this.pending[0] === MARKER_START[0] &&
        (this.pending.length === 1 || this.pending[1] === MARKER_START[1])
      ) {
        throw new IncompleteMarkerError(this.pending.slice());
      }
      this.#emitText(this.pending, 0, this.pending.length);
      const tail = this.pending.length;
      this.pending = new Uint8Array(0);
      this.rawOffset += tail;
    }
    if (this.open) throw new MarkupError('stream ended before the current stanza was closed');
  }

  #emitText(buf, start, end) {
    if (end <= start) return;
    this.handlers.onText?.(buf.subarray(start, end), this.rawOffset + start);
  }

  #parseBody(buf, start, closeAt) {
    const body = decodeBytes(buf.subarray(start + 2, closeAt));
    const eq = body.indexOf(':');
    const kind = eq === -1 ? body : body.slice(0, eq);
    const arg = eq === -1 ? null : body.slice(eq + 1);

    if (kind === 'S' || kind === 'SPLIT') {
      if (!/^[1-9][0-9]*$/.test(arg ?? '')) {
        throw new MarkupError(`markup marker <<${body}>> needs a positive integer id`);
      }
      return { kind, id: Number(arg) };
    }
    if (kind === 'E') {
      if (arg !== null) throw new MarkupError('the <<E>> marker takes no argument');
      return { kind, id: null };
    }
    if (kind === 'D' || kind === 'CE') {
      if (arg !== null) throw new MarkupError(`the <<${kind}>> marker takes no argument`);
      return { kind, id: null };
    }
    if (kind === 'CAST' || kind === 'R') {
      // The actor may itself contain ':' but never a '>>'; split on the first.
      const roleArg = arg ?? '';
      const sep = roleArg.indexOf(':');
      const rolePart = sep === -1 ? roleArg : roleArg.slice(0, sep);
      const actor = sep === -1 ? null : roleArg.slice(sep + 1);
      if (!isPositiveInt(rolePart)) {
        throw new MarkupError(`markup marker <<${body}>> needs a positive integer role id`);
      }
      if (kind === 'CAST' && (actor === null || actor.length === 0)) {
        throw new MarkupError(`markup marker <<${body}>> needs an actor name`);
      }
      return { kind, role: Number(rolePart), actor };
    }
    if (kind === 'C') {
      const parts = arg === null ? [] : arg.split(':');
      if (parts.length !== 2 || !isPositiveInt(parts[0]) || !isPositiveInt(parts[1])) {
        throw new MarkupError(`markup marker <<${body}>> needs two positive integer role ids`);
      }
      if (parts[0] === parts[1]) {
        throw new MarkupError(`markup marker <<${body}>> cannot double-cast the same role`);
      }
      return { kind, roleA: Number(parts[0]), roleB: Number(parts[1]) };
    }
    throw new MarkupError(`unknown markup marker <<${body}>>`);
  }

  #dispatch(body, markerStart, markerEnd) {
    const { kind } = body;
    if (kind === 'S') {
      const { id } = body;
      if (this.open) throw new MarkupError(`cannot open stanza ${id}: another stanza is still open`);
      this.open = true;
      this.openId = id;
      this.handlers.onOpen?.(id, markerStart, markerEnd);
    } else if (kind === 'E') {
      if (!this.open) throw new MarkupError('unexpected <<E>> with no open stanza');
      const closedId = this.openId;
      this.open = false;
      this.openId = null;
      this.handlers.onClose?.(closedId, markerStart, markerEnd);
    } else if (kind === 'SPLIT') {
      if (!this.open) throw new MarkupError('SPLIT outside of a stanza');
      this.openId = body.id;
      this.handlers.onSplit?.(body.id, markerStart, markerEnd);
    } else {
      // The role handlers need the marker's raw start so they can attribute
      // pending annotations to whichever scene owned the bytes before it.
      if (!this.open) throw new MarkupError(`<<${kind}>> outside of a stanza`);
      this.handlers.onRoleMark?.(body, markerStart, markerEnd);
    }
  }
}

function isPositiveInt(text) {
  return /^[1-9][0-9]*$/.test(text);
}
