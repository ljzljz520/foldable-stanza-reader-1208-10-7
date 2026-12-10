import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamingParser, MarkupError, IncompleteMarkerError } from '../src/parser.mjs';
import { encodeString } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, '..', 'corpus', 'manuscripts');

function events(markup) {
  const seen = [];
  const parser = new StreamingParser({
    onOpen: (id, start, end) => seen.push(['open', id, start, end]),
    onClose: (id, start, end) => seen.push(['close', id, start, end]),
    onSplit: (id, start, end) => seen.push(['split', id, start, end]),
    onRoleMark: (body, start, end) => seen.push(['role', body, start, end]),
  });
  parser.push(encodeString(markup));
  parser.finish();
  return seen;
}

test('existing manuscripts still parse unchanged with role handlers attached', () => {
  const raw = readFileSync(join(corpus, 'ms-01.verse'));
  const seen = [];
  const parser = new StreamingParser({
    onOpen: (id) => seen.push(['open', id]),
    onClose: (id) => seen.push(['close', id]),
    onSplit: (id) => seen.push(['split', id]),
    onRoleMark: (body) => seen.push(['role', body.kind]),
  });
  parser.push(raw);
  parser.finish();
  assert.deepEqual(
    seen.map((e) => e.slice(0, 2)),
    [
      ['open', 1],
      ['split', 2],
      ['close', 2],
      ['open', 3],
      ['close', 3],
    ],
  );
});

test('cast, solo, direction and chorus markers decode with their arguments', () => {
  const seen = events(
    [
      '<<S:1>>',
      '<<CAST:1:沈砚>>',
      '<<CAST:2:柳三郎>>',
      '<<D>>灯亮\n',
      '<<R:1>>一\n',
      '<<C:1:2>>\n两\n三\n',
      '<<CE>>',
      '<<R:2>>四\n',
      '<<E>>',
    ].join(''),
  );
  const roleMarks = seen.filter((e) => e[0] === 'role').map((e) => e[1]);
  assert.deepEqual(roleMarks[0], { kind: 'CAST', role: 1, actor: '沈砚' });
  assert.deepEqual(roleMarks[1], { kind: 'CAST', role: 2, actor: '柳三郎' });
  assert.deepEqual(roleMarks[2], { kind: 'D', id: null });
  assert.deepEqual(roleMarks[3], { kind: 'R', role: 1, actor: null });
  assert.deepEqual(roleMarks[4], { kind: 'C', roleA: 1, roleB: 2 });
  assert.deepEqual(roleMarks[5], { kind: 'CE', id: null });
  assert.deepEqual(roleMarks[6], { kind: 'R', role: 2, actor: null });
});

test('malformed role markers are rejected at the parser boundary', () => {
  const cases = [
    ['<<CAST:1>>', /needs an actor name/],
    ['<<CAST:0:甲>>', /positive integer role id/],
    ['<<CAST:x:甲>>', /positive integer role id/],
    ['<<R>>', /positive integer role id/],
    ['<<C:1>>', /two positive integer role ids/],
    ['<<C:1:1>>', /double-cast the same role/],
    ['<<C:a:b>>', /two positive integer role ids/],
    ['<<D:1>>', /takes no argument/],
    ['<<CE:x>>', /takes no argument/],
    ['<<UNKNOWN>>', /unknown markup marker/],
  ];
  for (const [marker, pattern] of cases) {
    const parser = new StreamingParser();
    assert.throws(
      () => {
        parser.push(encodeString(`<<S:1>>${marker}\n<<E>>`));
        parser.finish();
      },
      (error) => error instanceof MarkupError && pattern.test(error.message),
      marker,
    );
  }
});

test('a role marker outside a stanza is rejected', () => {
  const parser = new StreamingParser();
  assert.throws(() => {
    parser.push(encodeString('<<R:1>>词\n'));
    parser.finish();
  }, /outside of a stanza/);
});

test('a cut inside a role marker surfaces as an incomplete marker', () => {
  const markup = '<<S:1>><<CAST:1:沈砚>>\n<<R:1>>词\n<<E>>';
  const at = markup.indexOf('<<CAST') + 5; // inside the cast marker
  const parser = new StreamingParser();
  parser.push(encodeString(markup.slice(0, at)));
  assert.throws(() => parser.finish(), IncompleteMarkerError);
});
