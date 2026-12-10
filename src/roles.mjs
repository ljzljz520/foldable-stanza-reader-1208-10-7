// Role-rehearsal delivery books.
//
// A rehearsal stream is the same canonical byte stream the Volume parser
// understands, plus director annotations that precede each spoken line:
//
//   <<CAST:<role>:<actor>>>   bind a role number to an actor in this scene
//   <<R:<role>>>              the coming line is spoken solo by that role
//   <<D>>>                    the coming line is a stage direction
//   <<C:<a>:<b>>>             open a chorus block for roles a and b; the lines
//                             alternate a, b, a, ... and the final line (the
//                             tail) is shared by both
//   <<CE>>                    close the chorus block
//
// Every scene (stanza) carries its own cast table, so the same role number can
// be handed to a different actor in a later scene without rewriting an earlier
// scene's authorization. Claims snapshot the cast tables at claim time, so a
// later reassignment never alters a book that was already signed off.
//
// Bytes are never rewritten: line boundaries are offsets into the canonical
// stream, so a chunked read that lands inside a marker or inside a multibyte
// actor name reproduces exactly the same boundaries, kinds and deliveries as
// one continuous read.

import { StreamingParser, MarkupError } from './parser.mjs';
import { decodeBytes, encodeString } from './utf8.mjs';

const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const TAB = 0x09;

export const LINE = Object.freeze({ SOLO: 0, CHORUS: 1, TAIL: 2, DIRECTION: 3 });
const KIND_NAME = ['solo', 'chorus', 'tail', 'direction'];

function isPositiveInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

export class RoleBuilder {
  constructor() {
    this.chunks = [];
    this.length = 0;

    this.lineStarts = [];
    this.lineEnds = [];
    this.lineScene = [];
    this.lineKind = [];
    this.lineRoleA = [];
    this.lineRoleB = [];

    this.scenes = []; // { id, lineStart, lineCount, cast: Map<role, actor> }
    this.currentScene = null;

    this.lineStartAbs = 0; // canonical offset where the open line begins
    this.visible = false; // has the open line any non-blank byte?
    this.pending = null; // { kind: 'solo', role } | { kind: 'direction' }
    this.chorus = null; // { a, b, next, firstLine, lastIndex }

    this.parser = new StreamingParser({
      onText: (bytes) => this.#text(bytes),
      onOpen: (id) => this.#open(id),
      onClose: (id) => this.#close(id),
      onSplit: (id) => this.#split(id),
      onRoleMark: (body) => this.#roleMark(body),
    });
  }

  push(chunk) {
    this.parser.push(chunk);
  }

