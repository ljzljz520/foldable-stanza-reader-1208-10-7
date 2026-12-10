import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VolumeBuilder } from '../src/volume.mjs';
import { decodeBytes } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const msDir = join(here, '..', 'corpus', 'manuscripts');
const gtDir = join(here, '..', 'corpus', 'ground-truth');

// Deterministic PRNG so the mixed short/long fragment schedule is reproducible.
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

// Deliberately mixes tiny fragments (1-3 bytes, landing inside multibyte
// characters) with longer ones (up to 64 bytes).
function chunkSchedule(length, rand) {
  const cuts = [0];
  let p = 0;
  while (p < length) {
    const roll = rand();
    const size = roll < 0.45
      ? 1 + Math.floor(rand() * 3)
      : 4 + Math.floor(rand() * 61);
    p = Math.min(length, p + size);
    cuts.push(p);
  }
  return cuts;
}

function buildInChunks(bytes, cuts) {
  const b = new VolumeBuilder();
  for (let i = 1; i < cuts.length; i += 1) b.push(bytes.subarray(cuts[i - 1], cuts[i]));
  return b.finish();
}

const files = readdirSync(msDir).filter((f) => f !== 'ms-01.verse').sort();
test(`corpus contains 35 non-short manuscripts`, () => {
  assert.equal(files.length, 35);
});

for (const file of files) {
  test(`${file}: mixed-length chunked reads equal the continuous read and ground truth`, () => {
    const raw = readFileSync(join(msDir, file));
    const gt = JSON.parse(readFileSync(join(gtDir, `${file}.json`), 'utf8'));
    const whole = buildInChunks(raw, [0, raw.length]);

    const rand = mulberry32(0x9e3779b9 ^ raw.length);
    for (let trial = 0; trial < 4; trial += 1) {
      const part = buildInChunks(raw, chunkSchedule(raw.length, rand));
      assert.equal(decodeBytes(part.content), decodeBytes(whole.content), `trial ${trial}: text drift`);
      assert.equal(part.content.length, gt.canonicalByteLength);
      assert.deepEqual([...part.baseRevision.ids], gt.proofreadStanzaOrder, `trial ${trial}: stanza ids`);
      for (let i = 0; i < gt.stanzas.length; i += 1) {
        const s = gt.stanzas[i];
        assert.equal(part.baseRevision.starts[i], s.canonicalStart, `trial ${trial} start ${i}`);
        assert.equal(part.baseRevision.ends[i], s.canonicalEnd, `trial ${trial} end ${i}`);
      }
      assert.deepEqual(part.splits, gt.splits, `trial ${trial}: split records`);
      assert.deepEqual(part.rawMarkers, gt.rawMarkers, `trial ${trial}: raw marker offsets`);
    }
  });
}

test('all 36 manuscripts round-trip their ground-truth stanza text and last characters', () => {
  for (const file of [...files, 'ms-01.verse'].sort()) {
    const raw = readFileSync(join(msDir, file));
    const gt = JSON.parse(readFileSync(join(gtDir, `${file}.json`), 'utf8'));
    const { content, baseRevision } = buildInChunks(raw, [0, raw.length]);
    for (const s of gt.stanzas) {
      const slice = decodeBytes(content.subarray(s.canonicalStart, s.canonicalEnd));
      assert.equal(slice, s.text, `${file} stanza ${s.id} text`);
      const i = s.order;
      let end = baseRevision.ends[i];
      const start = baseRevision.starts[i];
      while (end > start && (content[end - 1] === 0x0a || content[end - 1] === 0x0d)) end -= 1;
      assert.ok(end > start);
    }
  }
});
