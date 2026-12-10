// The volume model.
//
// Canonical verse text is stored once as raw UTF-8 bytes and never mutated;
// revisions only restructure byte ranges into stanzas. All stanza boundaries
// live in flat typed arrays so a 180k-stanza volume stays compact and a jump
// to any stanza's last line is an O(1) lookup.
//
// Split transactions are two-phase: prepare() keeps both views on the old
// revision (old id still resolvable, half instructions never commit) and
// commit() publishes a new immutable revision. Excerpts captured before a
// split keep their revision pointer and therefore reproduce the old text.

import { StreamingParser } from './parser.mjs';
import { decodeBytes, encodeString, lastCodePoint } from './utf8.mjs';

const LF = 0x0a;

function lastVisibleChar(content, start, end) {
  let e = end;
  while (e > start && (content[e - 1] === LF || content[e - 1] === 0x0d)) e -= 1;
  return e === start ? '' : lastCodePoint(content, start, e);
}

// Parse a full (or streamed) markup source into canonical bytes plus the
// boundary arrays of its final flat stanza sequence.
export class VolumeBuilder {
  constructor() {
    this.chunks = [];
    this.ids = [];
    this.startOffsets = [];
    this.endOffsets = [];
    this.lineStarts = []; // canonical offsets, one entry per line across all stanzas
    this.stanzaLineStart = []; // index into lineStarts where each stanza begins
    this.stanzaLineCount = [];
    this.splits = []; // { atId, newId, byteOffset } in stream order
    this.rawMarkers = []; // { kind, id, start, end } offsets in the raw stream
    this.length = 0;
    this.openId = null;
    this.openStart = null;
    this.openLineBase = null;
    this.parser = new StreamingParser({
      onText: (bytes) => this.#text(bytes),
      onOpen: (id, start, end) => {
        this.rawMarkers.push({ kind: 'S', id, start, end });
        this.openId = id;
        this.openStart = this.length;
        this.openLineBase = this.lineStarts.length;
        this.#pushLineStart(this.length);
      },
      onClose: (id, start, end) => {
        this.rawMarkers.push({ kind: 'E', id, start, end });
        this.#finalizeStanzaLines();
        this.ids.push(this.openId);
        this.startOffsets.push(this.openStart);
        this.endOffsets.push(this.length);
        this.stanzaLineStart.push(this.openLineBase);
        this.stanzaLineCount.push(this.lineStarts.length - this.openLineBase);
        this.openId = null;
      },
      onSplit: (newId, start, end) => {
        this.rawMarkers.push({ kind: 'SPLIT', id: newId, start, end });
        this.splits.push({ atId: this.openId, newId, byteOffset: this.length });
        this.#finalizeStanzaLines();
        this.ids.push(this.openId);
        this.startOffsets.push(this.openStart);
        this.endOffsets.push(this.length);
        this.stanzaLineStart.push(this.openLineBase);
        this.stanzaLineCount.push(this.lineStarts.length - this.openLineBase);
        this.openId = newId;
        this.openStart = this.length;
        this.openLineBase = this.lineStarts.length;
        this.#pushLineStart(this.length);
      },
    });
  }

  #pushLineStart(offset) {
    if (this.lineStarts.length === 0 || this.lineStarts[this.lineStarts.length - 1] !== offset) {
      this.lineStarts.push(offset);
    }
  }

  // A trailing newline records a line start at the stanza boundary (or later,
  // when chunks split there); such a start belongs to no line of this stanza.
  #finalizeStanzaLines() {
    while (
      this.lineStarts.length > this.openLineBase &&
      this.lineStarts[this.lineStarts.length - 1] >= this.length
    ) {
      this.lineStarts.pop();
    }
  }

  push(chunk) {
    this.parser.push(chunk);
  }

  finish() {
    this.parser.finish();
    const content = new Uint8Array(this.length);
    let p = 0;
    for (const c of this.chunks) {
      content.set(c, p);
      p += c.length;
    }
    const revision = new Revision(
      0,
      Int32Array.from(this.ids),
      Int32Array.from(this.startOffsets),
      Int32Array.from(this.endOffsets),
      Int32Array.from(this.lineStarts),
      Int32Array.from(this.stanzaLineStart),
      Int32Array.from(this.stanzaLineCount),
    );
    return {
      content,
      baseRevision: revision,
      splits: this.splits.map((s) => ({ ...s })),
      rawMarkers: this.rawMarkers.map((m) => ({ ...m })),
    };
  }

  #text(bytes) {
    if (this.openId === null) return; // preamble/whitespace outside stanzas is not verse
    const base = this.length;
    this.chunks.push(bytes.slice());
    this.length += bytes.length;
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] === LF) this.#pushLineStart(base + i + 1);
    }
  }
}

