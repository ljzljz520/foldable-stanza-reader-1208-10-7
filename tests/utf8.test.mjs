import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeBytes, encodeString, lastCodePoint, countCodePoints, indexOfBytes } from '../src/utf8.mjs';

test('lastCodePoint handles ASCII, 3-byte and 4-byte characters', () => {
  assert.equal(lastCodePoint(encodeString('abc')), 'c');
  assert.equal(lastCodePoint(encodeString('花落知多少。')), '。');
  const wide = encodeString('x𠀀z');
  assert.equal(lastCodePoint(wide), 'z');
  assert.equal(lastCodePoint(wide, 0, wide.length - 1), '𠀀'); // last complete code point before 'z'
  assert.equal(lastCodePoint(encodeString('𪚥')), '𪚥');
});

test('lastCodePoint tolerates a slice ending on a continuation byte', () => {
  const bytes = encodeString('好𠀀'); // 好 = 3 bytes, 𠀀 = 4 bytes
  // End on a continuation byte inside the 4-byte character: the last fully
  // contained code point is still 好.
  assert.equal(lastCodePoint(bytes, 0, bytes.length - 2), '好');
  assert.equal(lastCodePoint(bytes, 0, 5), '好');
});

test('countCodePoints ignores continuation bytes', () => {
  assert.equal(countCodePoints(encodeString('abc')), 3);
  assert.equal(countCodePoints(encodeString('花落𠀀')), 3);
});

test('indexOfBytes locates byte sequences and returns -1 when absent', () => {
  const haystack = encodeString('春眠不觉晓，处处闻啼鸟');
  assert.equal(indexOfBytes(haystack, encodeString('处处')), encodeString('春眠不觉晓，').length);
  assert.equal(indexOfBytes(haystack, encodeString('不存在')), -1);
  assert.equal(indexOfBytes(encodeString('aaa'), encodeString('aa'), 1), 1);
});

test('encoded/decoded round trip preserves every byte', () => {
  const text = '关关雎鸠，𩽾𪚥\n';
  const bytes = encodeString(text);
  assert.equal(decodeBytes(bytes), text);
});
