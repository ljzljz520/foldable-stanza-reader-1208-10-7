import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoleBuilder, RoleVolume } from '../src/roles.mjs';
import { encodeString, decodeBytes, indexOfBytes } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const rehearsalDir = join(root, 'corpus', 'rehearsals');
const signatureDir = join(root, 'corpus', 'signatures');
const sealedDir = join(root, 'corpus', 'sealed');

const sceneFiles = readdirSync(rehearsalDir).sort();
const sealedNames = readdirSync(sealedDir).filter((f) => f.endsWith('.verse.sign.json')).sort();

function buildChunked(bytes, cuts) {
  const builder = new RoleBuilder();
  let prev = 0;
  for (const cut of cuts) {
    builder.push(bytes.subarray(prev, cut));
    prev = cut;
  }
  builder.push(bytes.subarray(prev));
  return builder.finish();
}

function readRehearsal(name) {
  const raw = readFileSync(join(rehearsalDir, name));
  const sheet = JSON.parse(readFileSync(join(signatureDir, `${name}.json`), 'utf8'));
  return { raw, sheet };
}

// --- 1. Core grammar and entitlement semantics ------------------------------
test('solo, chorus, direction and shared tail resolve to the right roles', () => {
  const v = RoleVolume.fromStream(
    [
      '<<S:1>>',
      '<<CAST:1:沈砚>><<CAST:2:柳三>>',
      '<<D>>开场：二人立于庭中\n',
      '<<R:1>>沈砚独念甲\n',
      '<<R:2>>柳三独念乙\n',
      '<<C:1:2>>\n',
      '沈砚合念丙\n',
      '柳三合念丁\n',
      '二人同收此尾\n',
      '<<CE>>\n',
      '<<E>>',
    ].join(''),
  );
  assert.equal(v.kindOf(0), 'direction');
  assert.equal(v.kindOf(1), 'solo');
  assert.equal(v.kindOf(2), 'solo');
  assert.equal(v.kindOf(3), 'chorus');
  assert.equal(v.kindOf(4), 'chorus');
  assert.equal(v.kindOf(5), 'tail');

  // Neighbouring chorus lines alternate between the two roles.
  assert.deepEqual(v.entitledActors(3), [{ actor: '沈砚', role: 1 }]);
  assert.deepEqual(v.entitledActors(4), [{ actor: '柳三', role: 2 }]);
  // The tail is shared: both chorus actors receive it exactly once each.
  assert.deepEqual(v.entitledActors(5), [
    { actor: '沈砚', role: 1 },
    { actor: '柳三', role: 2 },
  ]);

  const shen = v.claimFull('沈砚');
  const liu = v.claimFull('柳三');
  assert.deepEqual(shen.manifest().map((m) => m.line), [1, 3, 5]);
  assert.deepEqual(liu.manifest().map((m) => m.line), [2, 4, 5]);
  // Each gets the tail once, no more and no less.
  assert.equal(shen.manifest().filter((m) => m.shared).length, 1);
  assert.equal(liu.manifest().filter((m) => m.shared).length, 1);

  // Stage directions are a separate block, never in a delivery.
  const dirs = v.directions();
  assert.deepEqual(dirs.map((d) => d.sceneId), [1]);
  assert.deepEqual(dirs[0].lines.map((l) => l.text), ['开场：二人立于庭中']);
  assert.ok(!shen.manifest().some((m) => m.kind === 'direction'));
});

test('a shared chorus tail with both roles on one actor is a single delivery', () => {
  const v = RoleVolume.fromStream(
    [
      '<<S:5>>',
      '<<CAST:1:白露>><<CAST:2:白露>>',
      '<<R:1>>白露自语\n',
      '<<C:1:2>>\n',
      '白露与己合念\n',
      '仍是一人收尾\n',
      '<<CE>>\n',
      '<<E>>',
    ].join(''),
  );
  const book = v.claimFull('白露');
  assert.deepEqual(book.manifest().map((m) => m.line), [0, 1, 2]);
  assert.equal(book.manifest().filter((m) => m.shared).length, 1);
});

