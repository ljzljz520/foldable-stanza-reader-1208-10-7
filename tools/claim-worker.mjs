// Worker that projects one actor's full book from a shared, already-parsed
// role volume. The volume is shipped as its flat typed arrays plus the
// canonical bytes, so four workers can claim concurrently without re-parsing
// the stream four times.
import { parentPort, workerData } from 'node:worker_threads';
import { RoleVolume } from '../src/roles.mjs';

const { content, lineStarts, lineEnds, lineScene, lineKind, lineRoleA, lineRoleB, scenes } =
  workerData.volume;
const volume = new RoleVolume(new Uint8Array(content), {
  lineStarts: Int32Array.from(lineStarts),
  lineEnds: Int32Array.from(lineEnds),
  lineScene: Int32Array.from(lineScene),
  lineKind: Uint8Array.from(lineKind),
  lineRoleA: Int32Array.from(lineRoleA),
  lineRoleB: Int32Array.from(lineRoleB),
  scenes: scenes.map((s) => ({ ...s, cast: new Map(s.cast) })),
});
const book = volume.claimFull(workerData.actor);
parentPort.postMessage({
  actor: workerData.actor,
  length: book.length,
  checksum: book.items.reduce((sum, item) => sum + item.line + item.text.length, 0),
});