  #text(bytes) {
    if (this.currentScene === null) return; // preamble outside stanzas is not verse
    const base = this.length;
    this.chunks.push(bytes.slice());
    this.length += bytes.length;
    let hasNewline = false;
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      if (b === LF) {
        this.#emitLine(base + i + 1);
        this.visible = false;
        hasNewline = true;
      } else if (b !== CR && b !== SPACE && b !== TAB) {
        this.visible = true;
      }
    }
    // Any complete non-blank line clears an earlier armed marker; only a
    // still-partial final line can carry it forward.
    if (hasNewline && this.pending !== null) {
      throw new MarkupError('a line marker is followed by another marker instead of a line');
    }
  }

  #flushOpenLine() {
    if (this.length > this.lineStartAbs) {
      this.#emitLine(this.length);
      this.visible = false;
    }
  }

  #emitLine(end) {
    const start = this.lineStartAbs;
    this.lineStartAbs = end;
    if (!this.visible) {
      // A blank line carries no verse; whatever marker preceded it stays armed
      // for the next non-blank line.
      return;
    }
    let kind;
    let roleA = -1;
    let roleB = -1;
    if (this.chorus !== null) {
      kind = LINE.CHORUS;
      roleA = this.chorus.next;
      this.chorus.next = this.chorus.next === this.chorus.a ? this.chorus.b : this.chorus.a;
      this.chorus.lastIndex = this.lineEnds.length;
    } else if (this.pending !== null) {
      kind = this.pending.kind === 'direction' ? LINE.DIRECTION : LINE.SOLO;
      roleA = this.pending.kind === 'direction' ? -1 : this.pending.role;
      this.pending = null;
    } else {
      throw new MarkupError('a spoken line has no preceding <<R:..>> or <<D>> marker');
    }
    this.lineStarts.push(start);
    this.lineEnds.push(end);
    this.lineScene.push(this.scenes.length - 1);
    this.lineKind.push(kind);
    this.lineRoleA.push(roleA);
    this.lineRoleB.push(roleB);
  }

  #open(id) {
    this.#flushOpenLine();
    if (this.pending !== null) throw new MarkupError('scene opened before an armed line was spoken');
    if (this.chorus !== null) throw new MarkupError('scene opened inside a chorus block');
    const scene = { id, lineStart: this.lineEnds.length, lineCount: 0, cast: new Map() };
    this.scenes.push(scene);
    this.currentScene = scene;
  }

  #close() {
    this.#flushOpenLine();
    if (this.pending !== null) throw new MarkupError('scene closed before an armed line was spoken');
    if (this.chorus !== null) throw new MarkupError('chorus block <<CE>> missing before <<E>>');
    if (this.currentScene === null) throw new MarkupError('<<E>> without an open scene');
    this.currentScene.lineCount = this.lineEnds.length - this.currentScene.lineStart;
    this.currentScene = null;
  }

  #split(id) {
    this.#flushOpenLine();
    if (this.pending !== null) throw new MarkupError('scene split before an armed line was spoken');
    if (this.chorus !== null) throw new MarkupError('cannot split a scene inside a chorus block');
    if (this.currentScene === null) throw new MarkupError('SPLIT without an open scene');
    this.currentScene.lineCount = this.lineEnds.length - this.currentScene.lineStart;
    const scene = { id, lineStart: this.lineEnds.length, lineCount: 0, cast: new Map() };
    this.scenes.push(scene);
    this.currentScene = scene;
  }

  #roleMark(body) {
    this.#flushOpenLine();
    if (this.currentScene === null) throw new MarkupError(`<<${body.kind}>> outside of a scene`);
    // An armed line marker must be followed by a complete line before the next
    // annotation; otherwise the instruction would leak onto a later line.
    if (this.pending !== null && body.kind !== 'CE') {
      throw new MarkupError('a line marker is followed by another marker instead of a line');
    }
    switch (body.kind) {
      case 'CAST':
        this.currentScene.cast.set(body.role, body.actor);
        break;
      case 'R':
        if (this.chorus !== null) throw new MarkupError('a solo marker cannot appear inside a chorus block');
        this.pending = { kind: 'solo', role: body.role };
        break;
      case 'D':
        if (this.chorus !== null) throw new MarkupError('a direction marker cannot appear inside a chorus block');
        this.pending = { kind: 'direction' };
        break;
      case 'C':
        if (this.chorus !== null) throw new MarkupError('chorus blocks cannot nest');
        if (this.pending !== null) throw new MarkupError('a line marker cannot precede a chorus marker');
        this.chorus = {
          a: body.roleA,
          b: body.roleB,
          next: body.roleA,
          firstLine: this.lineEnds.length,
          lastIndex: -1,
        };
        break;
      case 'CE':
        if (this.chorus === null) throw new MarkupError('<<CE>> without an open chorus block');
        if (this.chorus.lastIndex < this.chorus.firstLine) {
          throw new MarkupError('a chorus block needs at least one line');
        }
        // The last line of the block is the shared tail, spoken by both roles.
        this.lineKind[this.chorus.lastIndex] = LINE.TAIL;
        this.lineRoleA[this.chorus.lastIndex] = this.chorus.a;
        this.lineRoleB[this.chorus.lastIndex] = this.chorus.b;
        this.chorus = null;
        break;
      default:
        throw new MarkupError(`unknown role marker <<${body.kind}>>`);
    }
  }

  // Canonical byte slice by offset, without materializing the whole stream.
  #slice(start, end) {
    const out = new Uint8Array(end - start);
    let chunkStart = 0;
    for (const chunk of this.chunks) {
      const chunkEnd = chunkStart + chunk.length;
      if (chunkEnd <= start) {
        chunkStart = chunkEnd;
        continue;
      }
      if (chunkStart >= end) break;
      const from = Math.max(start, chunkStart);
      const to = Math.min(end, chunkEnd);
      out.set(chunk.subarray(from - chunkStart, to - chunkStart), from - start);
      chunkStart = chunkEnd;
    }
    return out;
  }

  #lineReport(index) {
    return {
      lineIndex: index,
      text: decodeBytes(this.#slice(this.lineStarts[index], this.lineEnds[index])).replace(/\r?\n$/, ''),
    };
  }

  // What a deliberately broken stream still owes the rehearsal: the partial
  // open line, the chorus line not yet confirmed as the shared tail, and the
  // exact bytes of the marker that was cut short.
  pendingReport() {
    return {
      committedLineCount: this.lineEnds.length,
      openLine:
        this.length > this.lineStartAbs && this.visible
          ? {
              start: this.lineStartAbs,
              end: this.length,
              text: decodeBytes(this.#slice(this.lineStartAbs, this.length)),
            }
          : null,
      unconfirmedChorusTail:
        this.chorus !== null && this.chorus.lastIndex >= this.chorus.firstLine
          ? this.#lineReport(this.chorus.lastIndex)
          : null,
      openSceneId: this.currentScene === null ? null : this.currentScene.id,
      openChorus: this.chorus === null ? null : { a: this.chorus.a, b: this.chorus.b },
      pendingMarkerBytes: this.parser.pending.length > 0 ? decodeBytes(this.parser.pending) : null,
    };
  }

  finish() {
    this.parser.finish(); // may throw IncompleteMarkerError; state stays inspectable
    this.#flushOpenLine();
    if (this.pending !== null) throw new MarkupError('stream ended before an armed line was spoken');
    if (this.chorus !== null) throw new MarkupError('chorus block <<CE>> missing at end of stream');
    if (this.currentScene !== null) throw new MarkupError('scene <<E>> missing at end of stream');

    const content = new Uint8Array(this.length);
    let p = 0;
    for (const chunk of this.chunks) {
      content.set(chunk, p);
      p += chunk.length;
    }
    return new RoleVolume(content, {
      lineStarts: Int32Array.from(this.lineStarts),
      lineEnds: Int32Array.from(this.lineEnds),
      lineScene: Int32Array.from(this.lineScene),
      lineKind: Uint8Array.from(this.lineKind),
      lineRoleA: Int32Array.from(this.lineRoleA),
      lineRoleB: Int32Array.from(this.lineRoleB),
      scenes: this.scenes.map((s) => ({
        id: s.id,
        lineStart: s.lineStart,
        lineCount: s.lineCount,
        cast: new Map(s.cast),
      })),
    });
  }
}