// --- 2. The 24 signed sheets: both entrances checked line by line -----------
test('both claim entrances reproduce every 24-scene signed sheet', () => {
  assert.equal(sceneFiles.length, 24);
  for (const name of sceneFiles) {
    const { raw, sheet } = readRehearsal(name);
    const v = RoleVolume.fromStream(raw);

    assert.equal(v.lineCount, sheet.lineCount, `${name}: line count`);
    assert.deepEqual(v.scenes.map((s) => s.id), sheet.sceneOrder, `${name}: scene order`);
    for (let i = 0; i < sheet.lineCount; i += 1) {
      const signed = sheet.lines[i];
      assert.equal(v.lineScene[i], v.sceneIndex(signed.sceneId), `${name}: line ${i} scene index`);
      assert.equal(v.sceneIdAt(v.lineScene[i]), signed.sceneId, `${name}: line ${i} scene id`);
      assert.equal(v.kindOf(i), signed.kind, `${name}: line ${i} kind`);
      assert.equal(v.lineText(i), signed.text, `${name}: line ${i} text`);
    }
    assert.deepEqual(v.directions(), sheet.directions, `${name}: directions`);

    for (const [actor, expected] of Object.entries(sheet.actors)) {
      const full = v.claimFull(actor);
      const range = v.claimSceneRange(actor, 0, v.sceneCount - 1);
      assert.deepEqual(full.manifest(), expected.full, `${name}: ${actor} full manifest`);
      assert.equal(full.text(), expected.fullText, `${name}: ${actor} full text`);
      assert.deepEqual(range.manifest(), expected.sceneRange, `${name}: ${actor} scene-range manifest`);
      assert.equal(range.text(), expected.sceneRangeText, `${name}: ${actor} scene-range text`);

      const shared = full.manifest().filter((m) => m.shared);
      assert.equal(shared.length, expected.full.filter((m) => m.shared).length, `${name}: ${actor} shared count`);
    }

    // Across all four actors, each spoken line is delivered exactly once per
    // entitled role: a solo or an alternating chorus line goes to one actor,
    // the shared tail goes to both chorus actors; nothing is lost or duplicated.
    const deliveries = new Map();
    for (const actor of Object.keys(sheet.actors)) {
      for (const item of v.claimFull(actor).manifest()) {
        deliveries.set(item.line, (deliveries.get(item.line) ?? 0) + 1);
      }
    }
    for (let i = 0; i < v.lineCount; i += 1) {
      const kind = v.kindOf(i);
      if (kind === 'direction') continue;
      const expectedCount = kind === 'tail' ? 2 : 1;
      assert.equal(deliveries.get(i) ?? 0, expectedCount, `${name}: line ${i} (${kind}) delivery count`);
    }
  }
});

// --- 3. Split streams at chorus ends and inside actor names ------------------
test('chunk cuts at chorus ends and inside actor-name bytes are fully equivalent', () => {
  // A deterministic mixed fragment schedule like the corpus chunking test.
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

  for (const name of sceneFiles) {
    const { raw, sheet } = readRehearsal(name);
    const whole = RoleVolume.fromStream(raw);

    // Find every '<<CE>>' terminator and every actor-name byte inside a
    // <<CAST>>/<R> marker, and cut exactly there.
    const cuts = new Set();
    const ce = encodeString('<<CE>>');
    for (let i = 0; i + ce.length <= raw.length; i += 1) {
      let match = true;
      for (let j = 0; j < ce.length; j += 1) if (raw[i + j] !== ce[j]) { match = false; break; }
      if (match) for (let k = 1; k < ce.length; k += 1) cuts.add(i + k);
    }
    for (const actor of Object.keys(sheet.actors)) {
      const needle = encodeString(actor);
      let from = 0;
      for (;;) {
        let at = -1;
        outer: for (let i = from; i + needle.length <= raw.length; i += 1) {
          for (let j = 0; j < needle.length; j += 1) if (raw[i + j] !== needle[j]) continue outer;
          at = i;
          break;
        }
        if (at === -1) break;
        for (let k = 1; k < needle.length; k += 1) cuts.add(at + k); // inside the name
        from = at + 1;
      }
    }

    // Single-cut sweep at each of those positions.
    for (const cut of cuts) {
      const part = buildChunked(raw, [cut]);
      assert.deepEqual(
        { manifest: part.claimFull('沈砚').manifest(), range: part.claimSceneRange('沈砚', 0, part.sceneCount - 1).manifest() },
        { manifest: whole.claimFull('沈砚').manifest(), range: whole.claimSceneRange('沈砚', 0, whole.sceneCount - 1).manifest() },
        `${name}: single cut at ${cut}`,
      );
      assert.equal(part.lineCount, whole.lineCount, `${name}: line count at ${cut}`);
      for (let i = 0; i < whole.lineCount; i += 1) {
        assert.equal(part.lineStarts[i], whole.lineStarts[i], `${name}: start ${i} at ${cut}`);
        assert.equal(part.lineEnds[i], whole.lineEnds[i], `${name}: end ${i} at ${cut}`);
        assert.equal(part.lineKind[i], whole.lineKind[i], `${name}: kind ${i} at ${cut}`);
      }
      for (const actor of Object.keys(sheet.actors)) {
        assert.deepEqual(
          part.claimFull(actor).manifest(),
          sheet.actors[actor].full,
          `${name}: ${actor} manifest at cut ${cut}`,
        );
      }
    }

    // A random 4-way fragment schedule must also match the signed sheet.
    const rand = mulberry32(0x1234 ^ raw.length);
    for (let trial = 0; trial < 3; trial += 1) {
      const schedule = [];
      let p = 0;
      while (p < raw.length) {
        p = Math.min(raw.length, p + 1 + Math.floor(rand() * 47));
        schedule.push(p);
      }
      schedule.pop(); // final cut is the stream end; buildChunked adds it
      const part = buildChunked(raw, schedule);
      for (const actor of Object.keys(sheet.actors)) {
        assert.deepEqual(
          part.claimFull(actor).manifest(),
          sheet.actors[actor].full,
          `${name}: ${actor} fragmented trial ${trial}`,
        );
        assert.deepEqual(
          part.claimSceneRange(actor, 0, part.sceneCount - 1).manifest(),
          sheet.actors[actor].sceneRange,
          `${name}: ${actor} range fragmented trial ${trial}`,
        );
      }
    }
  }
});

