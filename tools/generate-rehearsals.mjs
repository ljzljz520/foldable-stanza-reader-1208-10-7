// Generates the role-rehearsal verification corpus.
//
// corpus/rehearsals/scene-01.verse .. scene-24.verse are 24 role-marked
// rehearsal streams. Each scene binds four role numbers to four actors via
// <<CAST>>, marks solo lines with <<R:role>>, opens a short chorus block with
// <<C:a:b>> (the alternating lines and the shared tail), and separates each
// scene with stage directions.
//
// corpus/signatures/scene-XX.verse.json is the clerk's signed sheet: the
// canonical bytes, the per-line scene/kind/role record, and, for every actor,
// the exact ordered manifest they are entitled to from each of the two claim
// entrances (full book and scene-range book).
//
// corpus/sealed/  holds two hand-written rehearsal booklets (plus their signed
// sheets) used to prove who can really claim what, and what a broken stream
// still owes.
//
// Everything is deterministic: a fixed PRNG seed reproduces the corpus, and the
// signed sheets are produced by parsing the exact bytes written to disk.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { RoleBuilder, RoleVolume } from '../src/roles.mjs';
import { encodeString } from '../src/utf8.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const rehearsalDir = join(root, 'corpus', 'rehearsals');
const signatureDir = join(root, 'corpus', 'signatures');
const sealedDir = join(root, 'corpus', 'sealed');
mkdirSync(rehearsalDir, { recursive: true });
mkdirSync(signatureDir, { recursive: true });
mkdirSync(sealedDir, { recursive: true });

const ACTORS = ['沈砚', '柳三', '白露', '程七'];
const ROLES = [1, 2, 3, 4];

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

const CJK = '关关雎鸠在河之洲窈窕淑女君子好逑床前明月光疑是地上霜举头望明月低头思故乡';
const PUNCT = '，。？！；：';
const WIDE = '𠀀𩽾𪚥'; // 4-byte UTF-8 characters

function makeLine(rand, wide) {
  const chars = [];
  const n = 3 + Math.floor(rand() * 7);
  for (let i = 0; i < n; i += 1) chars.push(CJK[Math.floor(rand() * CJK.length)]);
  if (rand() < 0.6) chars.push(PUNCT[Math.floor(rand() * PUNCT.length)]);
  if (wide && rand() < 0.2) chars.push(WIDE[Math.floor(rand() * WIDE.length)]);
  return chars.join('');
}

// Build one scene's markup. `castFor` maps role -> actor for this scene, so a
// scene can deliberately reuse a role number for a different actor.
function sceneMarkup(sceneNumber, rand, castFor, wide, { swap }) {
  const out = [`<<S:${sceneNumber}>>\n`];
  for (const role of ROLES) out.push(`<<CAST:${role}:${castFor(role)}>>`);
  out.push('\n');
  out.push(`<<D>>场${sceneNumber}开演，${makeLine(rand, wide)}\n`);

  // Two solo lines per role, interleaved so neighbouring lines belong to
  // different actors.
  for (let round = 0; round < 2; round += 1) {
    for (const role of ROLES) {
      out.push(`<<R:${role}>>${makeLine(rand, wide)}\n`);
    }
  }

  // A chorus block between two roles: alternating lines plus a shared tail.
  const [a, b] = swap ? [2, 1] : [1, 2];
  out.push(`<<D>>场${sceneNumber}合念起\n`);
  out.push(`<<C:${a}:${b}>>\n`);
  const chorusLines = 2 + Math.floor(rand() * 3); // 2..4 alternating lines
  for (let i = 0; i < chorusLines; i += 1) out.push(`${makeLine(rand, wide)}\n`);
  out.push(`${makeLine(rand, wide)}\n`); // the tail
  out.push('<<CE>>\n');
  out.push(`<<D>>场${sceneNumber}合念止\n`);

  // A closing solo by two of the four roles.
  out.push(`<<R:3>>${makeLine(rand, wide)}\n`);
  out.push(`<<R:4>>${makeLine(rand, wide)}\n`);
  out.push('<<E>>');
  return out.join('');
}

function manifestOf(book) {
  return book.items.map((item) => ({
    sceneId: item.sceneId,
    line: item.line,
    kind: item.kind,
    role: item.role,
    shared: item.shared,
    text: item.text,
  }));
}