export class RoleVolume {
  // Parse a complete role-marked byte stream (Uint8Array or string).
  static fromStream(stream) {
    const bytes = typeof stream === 'string' ? encodeString(stream) : stream;
    const builder = new RoleBuilder();
    builder.push(bytes);
    return builder.finish();
  }

  constructor(content, parts) {
    this.content = content;
    this.lineStarts = parts.lineStarts;
    this.lineEnds = parts.lineEnds;
    this.lineScene = parts.lineScene;
    this.lineKind = parts.lineKind;
    this.lineRoleA = parts.lineRoleA;
    this.lineRoleB = parts.lineRoleB;
    this.scenes = parts.scenes;
    this.sceneById = new Map(this.scenes.map((s, i) => [s.id, i]));
    this._actors = new Map(); // actor -> line indices, resolved against the live cast
    this._cacheValid = false;
  }

  get lineCount() {
    return this.lineStarts.length;
  }

  get sceneCount() {
    return this.scenes.length;
  }

  sceneIndex(id) {
    const index = this.sceneById.get(id);
    return index === undefined ? -1 : index;
  }

  sceneIdAt(index) {
    return this.scenes[index].id;
  }

  lineText(index) {
    return decodeBytes(this.content.subarray(this.lineStarts[index], this.lineEnds[index])).replace(
      /\r?\n$/,
      '',
    );
  }

  kindOf(index) {
    return KIND_NAME[this.lineKind[index]];
  }