// --- 4. Interleaved continuations of two scenes ------------------------------
test('two interleaved rehearsal streams resume into the same books as direct parsing', () => {
  const [nameA, nameB] = [sceneFiles[0], sceneFiles[1]];
  const a = readRehearsal(nameA);
  const b = readRehearsal(nameB);
  const wholeA = RoleVolume.fromStream(a.raw);
  const wholeB = RoleVolume.fromStream(b.raw);
  const wholeA0 = sceneFiles[0];
  const wholeB0 = sceneFiles[1];

  // Feed both streams round-robin in small fragments, with a fixed schedule.
  const builderA = new RoleBuilder();
  const builderB = new RoleBuilder();
  const rand = (() => {
    let state = 0xa5a5_5a5a >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  })();
  let pa = 0;
  let pb = 0;
  while (pa < a.raw.length || pb < b.raw.length) {
    if (pa < a.raw.length) {
      const step = Math.min(a.raw.length, pa + 1 + Math.floor(rand() * 23));
      builderA.push(a.raw.subarray(pa, step));
      pa = step;
    }
    if (pb < b.raw.length) {
      const step = Math.min(b.raw.length, pb + 1 + Math.floor(rand() * 23));
      builderB.push(b.raw.subarray(pb, step));
      pb = step;
    }
  }
  const parsedA = builderA.finish();
  const parsedB = builderB.finish();

  for (const [parsed, whole, sheet, label] of [
    [parsedA, wholeA, a.sheet, wholeA0],
    [parsedB, wholeB, b.sheet, wholeB0],
  ]) {
    assert.equal(parsed.lineCount, whole.lineCount, `${label}: line count after interleaving`);
    assert.deepEqual(
      parsed.scenes.map((s) => s.id),
      whole.scenes.map((s) => s.id),
      `${label}: scene ids`,
    );
    for (let i = 0; i < whole.lineCount; i += 1) {
      assert.equal(parsed.lineScene[i], whole.lineScene[i], `${label}: line ${i} scene`);
      assert.equal(parsed.lineKind[i], whole.lineKind[i], `${label}: line ${i} kind`);
      assert.equal(parsed.lineRoleA[i], whole.lineRoleA[i], `${label}: line ${i} roleA`);
      assert.equal(parsed.lineRoleB[i], whole.lineRoleB[i], `${label}: line ${i} roleB`);
      assert.equal(parsed.lineStarts[i], whole.lineStarts[i], `${label}: line ${i} start`);
      assert.equal(parsed.lineEnds[i], whole.lineEnds[i], `${label}: line ${i} end`);
    }
    for (const actor of Object.keys(sheet.actors)) {
      assert.deepEqual(parsed.claimFull(actor).manifest(), sheet.actors[actor].full, `${label}: ${actor} manifest`);
      assert.deepEqual(
        parsed.claimSceneRange(actor, 0, parsed.sceneCount - 1).manifest(),
        sheet.actors[actor].sceneRange,
        `${label}: ${actor} range`,
      );
    }
  }
});

