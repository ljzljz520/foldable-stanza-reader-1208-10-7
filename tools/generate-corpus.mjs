// Generates the 36-manuscript verification corpus.
//
// ms-01 is deliberately short so the test suite can exhaustively cut it at
// every single byte; it contains one in-stream SPLIT and a hand-proofread
// before/after stanza mapping. The other 35 manuscripts vary in length and
// character width (including occasional 4-byte characters) and some carry
// in-stream splits as well.
//
// Everything is deterministic: a fixed PRNG seed makes the corpus reproducible,
// and the ground-truth JSON is produced by parsing the exact bytes written to
// disk, including raw-stream marker offsets for chunk-equivalence checks.

import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VolumeBuilder } from '../src/volume.mjs';
import { decodeBytes, encodeString, lastCodePoint } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const msDir = join(root, 'corpus', 'manuscripts');
const gtDir = join(root, 'corpus', 'ground-truth');
mkdirSync(msDir, { recursive: true });
mkdirSync(gtDir, { recursive: true });

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CJK = '关关雎鸠在河之洲窈窕淑女君子好逑床前明月光疑是地上霜举头望明月低头思故乡';
const PUNCT = '，。？！；：';
const WIDE = '𠀀𩽾𪚥'; // 4-byte UTF-8 characters

function makeLine(rand, wide) {
  const chars = [];
  const n = 3 + Math.floor(rand() * 8);
  for (let i = 0; i < n; i += 1) chars.push(CJK[Math.floor(rand() * CJK.length)]);
  if (rand() < 0.6) chars.push(PUNCT[Math.floor(rand() * PUNCT.length)]);
  if (wide && rand() < 0.25) chars.push(WIDE[Math.floor(rand() * WIDE.length)]);
  return chars.join('');
}

function lastNonNewline(bytes) {
  let end = bytes.length;
  while (end > 0 && (bytes[end - 1] === 0x0a || bytes[end - 1] === 0x0d)) end -= 1;
  return lastCodePoint(bytes, 0, end);
}

function groundTruth(name, raw, { intendedSplit = null } = {}) {
  const builder = new VolumeBuilder();
  builder.push(raw);
  const { content, baseRevision, splits, rawMarkers } = builder.finish();
  const stanzas = [];
  for (let i = 0; i < baseRevision.count; i += 1) {
    const start = baseRevision.starts[i];
    const end = baseRevision.ends[i];
    stanzas.push({
      order: i,
      id: baseRevision.ids[i],
      canonicalStart: start,
      canonicalEnd: end,
      lineCount: baseRevision.stanzaLineCount[i],
      lastChar: lastNonNewline(content.subarray(start, end)),
      text: decodeBytes(content.subarray(start, end)),
    });
  }
  const gt = {
    manuscript: name,
    rawByteLength: raw.length,
    canonicalByteLength: content.length,
    sha256: createHash('sha256').update(content).digest('hex'),
    proofreadStanzaOrder: stanzas.map((s) => s.id),
    stanzas,
    rawMarkers,
    splits,
  };
  if (intendedSplit) gt.intendedSplit = intendedSplit;
  return gt;
}

function writePair(name, raw, options) {
  writeFileSync(join(msDir, name), raw);
  writeFileSync(join(gtDir, `${name}.json`), `${JSON.stringify(groundTruth(name, raw, options), null, 2)}\n`);
}

// --- ms-01: hand-written short manuscript with one in-stream split ----------
{
  const parts = [
    '<<S:1>>',
    '春眠不觉晓，\n',
    '处处闻啼鸟。\n',
    '夜来风雨声，\n',
    '<<SPLIT:2>>',
    '花落知多少。\n',
    '<<E>>',
    '<<S:3>>',
    '白日依山尽，\n',
    '黄河入海流。\n',
    '<<E>>',
  ];
  const raw = encodeString(parts.join(''));
  // The split marker is removed from canonical bytes, so canonical offset of
  // stanza 2's start equals the canonical length of stanza 1's text.
  const s1Text = encodeString('春眠不觉晓，\n处处闻啼鸟。\n夜来风雨声，\n');
  const split = {
    sourceId: 1,
    newId: 2,
    rawMarkerByteOffset: encodeString(parts.slice(0, 4).join('')).length,
    canonicalByteOffset: s1Text.length,
    // Hand-proofread mapping of stanza numbering before and after confirmation.
    before: [
      { id: 1, spansCanonical: [0, s1Text.length + encodeString('花落知多少。\n').length] },
      { id: 3, note: 'following stanza, untouched' },
    ],
    after: [
      { id: 1, spansCanonical: [0, s1Text.length] },
      { id: 2, spansCanonical: [s1Text.length, s1Text.length + encodeString('花落知多少。\n').length] },
      { id: 3, note: 'following stanza, untouched' },
    ],
  };
  writePair('ms-01.verse', raw, { intendedSplit: split });
}

// --- ms-02 .. ms-36: generated, varied lengths -------------------------------
const rand = mulberry32(20261210);
for (let n = 2; n <= 36; n += 1) {
  const name = `ms-${String(n).padStart(2, '0')}.verse`;
  const stanzaTarget = n === 2 ? 3 : 2 + Math.floor(rand() * (n < 10 ? 12 : 60));
  const wide = n % 4 === 0;
  const parts = [];
  let nextId = 1;
  for (let s = 0; s < stanzaTarget; s += 1) {
    const id = nextId;
    nextId += 1;
    parts.push(`<<S:${id}>>`);
    const lines = 2 + Math.floor(rand() * 5);
    for (let l = 0; l < lines; l += 1) parts.push(`${makeLine(rand, wide)}\n`);
    // A minority of manuscripts exercise an in-stream split: the marker is
    // inserted between two lines so both halves keep complete lines.
    if (n % 9 === 0 && rand() < 0.5) {
      parts.push(`<<SPLIT:${nextId}>>`);
      nextId += 1;
      parts.push(`${makeLine(rand, wide)}\n`);
    }
    parts.push('<<E>>');
  }
  writePair(name, encodeString(parts.join('')));
}

console.log(`wrote 36 manuscripts to ${msDir}`);
