// UTF-8 byte helpers shared by the parser and the volume model.
// All offsets in the engine are byte offsets; strings are only materialized
// at read boundaries so canonical bytes can never be altered by normalization.

const decoder = new TextDecoder('utf-8', { fatal: false });
const encoder = new TextEncoder();

export function decodeBytes(bytes) {
  return decoder.decode(bytes);
}

export function encodeString(text) {
  return encoder.encode(text);
}

// First offset of a byte needle inside a byte haystack, or -1 when absent.
export function indexOfBytes(haystack, needle, from = 0) {
  outer: for (let i = from; i + needle.length <= haystack.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

// Decode the last complete code point of a non-empty byte slice.
// Continuation bytes (0b10xxxxxx) are skipped backwards, and a lead byte whose
// full character does not fit inside the slice (a truncated multibyte tail) is
// skipped as well, so the result is always the last fully contained character.
export function lastCodePoint(bytes, start = 0, end = bytes.length) {
  let p = end - 1;
  while (p >= start && (bytes[p] & 0xc0) === 0x80) p -= 1;
  while (p >= start) {
    const lead = bytes[p];
    let width = 1;
    if ((lead & 0xe0) === 0xc0) width = 2;
    else if ((lead & 0xf0) === 0xe0) width = 3;
    else if ((lead & 0xf8) === 0xf0) width = 4;
    if (p + width <= end) return decoder.decode(bytes.subarray(p, p + width));
    p -= 1; // truncated character at the tail: keep scanning backwards
    while (p >= start && (bytes[p] & 0xc0) === 0x80) p -= 1;
  }
  return '';
}

export function countCodePoints(bytes, start = 0, end = bytes.length) {
  let n = 0;
  for (let i = start; i < end; i += 1) {
    if ((bytes[i] & 0xc0) !== 0x80) n += 1;
  }
  return n;
}