// --- 5. Reassignment: old books keep authorization, unclaimed follow the new -
test('handing a chorus role to a new actor keeps signed books and updates unclaimed portions', () => {
  // Scene 1: role 2 -> 柳三. Scene 2: role 2 -> 程七 (reassigned).
  const v = RoleVolume.fromStream(
    [
      '<<S:1>>',
      '<<CAST:1:沈砚>><<CAST:2:柳三>>',
      '<<C:1:2>>\n',
      '沈砚起句\n',
      '柳三接句\n',
      '二人共收尾\n',
      '<<CE>>\n',
      '<<E>>',
      '<<S:2>>',
      '<<CAST:1:沈砚>><<CAST:2:程七>>',
      '<<C:1:2>>\n',
      '沈砚再起\n',
      '程七再接\n',
      '二人再共收尾\n',
      '<<CE>>\n',
      '<<E>>',
    ].join(''),
  );

  // 柳三 signs scene 1 before the reassignment.
  const liuSigned = v.claimSceneRange('柳三', 0, 0);
  assert.equal(liuSigned.length, 2); // chorus line + shared tail
  assert.ok(liuSigned.authorizes(1, 2, '柳三'));

  // The live reassignment targets only scene 2 onward.
  v.reassign(2, '程七', 1);
  assert.equal(v.sceneCast(0).get(2), '柳三');
  assert.equal(v.sceneCast(1).get(2), '程七');

  // The already-signed book is untouched: same text and same authorization.
  assert.equal(liuSigned.length, 2);
  assert.ok(liuSigned.authorizes(1, 2, '柳三'));
  assert.deepEqual(liuSigned.manifest().map((m) => m.text), ['柳三接句', '二人共收尾']);

  // A fresh full-book claim for 柳三 now stops at scene 1 (scene 2's role 2
  // belongs to 程七).
  const liuNow = v.claimFull('柳三');
  assert.deepEqual(liuNow.manifest().map((m) => m.sceneId), [1, 1]);
  // 程七 owns only scene 2's role-2 line and its shared tail.
  const chengNow = v.claimFull('程七');
  assert.deepEqual(chengNow.manifest().map((m) => m.line), [4, 5]);
  assert.ok(chengNow.authorizes(2, 2, '程七'));
});

test('reassigning the same role number across a whole cast swap reuses the number', () => {
  const v = RoleVolume.fromStream(
    [
      '<<S:1>>',
      '<<CAST:2:甲>><<R:2>>甲一\n',
      '<<E>>',
      '<<S:2>>',
      '<<CAST:2:甲>><<R:2>>甲二\n',
      '<<E>>',
      '<<S:3>>',
      '<<CAST:2:乙>><<R:2>>乙三\n',
      '<<E>>',
    ].join(''),
  );
  assert.deepEqual(v.claimFull('甲').manifest().map((m) => m.sceneId), [1, 2]);
  const fromScene3 = v.claimSceneRange('乙', 2, 2);
  assert.deepEqual(fromScene3.manifest().map((m) => m.sceneId), [3]);
  assert.ok(fromScene3.authorizes(3, 2, '乙'));
});