  #actorFor(sceneIndex, role) {
    if (role < 0) return null;
    const actor = this.scenes[sceneIndex].cast.get(role);
    return actor === undefined ? null : actor;
  }

  #lineActor(line) {
    const sceneIndex = this.lineScene[line];
    const kind = this.lineKind[line];
    if (kind === LINE.DIRECTION) return [];
    if (kind === LINE.TAIL) {
      const a = this.#actorFor(sceneIndex, this.lineRoleA[line]);
      const b = this.#actorFor(sceneIndex, this.lineRoleB[line]);
      const out = [];
      if (a !== null) out.push({ actor: a, role: this.lineRoleA[line] });
      if (b !== null && b !== a) out.push({ actor: b, role: this.lineRoleB[line] });
      return out;
    }
    const actor = this.#actorFor(sceneIndex, this.lineRoleA[line]);
    return actor === null ? [] : [{ actor, role: this.lineRoleA[line] }];
  }

  // Resolve the actor(s) entitled to a line against the current cast table.
  entitledActors(line) {
    return this.#lineActor(line);
  }

  // Rebuild the actor -> lines index. O(lineCount); cached until reassignment.
  #index() {
    if (this._cacheValid) return this._actors;
    this._actors = new Map();
    for (let i = 0; i < this.lineCount; i += 1) {
      for (const claim of this.#lineActor(i)) {
        let lines = this._actors.get(claim.actor);
        if (lines === undefined) this._actors.set(claim.actor, (lines = []));
        lines.push(i);
      }
    }
    this._cacheValid = true;
    return this._actors;
  }

  // All lines (in stream order) an actor is entitled to within [from, to].
  linesFor(actor, from = 0, to = this.lineCount - 1) {
    if (this.lineCount === 0) return [];
    if (from < 0 || to >= this.lineCount || from > to) {
      throw new RangeError(`delivery range ${from}..${to} is not inside 0..${this.lineCount - 1}`);
    }
    const lines = this.#index().get(actor) ?? [];
    const out = [];
    for (const line of lines) {
      if (line >= from && line <= to) out.push(line);
    }
    return out;
  }

  // Delivery manifest for one actor over an inclusive line range, in exact
  // stream order. A shared tail appears once per entitlement: for the two
  // distinct chorus actors it appears once in each of their manifests; when
  // both roles resolve to the same actor it stays a single delivery.
  delivery(actor, { from = 0, to = this.lineCount - 1 } = {}) {
    const items = [];
    for (const line of this.linesFor(actor, from, to)) {
      const claim = this.#lineActor(line).find((c) => c.actor === actor);
      items.push({
        sceneId: this.scenes[this.lineScene[line]].id,
        sceneIndex: this.lineScene[line],
        line,
        kind: KIND_NAME[this.lineKind[line]],
        role: claim.role,
        shared: this.lineKind[line] === LINE.TAIL,
        text: this.lineText(line),
      });
    }
    return items;
  }

  claimFull(actor) {
    return this.#claim(actor, 0, this.lineCount - 1, 'full');
  }

  // The paragraph-claim entry: two inclusive canonical line indices.
  claimRange(actor, from, to) {
    return this.#claim(actor, from, to, 'range');
  }

  // The scene-claim entry: two inclusive scene indices.
  claimSceneRange(actor, fromScene, toScene) {
    const from = this.scenes[fromScene].lineStart;
    const last = this.scenes[toScene];
    const to = last.lineStart + last.lineCount - 1;
    return this.#claim(actor, from, to, 'scene-range');
  }

  #claim(actor, from, to, basis) {
    const items = this.delivery(actor, { from, to });
    const authorization = this.scenes.map((scene) => ({
      sceneId: scene.id,
      cast: Object.fromEntries(scene.cast.entries()),
    }));
    return new ClaimedBook(actor, items, authorization, { basis, from, to });
  }

  // All stage directions, one separate display block per scene.
  directions() {
    const groups = new Map();
    for (let line = 0; line < this.lineCount; line += 1) {
      if (this.lineKind[line] !== LINE.DIRECTION) continue;
      const sceneIndex = this.lineScene[line];
      let block = groups.get(sceneIndex);
      if (block === undefined) groups.set(sceneIndex, (block = []));
      block.push({ line, text: this.lineText(line) });
    }
    return [...groups.entries()].map(([sceneIndex, lines]) => ({
      sceneId: this.scenes[sceneIndex].id,
      sceneIndex,
      lines,
    }));
  }

  sceneCast(sceneIndex) {
    return new Map(this.scenes[sceneIndex].cast);
  }

  // Live reassignment: scenes from `fromSceneIndex` onward bind the role to the
  // new actor. Earlier scenes keep their cast, and any ClaimedBook already
  // signed keeps the authorization it copied at claim time.
  reassign(role, newActor, fromSceneIndex = 0) {
    if (!isPositiveInt(role)) throw new RangeError('role must be a positive integer');
    for (let i = fromSceneIndex; i < this.scenes.length; i += 1) {
      if (this.scenes[i].cast.has(role)) this.scenes[i].cast.set(role, newActor);
    }
    this._cacheValid = false;
    return this;
  }
}

export class ClaimedBook {
  constructor(actor, items, authorization, basis) {
    this.actor = actor;
    this.items = Object.freeze(items.map((item) => Object.freeze({ ...item })));
    this.authorization = Object.freeze(
      authorization.map((entry) =>
        Object.freeze({ sceneId: entry.sceneId, cast: Object.freeze({ ...entry.cast }) }),
      ),
    );
    this.basis = Object.freeze({ ...basis });
    Object.freeze(this);
  }

  get length() {
    return this.items.length;
  }

  // The complete delivered text in stream order.
  text() {
    return this.items.map((item) => item.text).join('\n');
  }

  // Re-checkable proof of who was authorized to claim what at claim time.
  authorizes(sceneId, role, actor) {
    const entry = this.authorization.find((e) => e.sceneId === sceneId);
    return entry !== undefined && entry.cast[role] === actor;
  }

  manifest() {
    return this.items.map((item) => ({
      sceneId: item.sceneId,
      line: item.line,
      kind: item.kind,
      role: item.role,
      shared: item.shared,
      text: item.text,
    }));
  }
}

export function claimFull(volume, actor) {
  return volume.claimFull(actor);
}

export function claimRange(volume, actor, from, to) {
  return volume.claimRange(actor, from, to);
}

export function claimSceneRange(volume, actor, fromScene, toScene) {
  return volume.claimSceneRange(actor, fromScene, toScene);
}
