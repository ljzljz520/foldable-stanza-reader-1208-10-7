import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Volume } from '../src/volume.mjs';
import { VolumeBuilder } from '../src/volume.mjs';
import { ReaderView } from '../src/view.mjs';
import { StreamingParser } from '../src/parser.mjs';
import { encodeString, indexOfBytes } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, '..', 'corpus');
const raw = readFileSync(join(corpus, 'manuscripts', 'ms-01.verse'));
const gt = JSON.parse(readFileSync(join(corpus, 'ground-truth', 'ms-01.verse.json'), 'utf8'));

// --- Streaming half-instruction behavior ------------------------------------
test('a half-arrived SPLIT leaves both entries on the old stanza until confirmation', () => {
  const marker = gt.rawMarkers.find((m) => m.kind === 'SPLIT');
  const cut = marker.start + 5; // cut inside '<<SPLIT:2>>'
  const head = raw.subarray(0, cut);

  // With only the head delivered, stanza 1 is still open and no stanza 2 exists.
  const open = new VolumeBuilder();
  open.push(head);
  assert.deepEqual(open.ids, []);
  assert.equal(open.openId, 1);
  assert.throws(() => open.parser.finish());

  // Delivering the remainder on the same logical stream yields ground truth.
  const joined = new VolumeBuilder();
  joined.push(head);
  joined.push(raw.subarray(cut));
  const done = joined.finish();
  assert.deepEqual([...done.baseRevision.ids], [1, 2, 3]);
  assert.equal(done.splits[0].byteOffset, gt.intendedSplit.canonicalByteOffset);
});

test('parser events across a mid-marker cut do not fire the split early', () => {
  const marker = gt.rawMarkers.find((m) => m.kind === 'SPLIT');
  const events = [];
  const parser = new StreamingParser({
    onOpen: (id) => events.push(['open', id]),
    onSplit: (id) => events.push(['split', id]),
    onClose: (id) => events.push(['close', id]),
  });
  parser.push(raw.subarray(0, marker.start + 3));
  assert.deepEqual(events, [['open', 1]]);
  parser.push(raw.subarray(marker.start + 3));
  parser.finish();
  assert.deepEqual(events, [
    ['open', 1],
    ['split', 2],
    ['close', 2],
    ['open', 3],
    ['close', 3],
  ]);
});

// --- Two-phase interactive split --------------------------------------------
test('prepared-but-uncommitted split keeps both views reading the old revision', () => {
  const volume = Volume.fromMarkup(
    encodeString('<<S:7>>一去二三里\n烟村四五家\n亭台六七座\n八九十枝花\n<<E>>'),
  );
  const preview = new ReaderView(volume, 'preview');
  const overview = new ReaderView(volume, 'overview');

  // An external view already references stanza 7's last line.
  const anchor = overview.saveAnchor(7, 'cross-reference');
  const oldText = volume.stanzaText(7);
  const splitOffset = indexOfBytes(volume.content, encodeString('亭台六七座'));
  assert.ok(splitOffset > volume.current.starts[0] && splitOffset < volume.current.ends[0]);

  const pending = volume.prepareSplit(7, 13);
  pending.prepare(splitOffset); // staged, not confirmed

  // Before commit: old id resolves in both entries, new id does not exist.
  assert.equal(volume.current.version, 0);
  assert.ok(volume.indexOfId(7) !== -1);
  assert.equal(volume.indexOfId(13), -1);
  assert.equal(preview.copyStanza(7), oldText);
  assert.equal(overview.copyStanza(7), oldText);
  assert.equal(anchor.resolve().historicalIndex, volume.indexOfId(7));

  // Confirming publishes revision 1.
  const next = pending.commit();
  assert.equal(next.version, 1);
  assert.equal(volume.current.version, 1);
  assert.deepEqual([...volume.current.ids], [7, 13]);

  // Overview index and preview copy check the same canonical positions.
  const r1 = volume.lastLineRange(7);
  const r2 = volume.lastLineRange(13);
  assert.equal(r1.text, '烟村四五家');
  assert.equal(r2.text, '八九十枝花');
  assert.equal(preview.copyStanza(13), '亭台六七座\n八九十枝花\n');
  assert.equal(overview.jumpToLastLine(13).start, r2.start);

  // The full approved text is byte-identical across the revision boundary.
  assert.equal(volume.copyAll(volume.revisions[0]), oldText);
  assert.equal(volume.copyAll(next), oldText);

  // The downloaded old-stanza excerpt still opens the pre-split version.
  const oldExcerpt = volume.excerpt(anchor);
  assert.equal(oldExcerpt.revisionVersion, 0);
  assert.equal(oldExcerpt.text(), oldText);
  assert.equal(oldExcerpt.lastChar, '花');
});