export class Revision {
  constructor(version, ids, starts, ends, lineStarts, stanzaLineStart, stanzaLineCount) {
    this.version = version;
    this.ids = ids;
    this.starts = starts;
    this.ends = ends;
    this.lineStarts = lineStarts;
    this.stanzaLineStart = stanzaLineStart;
    this.stanzaLineCount = stanzaLineCount;
    this.indexById = new Map();
    for (let i = 0; i < ids.length; i += 1) this.indexById.set(ids[i], i);
  }

  get count() {
    return this.ids.length;
  }

  indexOf(id) {
    const i = this.indexById.get(id);
    return i === undefined ? -1 : i;
  }
}

// An anchor pins a stanza as it existed in a given revision. Resolution
// always starts from the pinned revision so links copied before a split keep
// working even though the current volume carries different ids.
export class Anchor {
  constructor(volume, revision, stanzaId, note = '') {
    this.volume = volume;
    this.revisionVersion = revision.version;
    this.stanzaId = stanzaId;
    this.note = note;
  }

  resolve() {
    return this.volume.resolveAnchor(this);
  }
}

export class Excerpt {
  constructor(anchor, revision, index, content) {
    this.anchor = anchor;
    this.revisionVersion = revision.version;
    this.stanzaId = revision.ids[index];
    this.start = revision.starts[index];
    this.end = revision.ends[index];
    this.bytes = content.subarray(this.start, this.end);
    this.lastChar = lastVisibleChar(content, this.start, this.end);
  }

  text() {
    return decodeBytes(this.bytes);
  }
}

export class PendingSplit {
  constructor(volume, sourceId, newId) {
    this.volume = volume;
    this.sourceId = sourceId;
    this.newId = newId;
    this.byteOffset = null;
    this.prepared = false;
    this.committed = false;
    this.cancelled = false;
  }

  // Stage the split without publishing it. Until commit() runs, every view
  // still reads the previous revision and the source id is unchanged.
  prepare(byteOffset) {
    if (this.committed || this.cancelled) throw new Error('split transaction already settled');
    const rev = this.volume.current;
    const index = rev.indexOf(this.sourceId);
    if (index === -1) throw new Error(`unknown stanza id ${this.sourceId}`);
    const start = rev.starts[index];
    const end = rev.ends[index];
    if (byteOffset <= start || byteOffset >= end) {
      throw new Error('split offset must fall strictly inside the source stanza');
    }
    this.byteOffset = byteOffset;
    this.prepared = true;
    return this;
  }

  commit() {
    if (this.committed || this.cancelled) throw new Error('split transaction already settled');
    if (!this.prepared) throw new Error('cannot commit a split that was never prepared');
    const rev = this.volume.commitSplit(this);
    this.committed = true;
    return rev;
  }

  cancel() {
    this.cancelled = true;
    return this.volume.current;
  }
}

export class Volume {
  static fromMarkup(markup) {
    const bytes = typeof markup === 'string' ? encodeString(markup) : markup;
    const builder = new VolumeBuilder();
    builder.push(bytes);
    const { content, baseRevision, splits, rawMarkers } = builder.finish();
    return new Volume(content, baseRevision, splits, rawMarkers);
  }

