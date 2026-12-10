// Four-core throughput gate for role delivery books.
//
// Builds an ~800k-line role-marked rehearsal (one scene, four roles) and parses
// it once on the main thread. Then four actors claim concurrently in four
// worker threads, each projecting its own full book from the shared flat
// arrays. The four books must arrive within 2 s of the claim start on a
// four-core machine, and their delivery totals must cover every spoken line
// exactly once (each actor owns exactly a quarter).
//
// Run with: node tools/claim-bench.mjs   (the npm "bench:roles" script)

import { Worker } from 'node:worker_threads';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeString } from '../src/utf8.mjs';
import { RoleVolume } from '../src/roles.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const workerFile = join(here, 'claim-worker.mjs');
const LINE_COUNT = 800_000;
const TIME_LIMIT_MS = 2000;

function buildParts() {
  const parts = ['<<S:1>>'];
  for (let role = 1; role <= 4; role += 1) parts.push(`<<CAST:${role}:演员${role}>>`);
  for (let l = 0; l < LINE_COUNT; l += 1) {
    parts.push(`<<R:${(l % 4) + 1}>>第${l}句台词内容\n`);
  }
  parts.push('<<E>>');
  return parts;
}

function serializable(volume) {
  return {
    content: volume.content,
    lineStarts: volume.lineStarts,
    lineEnds: volume.lineEnds,
    lineScene: volume.lineScene,
    lineKind: volume.lineKind,
    lineRoleA: volume.lineRoleA,
    lineRoleB: volume.lineRoleB,
    scenes: volume.scenes.map((s) => ({ id: s.id, lineStart: s.lineStart, lineCount: s.lineCount, cast: [...s.cast] })),
  };
}

function runWorker(snapshot, actor) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, { workerData: { volume: snapshot, actor } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`worker ${actor} exited ${code}`));
    });
  });
}

const raw = encodeString(buildParts().join(''));
const volume = RoleVolume.fromStream(raw);
if (volume.lineCount !== LINE_COUNT) throw new Error(`line count ${volume.lineCount}`);
const snapshot = serializable(volume);

const actors = ['演员1', '演员2', '演员3', '演员4'];
const t0 = performance.now();
const results = await Promise.all(actors.map((actor) => runWorker(snapshot, actor)));
const elapsed = performance.now() - t0;

let ok = true;
for (const result of results) {
  if (result.length !== LINE_COUNT / 4) {
    ok = false;
    console.log(`FAIL  ${result.actor} got ${result.length}, expected ${LINE_COUNT / 4}`);
  }
}
const total = results.reduce((sum, r) => sum + r.length, 0);
const covered = total === LINE_COUNT;
if (elapsed >= TIME_LIMIT_MS) ok = false;

console.log(
  `${ok ? 'PASS' : 'FAIL'}  four actors over ${LINE_COUNT.toLocaleString()} lines: ` +
    `${elapsed.toFixed(1)} ms (limit ${TIME_LIMIT_MS} ms), total deliveries ${total} ` +
    `(${covered ? 'covers every line once' : 'COVERAGE MISMATCH'})`,
);
if (!ok) process.exitCode = 1;