function signSheet(name, raw, volume) {
  const lines = [];
  for (let i = 0; i < volume.lineCount; i += 1) {
    lines.push({
      line: i,
      sceneId: volume.sceneIdAt(volume.lineScene[i]),
      kind: volume.kindOf(i),
      roleA: volume.lineRoleA[i],
      roleB: volume.lineRoleB[i],
      text: volume.lineText(i),
    });
  }
  const actors = {};
  for (const actor of ACTORS) {
    const full = volume.claimFull(actor);
    const range = volume.claimSceneRange(actor, 0, volume.sceneCount - 1);
    actors[actor] = {
      full: manifestOf(full),
      fullText: full.text(),
      sceneRange: manifestOf(range),
      sceneRangeText: range.text(),
    };
  }
  return {
    play: name,
    rawByteLength: raw.length,
    canonicalByteLength: volume.content.length,
    sha256: createHash('sha256').update(volume.content).digest('hex'),
    sceneOrder: volume.scenes.map((s) => s.id),
    lineCount: volume.lineCount,
    lines,
    directions: volume.directions(),
    actors,
  };
}

function parseBytes(raw) {
  const builder = new RoleBuilder();
  builder.push(raw);
  return builder.finish();
}

// --- 24 generated scenes ----------------------------------------------------
const rand = mulberry32(0x5eed_1234);
for (let n = 1; n <= 24; n += 1) {
  const name = `scene-${String(n).padStart(2, '0')}.verse`;
  const wide = n % 4 === 0;
  // Scenes 9 and 17 deliberately hand role 2 to a different actor than the
  // baseline, to exercise mid-rehearsal reassignment in the corpus itself.
  const castFor = (role) => {
    if (n === 9 && role === 2) return '程七';
    if (n === 17 && role === 4) return '柳三';
    return ACTORS[(role - 1) % ACTORS.length];
  };
  // The two chorus partners swap roles in every third scene.
  const raw = encodeString(sceneMarkup(n, rand, castFor, wide, { swap: n % 3 === 0 }));
  const volume = parseBytes(raw);
  writeFileSync(join(rehearsalDir, name), raw);
  writeFileSync(join(signatureDir, `${name}.json`), `${JSON.stringify(signSheet(name, raw, volume), null, 2)}\n`);
}

// --- sealed hand-written booklets ------------------------------------------
function writeSealed(name, markup) {
  const raw = encodeString(markup);
  const volume = RoleVolume.fromStream(raw);
  writeFileSync(join(sealedDir, `${name}.verse`), raw);
  writeFileSync(join(sealedDir, `${name}.verse.sign.json`), `${JSON.stringify(signSheet(name, raw, volume), null, 2)}\n`);
  return raw;
}

// Booklet A: two scenes, a chorus whose tail is shared by roles 1 and 2, and a
// stage direction. Role 2 is reassigned to a new actor at scene 2, but scene 1
// must keep its original authorization.
writeSealed(
  'sealed-a',
  [
    '<<S:1>>',
    '<<CAST:1:沈砚>><<CAST:2:柳三>>',
    '<<D>>开场：二人立于庭中\n',
    '<<R:1>>沈砚先引一句\n',
    '<<R:2>>柳三接一句\n',
    '<<C:1:2>>\n',
    '沈砚合念上句\n',
    '柳三合念下句\n',
    '二人同收此尾\n',
    '<<CE>>\n',
    '<<E>>',
    '<<S:2>>',
    '<<CAST:1:沈砚>><<CAST:2:程七>>',
    '<<D>>换人：程七代柳三\n',
    '<<R:2>>程七续领此角\n',
    '<<R:1>>沈砚收场\n',
    '<<E>>',
  ].join(''),
);

// Booklet B: a different cast, a chorus where both roles map to the SAME actor
// for one scene (so the tail is a single delivery, not two), and a solo that
// has no matching cast entry (nobody can claim it).
writeSealed(
  'sealed-b',
  [
    '<<S:5>>',
    '<<CAST:1:白露>><<CAST:2:白露>><<CAST:3:程七>>',
    '<<D>>灯暗，鼓声起\n',
    '<<R:3>>程七独白一段\n',
    '<<R:1>>白露自语\n',
    '<<C:1:2>>\n',
    '白露与己合念\n',
    '仍是一人收尾\n',
    '<<CE>>\n',
    '<<E>>',
    '<<S:6>>',
    '<<CAST:1:白露>>',
    '<<D>>灯复明\n',
    '<<R:3>>此角无人挂名\n',
    '<<R:1>>白露作结\n',
    '<<E>>',
  ].join(''),
);

console.log(`wrote 24 rehearsal scenes and 2 sealed booklets to ${root}/corpus`);