  constructor(content, baseRevision, splits = [], rawMarkers = []) {
    this.content = content;
    this.revisions = [baseRevision];
    this.splitLog = splits.map((s) => ({ ...s, revisionVersion: 0 }));
    this.rawMarkers = rawMarkers;
  }

  get current() {
    return this.revisions[this.revisions.length - 1];
  }

  stanzaCount(revision = this.current) {
    return revision.count;
  }

  stanzaIdAt(index, revision = this.current) {
    return revision.ids[index];
  }

  indexOfId(id, revision = this.current) {
    return revision.indexOf(id);
  }

  // Bare numbers are stanza ids; { index } addresses flat position directly.
  #resolveIndex(idOrIndex, revision) {
    if (typeof idOrIndex === 'object' && idOrIndex !== null && 'index' in idOrIndex) {
      return idOrIndex.index;
    }
    return revision.indexOf(idOrIndex);
  }

  stanzaBytes(idOrIndex, revision = this.current) {
    const i = this.#resolveIndex(idOrIndex, revision);
    if (i < 0) throw new Error(`unknown stanza ${idOrIndex}`);
    return this.content.subarray(revision.starts[i], revision.ends[i]);
  }

  stanzaText(idOrIndex, revision = this.current) {
    return decodeBytes(this.stanzaBytes(idOrIndex, revision));
  }

  lastChar(idOrIndex, revision = this.current) {
    const i = this.#resolveIndex(idOrIndex, revision);
    if (i < 0) throw new Error(`unknown stanza ${idOrIndex}`);
    return lastVisibleChar(this.content, revision.starts[i], revision.ends[i]);
  }

  // Byte range of the stanza's last line, for deep-link style jumps.
  lastLineRange(idOrIndex, revision = this.current) {
    const i = this.#resolveIndex(idOrIndex, revision);
    if (i < 0) throw new Error(`unknown stanza ${idOrIndex}`);
    const lineBase = revision.stanzaLineStart[i];
    const lastLine = lineBase + revision.stanzaLineCount[i] - 1;
    const lineStart = revision.lineStarts[lastLine];
    let end = revision.ends[i];
    while (end > lineStart && (this.content[end - 1] === LF || this.content[end - 1] === 0x0d)) end -= 1;
    return { start: lineStart, end, text: decodeBytes(this.content.subarray(lineStart, end)) };
  }

  // Full approved text reconstructed purely from canonical bytes, regardless
  // of any view's fold state.
  copyAll(revision = this.current) {
    const parts = [];
    for (let i = 0; i < revision.count; i += 1) {
      parts.push(decodeBytes(this.content.subarray(revision.starts[i], revision.ends[i])));
    }
    return parts.join('');
  }

  prepareSplit(sourceId, newId, byteOffset) {
    const pending = new PendingSplit(this, sourceId, newId);
    if (byteOffset !== undefined) pending.prepare(byteOffset);
    return pending;
  }

  commitSplit(pending) {
    const rev = this.current;
    const index = rev.indexOf(pending.sourceId);
    if (index === -1) throw new Error(`unknown stanza id ${pending.sourceId}`);
    if (rev.indexOf(pending.newId) !== -1) throw new Error(`stanza id ${pending.newId} already exists`);
    const at = pending.byteOffset;
    const start = rev.starts[index];
    const end = rev.ends[index];
    if (at === null || at <= start || at >= end) throw new Error('split offset is not inside the source stanza');

    const n = rev.count;
    const ids = new Int32Array(n + 1);
    const starts = new Int32Array(n + 1);
    const ends = new Int32Array(n + 1);
    const lineStartIdx = new Int32Array(n + 1);
    const lineCounts = new Int32Array(n + 1);

    ids.set(rev.ids.subarray(0, index), 0);
    starts.set(rev.starts.subarray(0, index), 0);
    ends.set(rev.ends.subarray(0, index), 0);
    lineStartIdx.set(rev.stanzaLineStart.subarray(0, index), 0);
    lineCounts.set(rev.stanzaLineCount.subarray(0, index), 0);

    ids[index] = pending.sourceId;
    starts[index] = start;
    ends[index] = at;
    ids[index + 1] = pending.newId;
    starts[index + 1] = at;
    ends[index + 1] = end;

    // Divide the flat line index at the first line starting at/after the split.
    let cutLine = rev.stanzaLineStart[index];
    while (cutLine < rev.lineStarts.length && rev.lineStarts[cutLine] < at) cutLine += 1;
    const splitAtLineBoundary = cutLine < rev.lineStarts.length && rev.lineStarts[cutLine] === at;

    // When the split lands inside a line, the new stanza opens on a fresh line
    // starting exactly at the split offset; insert that line start globally.
    let lineStarts = rev.lineStarts;
    let inserted = 0;
    if (!splitAtLineBoundary) {
      lineStarts = new Int32Array(rev.lineStarts.length + 1);
      lineStarts.set(rev.lineStarts.subarray(0, cutLine), 0);
      lineStarts[cutLine] = at;
      lineStarts.set(rev.lineStarts.subarray(cutLine), cutLine + 1);
      inserted = 1;
    }
    const firstCount = cutLine - rev.stanzaLineStart[index];
    lineStartIdx[index] = rev.stanzaLineStart[index];
    lineCounts[index] = firstCount;
    // The new stanza starts at cutLine: an existing boundary line start, or the
    // freshly inserted one (which now sits at index cutLine).
    lineStartIdx[index + 1] = cutLine;
    lineCounts[index + 1] = rev.stanzaLineCount[index] - firstCount + (splitAtLineBoundary ? 0 : 1);

    // Stanzas after the split keep their relative line positions; the inserted
    // line start shifts their flat indices by one.
    for (let k = index + 1; k < n; k += 1) {
      lineStartIdx[k + 1] = rev.stanzaLineStart[k] + inserted;
      lineCounts[k + 1] = rev.stanzaLineCount[k];
    }

    const tail = index + 1;
    ids.set(rev.ids.subarray(index + 1), tail + 1);
    starts.set(rev.starts.subarray(index + 1), tail + 1);
    ends.set(rev.ends.subarray(index + 1), tail + 1);
    const next = new Revision(
      rev.version + 1,
      ids,
      starts,
      ends,
      lineStarts,
      lineStartIdx,
      lineCounts,
    );
    this.revisions.push(next);
    this.splitLog.push({
      atId: pending.sourceId,
      newId: pending.newId,
      byteOffset: at,
      revisionVersion: next.version,
    });
    return next;
  }

  // idOrIndex: a bare number is treated as a stanza id; pass { index } to
  // address a stanza by its flat position.
  anchor(idOrIndex, revision = this.current, note = '') {
    const i =
      typeof idOrIndex === 'object' && idOrIndex !== null && 'index' in idOrIndex
        ? idOrIndex.index
        : revision.indexOf(idOrIndex);
    if (i < 0 || i >= revision.count) throw new Error('cannot anchor an unknown stanza');
    return new Anchor(this, revision, revision.ids[i], note);
  }

  resolveAnchor(anchor) {
    const revision = this.revisions[anchor.revisionVersion];
    if (!revision) throw new Error('anchor references an unknown revision');
    const historicalIndex = revision.indexOf(anchor.stanzaId);
    if (historicalIndex === -1) throw new Error('anchor stanza missing from its pinned revision');
    const current = this.current;
    const currentIndex = current.indexOf(anchor.stanzaId);
    return {
      revision,
      historicalIndex,
      currentIndex, // -1 when the id only exists in an older revision
      start: revision.starts[historicalIndex],
      end: revision.ends[historicalIndex],
    };
  }

  excerpt(anchor) {
    const { revision, historicalIndex } = this.resolveAnchor(anchor);
    return new Excerpt(anchor, revision, historicalIndex, this.content);
  }
}
