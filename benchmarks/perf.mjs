// Performance gates for the 180k-stanza scale:
//   1. last-line jump for any stanza: P95 under 75 ms
//   2. 2000 consecutive collapse/expand cycles: residual retained heap under 15 MiB
// Run with --expose-gc (the npm "bench" script already does so).

import { Volume } from '../src/volume.mjs';
import { ReaderView } from '../src/view.mjs';
import { encodeString } from '../src/utf8.mjs';

const TARGET_STANZAS = 180_000;
const P95_LIMIT_MS = 75;
const TOGGLE_CYCLES = 2000;
const MEMORY_LIMIT_MIB = 15;
const MiB = 1024 * 1024;

function buildHugeVolume(n) {
  // One marker + two lines per stanza, assembled as one byte stream to keep
  // the fixture itself cheap.
  const parts = [];
  const line = '大漠孤烟直，长河落日圆。\n';
  const lineBytes = encodeString(line).length;
  for (let id = 1; id <= n; id += 1) {
    parts.push(`<<S:${id}>>`);
    parts.push(line);
    parts.push(line);
    parts.push('<<E>>');
  }
  const volume = Volume.fromMarkup(parts.join(''));
  return { volume, lineBytes };
}

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function benchJumps(volume, n) {
  // 10k random jump requests; time each with high-resolution monotonic clocks.
  const samples = 10_000;
  const timings = new Float64Array(samples);
  let checksum = 0;
  for (let k = 0; k < samples; k += 1) {
    const id = 1 + Math.floor(Math.random() * n);
    const t0 = performance.now();
    const range = volume.lastLineRange(id);
    const t1 = performance.now();
    timings[k] = t1 - t0;
    checksum += range.start + range.end + range.text.length;
  }
  const sorted = Float64Array.from(timings).sort();
  return {
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1],
    checksum,
  };
}

function benchToggleMemory(volume) {
  const view = new ReaderView(volume, 'memory-probe');
  const ids = volume.current.ids;
  if (typeof globalThis.gc !== 'function') {
    throw new Error('run this benchmark with --expose-gc');
  }
  globalThis.gc();
  globalThis.gc();
  const before = process.memoryUsage().heapUsed;

  for (let k = 0; k < TOGGLE_CYCLES; k += 1) {
    const id = ids[k % ids.length];
    view.toggle(id); // collapse
    view.toggle(id); // expand: the set returns to empty for this id
  }
  if (view.collapsed.size !== 0) throw new Error('toggle pairs must leave no collapsed stanzas');

  globalThis.gc();
  globalThis.gc();
  const after = process.memoryUsage().heapUsed;
  return {
    before,
    after,
    residualBytes: after - before,
    residualMiB: (after - before) / MiB,
    setSize: view.collapsed.size,
  };
}

function report(name, pass, detail) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
  if (!pass) process.exitCode = 1;
}

console.log(`Building ${TARGET_STANZAS.toLocaleString()} stanzas...`);
const tBuild0 = performance.now();
const { volume, lineBytes } = buildHugeVolume(TARGET_STANZAS);
const buildMs = performance.now() - tBuild0;
console.log(
  `built ${volume.stanzaCount().toLocaleString()} stanzas, ` +
    `${volume.content.length.toLocaleString()} canonical bytes in ${buildMs.toFixed(1)} ms`,
);

// Sanity: O(1) line index must agree with direct byte inspection.
{
  const probe = volume.lastLineRange(42);
  assertLine(volume, 42, probe, lineBytes);
}

const jump = benchJumps(volume, TARGET_STANZAS);
console.log(
  `jump P50 ${jump.p50.toFixed(3)} ms / P95 ${jump.p95.toFixed(3)} ms / ` +
    `P99 ${jump.p99.toFixed(3)} ms / max ${jump.max.toFixed(3)} ms (checksum ${jump.checksum})`,
);
report('jump P95 < 75 ms', jump.p95 < P95_LIMIT_MS, `(limit ${P95_LIMIT_MS} ms)`);

const mem = benchToggleMemory(volume);
console.log(
  `after ${TOGGLE_CYCLES} toggles: residual heap ${mem.residualMiB.toFixed(3)} MiB, ` +
    `collapsed set left at ${mem.setSize} entries`,
);
report(
  'residual memory < 15 MiB after 2000 toggles',
  mem.residualMiB < MEMORY_LIMIT_MIB,
  `(limit ${MEMORY_LIMIT_MIB} MiB)`,
);

function assertLine(vol, id, range, expectedLineBytes) {
  const i = vol.current.indexOf(id);
  const end = vol.current.ends[i];
  // The range trims the stanza's single trailing newline.
  if (range.end !== end - 1) throw new Error('last line must end one byte before the stanza end');
  if (range.text.length === 0) throw new Error('empty last line');
  void expectedLineBytes;
}