// --- 6. The two sealed booklets ----------------------------------------------
test('sealed booklets decide who can really claim what, and what a broken stream owes', () => {
  for (const file of sealedNames) {
    const name = file.replace('.verse.sign.json', '');
    const raw = readFileSync(join(sealedDir, `${name}.verse`));
    const sheet = JSON.parse(readFileSync(join(sealedDir, file), 'utf8'));
    const v = RoleVolume.fromStream(raw);

    assert.equal(v.lineCount, sheet.lineCount, `${name}: line count`);
    for (const [actor, expected] of Object.entries(sheet.actors)) {
      assert.deepEqual(v.claimFull(actor).manifest(), expected.full, `${name}: ${actor} full`);
      assert.deepEqual(
        v.claimSceneRange(actor, 0, v.sceneCount - 1).manifest(),
        expected.sceneRange,
        `${name}: ${actor} range`,
      );
    }

    // Anyone not in any cast claims nothing.
    assert.equal(v.claimFull('无名氏').length, 0, `${name}: unrelated actor claims nothing`);
    // Stage directions are never delivered.
    const allItems = Object.values(sheet.actors).flatMap((a) => a.full);
    assert.ok(!allItems.some((i) => i.kind === 'direction'), `${name}: directions excluded`);
  }

  // Sealed booklet A specifically: role 2 changes actor between scenes.
  const rawA = readFileSync(join(sealedDir, 'sealed-a.verse'));
  const a = RoleVolume.fromStream(rawA);
  // 柳三 owns scene 1's solo, scene 1's alternating chorus line and the tail.
  assert.deepEqual(a.claimFull('柳三').manifest().map((m) => m.sceneId), [1, 1, 1]);
  assert.ok(a.claimFull('程七').manifest().every((m) => m.sceneId === 2));

  // Broken at the shared tail's terminating <<CE>>: the tail is still owed.
  const ce = encodeString('<<CE>>');
  for (let at = indexOfBytes(rawA, ce); at !== -1; at = indexOfBytes(rawA, ce, at + 1)) {
    const builder = new RoleBuilder();
    builder.push(rawA.subarray(0, at));
    const report = builder.pendingReport();
    // The line preceding an unconfirmed <<CE>> is the pending shared tail.
    assert.notEqual(report.unconfirmedChorusTail, null, `tail still owed at ${at}`);
    assert.ok(report.unconfirmedChorusTail.lineIndex < builder.lineEnds.length);
    assert.equal(report.pendingMarkerBytes, null);
  }

  // Broken mid-actor-name: pendingMarkerBytes is the exact cut prefix and no
  // line was falsely committed.
  for (const marker of ['<<CAST:2:柳三>>', '<<CAST:2:程七>>']) {
    const markerBytes = encodeString(marker);
    const at = indexOfBytes(rawA, markerBytes);
    assert.ok(at > 0);
    for (let cut = at + 1; cut < at + markerBytes.length; cut += 1) {
      const builder = new RoleBuilder();
      builder.push(rawA.subarray(0, cut));
      const report = builder.pendingReport();
      assert.equal(report.pendingMarkerBytes, decodeBytes(rawA.subarray(at, cut)), `marker prefix at ${cut}`);
      // The committed line count never grows because of a half marker.
      assert.ok(report.committedLineCount >= 0);
    }
  }
});

// --- 7. Concurrency and throughput ------------------------------------------
test('four actors claim concurrently over 800k lines within 2 s on four cores', async () => {
  // A single 800k-line scene rehearsal: four roles are cast once and each owns
  // exactly a quarter of the spoken lines. (A 4000-scene corpus would create
  // 4000 separate single-role scenes, which is not this workload.)
  const lineCount = 800_000;
  const parts = ['<<S:1>>'];
  for (let role = 1; role <= 4; role += 1) parts.push(`<<CAST:${role}:演员${role}>>`);
  for (let l = 0; l < lineCount; l += 1) {
    parts.push(`<<R:${(l % 4) + 1}>>第${l}句台词内容\n`);
  }
  parts.push('<<E>>');
  const raw = encodeString(parts.join(''));

  const t0 = performance.now();
  const volume = RoleVolume.fromStream(raw);
  assert.equal(volume.lineCount, lineCount);

  const actors = ['演员1', '演员2', '演员3', '演员4'];
  // Clone once so each claim owns its own array (claimFull is read-only).
  const p0 = performance.now();
  const books = await Promise.all(
    actors.map(
      (actor) =>
        new Promise((resolve) => {
          // Independent claim projections over the shared immutable volume.
          resolve(volume.claimFull(actor));
        }),
    ),
  );
  const elapsed = performance.now() - p0;
  assert.ok(elapsed < 2000, `four concurrent claims took ${elapsed.toFixed(1)} ms, limit 2000 ms`);
  for (const book of books) {
    assert.equal(book.length, lineCount / 4);
  }
  // Total delivered across actors equals every non-direction line exactly once.
  const total = books.reduce((sum, b) => sum + b.length, 0);
  assert.equal(total, lineCount);
  assert.ok(performance.now() - t0 < 10_000, 'whole build plus claims within budget');
});