test('a saved last-line link keeps resolving to the pre-split stanza after confirmation', () => {
  const volume = Volume.fromMarkup(
    encodeString('<<S:9>>床前明月光\n疑是地上霜\n举头望明月\n低头思故乡\n<<E>>'),
  );
  const preview = new ReaderView(volume, 'preview');
  const overview = new ReaderView(volume, 'overview');

  // The overview holds a link to stanza 9's last line before any split.
  const link = overview.saveAnchor(9, 'last-line-link');
  const beforeRange = volume.lastLineRange(9);

  // A split instruction arrives in two halves; between them the link is intact.
  const at = indexOfBytes(volume.content, encodeString('举头望明月'));
  const pending = volume.prepareSplit(9, 20);
  pending.prepare(at);
  assert.equal(preview.jumpToLastLine(9).text, beforeRange.text);
  assert.equal(link.resolve().start, 0);

  pending.commit();
  // After confirmation, the pinned link still resolves against revision 0 and
  // returns the original full stanza's last line, not the shortened stanza 9.
  const resolved = link.resolve();
  assert.equal(resolved.revision.version, 0);
  const historicalLastLine = volume.lastLineRange({ index: resolved.historicalIndex }, resolved.revision);
  assert.equal(historicalLastLine.text, '低头思故乡');
  assert.equal(historicalLastLine.start, beforeRange.start);
  // Meanwhile current stanza 9's last line is the shortened one.
  assert.equal(volume.lastLineRange(9).text, '疑是地上霜');
});

test('cancelling a prepared split leaves the volume untouched', () => {
  const volume = Volume.fromMarkup(encodeString('<<S:1>>山气日夕佳\n飞鸟相与还\n<<E>>'));
  const before = volume.copyAll();
  const at = indexOfBytes(volume.content, encodeString('飞鸟'));
  assert.ok(at > 0 && at < volume.current.ends[0]);
  const pending = volume.prepareSplit(1, 2).prepare(at);
  pending.cancel();
  assert.equal(volume.current.version, 0);
  assert.equal(volume.copyAll(), before);
  assert.equal(volume.indexOfId(2), -1);
  assert.throws(() => pending.commit(), /already settled/);
});

test('split offsets must land strictly inside the source stanza', () => {
  const volume = Volume.fromMarkup(encodeString('<<S:1>>采菊东篱下\n悠然见南山\n<<E>>'));
  const end = volume.current.ends[0];
  assert.throws(() => volume.prepareSplit(1, 2).prepare(end), /strictly inside/);
  assert.throws(() => volume.prepareSplit(1, 2).prepare(0), /strictly inside/);
});

test('a split landing inside a line gives both halves correct lines and last lines', () => {
  const original = 'aaaa\nbbbb\ncccc\n';
  const volume = Volume.fromMarkup(encodeString(`<<S:1>>${original}<<E>>`));
  const at = indexOfBytes(volume.content, encodeString('bb')) + 1; // mid second line
  volume.prepareSplit(1, 2).prepare(at).commit();
  const rev = volume.current;

  assert.deepEqual([...rev.ids], [1, 2]);
  assert.equal(volume.stanzaText(1), 'aaaa\nb');
  assert.equal(volume.stanzaText(2), 'bbb\ncccc\n');
  assert.equal(volume.lastLineRange(1).text, 'b');
  assert.equal(volume.lastLineRange(2).text, 'cccc');
  assert.equal(volume.copyAll(), original); // canonical bytes unchanged
});

test('a line-boundary split keeps later stanzas line indices valid', () => {
  const volume = Volume.fromMarkup(
    encodeString('<<S:1>>aaaa\nbbbb\n<<E>><<S:2>>cccc\ndddd\n<<E>>'),
  );
  const at = indexOfBytes(volume.content, encodeString('bbbb'));
  volume.prepareSplit(1, 10).prepare(at).commit();
  assert.deepEqual([...volume.current.ids], [1, 10, 2]);
  assert.equal(volume.lastLineRange(2).text, 'dddd');
  assert.equal(volume.lastLineRange(10).text, 'bbbb');
});

test('ms-01 hand-proofread mapping matches the split before/after positions', () => {
  // Rebuild the pre-split source by removing the SPLIT marker from the raw
  // stream: stanza 1 then spans the proofread "before" range in one piece.
  const marker = gt.rawMarkers.find((m) => m.kind === 'SPLIT');
  const mergedRaw = new Uint8Array(raw.length - (marker.end - marker.start));
  mergedRaw.set(raw.subarray(0, marker.start), 0);
  mergedRaw.set(raw.subarray(marker.end), marker.start);
  const volume = Volume.fromMarkup(mergedRaw);
  const { intendedSplit } = gt;

  const rev0 = volume.current;
  assert.deepEqual([...rev0.ids], [1, 3]);
  assert.deepEqual([rev0.starts[0], rev0.ends[0]], intendedSplit.before[0].spansCanonical);

  // Re-enact the proofread split through the two-phase API and compare with
  // the hand-checked "after" mapping (same canonical byte positions).
  volume.prepareSplit(1, 2, intendedSplit.canonicalByteOffset).commit();
  const rev1 = volume.current;
  for (const expected of intendedSplit.after) {
    const i = rev1.indexOf(expected.id);
    assert.notEqual(i, -1);
    if (expected.spansCanonical) {
      assert.deepEqual([rev1.starts[i], rev1.ends[i]], expected.spansCanonical);
    }
  }
});
