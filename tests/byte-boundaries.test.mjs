import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VolumeBuilder } from '../src/volume.mjs';
import { StreamingParser, IncompleteMarkerError } from '../src/parser.mjs';
import { decodeBytes } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, '..', 'corpus');
const raw = readFileSync(join(corpus, 'manuscripts', 'ms-01.verse'));
const gt = JSON.parse(readFileSync(join(corpus, 'ground-truth', 'ms-01.verse.json'), 'utf8'));

function buildWhole(bytes) {
  const b = new VolumeBuilder();
  b.push(bytes);
  return b.finish();
}

function buildChunked(bytes, cut) {
  const b = new VolumeBuilder();
  b.push(bytes.subarray(0, cut));
  b.push(bytes.subarray(cut));
  return b.finish();
}

test('whole-stream build matches hand-proofread stanza order and ranges', () => {
  const { content, baseRevision, splits } = buildWhole(raw);
  assert.deepEqual([...baseRevision.ids], gt.proofreadStanzaOrder);
  assert.equal(content.length, gt.canonicalByteLength);
  for (const s of gt.stanzas) {
    const i = s.order;
    assert.equal(baseRevision.ids[i], s.id);
    assert.equal(baseRevision.starts[i], s.canonicalStart);
    assert.equal(baseRevision.ends[i], s.canonicalEnd);
    assert.equal(baseRevision.stanzaLineCount[i], s.lineCount);
  }
  assert.deepEqual(splits, gt.splits);
});

test('every single-byte cut of the short manuscript is equivalent to continuous reading', () => {
  const whole = buildWhole(raw);
  const wholeText = decodeBytes(whole.content);
  assert.notEqual(raw.length, 0);
  for (let cut = 1; cut < raw.length; cut += 1) {
    const part = buildChunked(raw, cut);
    assert.equal(decodeBytes(part.content), wholeText, `canonical text differs at cut ${cut}`);
    assert.deepEqual([...part.baseRevision.ids], [...whole.baseRevision.ids], `ids differ at cut ${cut}`);
    for (let i = 0; i < whole.baseRevision.count; i += 1) {
      assert.equal(part.baseRevision.starts[i], whole.baseRevision.starts[i], `start ${i} cut ${cut}`);
      assert.equal(part.baseRevision.ends[i], whole.baseRevision.ends[i], `end ${i} cut ${cut}`);
    }
    assert.deepEqual(part.splits, whole.splits, `splits differ at cut ${cut}`);
  }
});

test('raw marker offsets stay stable regardless of where chunks break', () => {
  const cuts = [1, 2, 3, 7, 8, 30, 63, 64, 65, 74, 75, 99, raw.length - 1];
  for (const cut of cuts) {
    const part = buildChunked(raw, cut);
    assert.deepEqual(part.rawMarkers, gt.rawMarkers, `marker offsets differ at cut ${cut}`);
  }
});

test('a half-delivered stanza instruction creates no stanza until it completes', () => {
  const marker = gt.rawMarkers.find((m) => m.kind === 'S' && m.id === 3);
  // Cut at every byte strictly inside the S:3 marker.
  for (let cut = marker.start + 1; cut < marker.end; cut += 1) {
    const head = raw.subarray(0, cut);
    const events = [];
    const parser = new StreamingParser({
      onOpen: (id) => events.push(['open', id]),
      onClose: (id) => events.push(['close', id]),
      onSplit: (id) => events.push(['split', id]),
    });
    parser.push(head);
    // The head ends mid-marker: stanza 3 must not have appeared yet, and the
    // already-confirmed stanzas 1 and 2 are untouched.
    assert.deepEqual(events.filter((e) => e[0] === 'open').map((e) => e[1]), [1]);
    assert.deepEqual(events.filter((e) => e[0] === 'split').map((e) => e[1]), [2]);
    assert.deepEqual(events.filter((e) => e[0] === 'close').map((e) => e[1]), [2]);
    // Feeding the remainder completes the instruction and yields ground truth.
    const b = new VolumeBuilder();
    b.push(head);
    b.push(raw.subarray(cut));
    const done = b.finish();
    assert.deepEqual([...done.baseRevision.ids], gt.proofreadStanzaOrder);
  }
});

test('a half-delivered SPLIT never opens the new stanza', () => {
  const marker = gt.rawMarkers.find((m) => m.kind === 'SPLIT');
  for (let cut = marker.start + 1; cut < marker.end; cut += 1) {
    const head = raw.subarray(0, cut);
    const events = [];
    const parser = new StreamingParser({
      onOpen: (id) => events.push(['open', id]),
      onSplit: (id) => events.push(['split', id]),
      onClose: (id) => events.push(['close', id]),
    });
    parser.push(head);
    assert.ok(!events.some((e) => e[0] === 'split'), `split fired early at cut ${cut}`);
    assert.deepEqual(events.map((e) => e[0]), ['open']);

    const b = new VolumeBuilder();
    b.push(head);
    b.push(raw.subarray(cut));
    const done = b.finish();
    assert.equal(done.splits[0].byteOffset, gt.splits[0].byteOffset);
    assert.deepEqual([...done.baseRevision.ids], [1, 2, 3]);
  }
});

test('finishing on an incomplete marker is reported explicitly', () => {
  const marker = gt.rawMarkers.find((m) => m.kind === 'SPLIT');
  const head = raw.subarray(0, marker.start + 4); // '<<SP'
  const parser = new StreamingParser();
  parser.push(head);
  assert.throws(() => parser.finish(), IncompleteMarkerError);
});
