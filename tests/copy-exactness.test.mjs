import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { Volume } from '../src/volume.mjs';
import { ReaderView } from '../src/view.mjs';
import { decodeBytes, encodeString } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const msDir = join(here, '..', 'corpus', 'manuscripts');
const gtDir = join(here, '..', 'corpus', 'ground-truth');
const files = readdirSync(msDir).sort();

function digest(text) {
  return createHash('sha256').update(encodeString(text)).digest('hex');
}

for (const file of files) {
  test(`${file}: copy output, stanza numbers and last characters stay exact under arbitrary folds`, () => {
    const raw = readFileSync(join(msDir, file));
    const gt = JSON.parse(readFileSync(join(gtDir, `${file}.json`), 'utf8'));
    const volume = Volume.fromMarkup(raw);
    const expectedAll = gt.stanzas.map((s) => s.text).join('');
    assert.equal(volume.copyAll(), expectedAll);
    assert.equal(digest(volume.copyAll()), gt.sha256);

    const preview = new ReaderView(volume, 'preview');
    const overview = new ReaderView(volume, 'overview');
    const ids = gt.proofreadStanzaOrder;

    // Collapse an arbitrary, different subset in each view.
    ids.forEach((id, i) => {
      if (i % 2 === 0) preview.collapse(id);
      if (i % 3 === 0) overview.collapse(id);
    });

    // Folds never change copied text, numbering, or last characters.
    assert.equal(preview.copyAll(), expectedAll);
    assert.equal(overview.copyAll(), expectedAll);
    gt.stanzas.forEach((s, i) => {
      assert.equal(volume.stanzaIdAt(i), s.id);
      assert.equal(volume.stanzaText({ index: i }), s.text);
      assert.equal(volume.lastChar({ index: i }), s.lastChar);
      assert.deepEqual([...volume.current.ids], gt.proofreadStanzaOrder);
    });

    // Expand everything in preview only; overview keeps its own state.
    preview.expandAll();
    assert.deepEqual(preview.snapshot().collapsed, []);
    assert.ok(overview.snapshot().collapsed.length > 0);
  });
}

test('last-line jump returns the exact final line bytes of any stanza', () => {
  const volume = Volume.fromMarkup(readFileSync(join(msDir, 'ms-01.verse')));
  const gt = JSON.parse(readFileSync(join(gtDir, 'ms-01.verse.json'), 'utf8'));
  gt.stanzas.forEach((s, i) => {
    const expectedLastLine = s.text.split('\n').filter((l) => l.length > 0).at(-1);
    const range = volume.lastLineRange({ index: i });
    assert.equal(range.text, expectedLastLine);
    assert.equal(decodeBytes(volume.content.subarray(range.start, range.end)), expectedLastLine);
  });
});

test('the two views have fully independent fold state', () => {
  const volume = Volume.fromMarkup(readFileSync(join(msDir, 'ms-02.verse')));
  const preview = new ReaderView(volume, 'preview');
  const overview = new ReaderView(volume, 'overview');
  const id = volume.stanzaIdAt(0);

  preview.collapse(id);
  assert.equal(preview.isCollapsed(id), true);
  assert.equal(overview.isCollapsed(id), false);

  overview.toggle(id);
  assert.equal(overview.isCollapsed(id), true);
  preview.expand(id);
  assert.equal(preview.isCollapsed(id), false);
  assert.equal(overview.isCollapsed(id), true);

  overview.expandAll();
  assert.equal(overview.isCollapsed(id), false);
});

test('copying after every stanza is collapsed still reproduces the approved whole volume', () => {
  const file = 'ms-10.verse';
  const raw = readFileSync(join(msDir, file));
  const gt = JSON.parse(readFileSync(join(gtDir, `${file}.json`), 'utf8'));
  const volume = Volume.fromMarkup(raw);
  const view = new ReaderView(volume, 'all-collapsed');
  for (const id of gt.proofreadStanzaOrder) view.collapse(id);
  assert.equal(view.copyAll(), gt.stanzas.map((s) => s.text).join(''));
});
