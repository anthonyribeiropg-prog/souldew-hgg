// HeartGold/SoulSilver ROMs on hg-engine – Pokémon HeartGold Generations (shared/hackprofiles.mjs, shared/live/
// hgengine.mjs): they keep HeartGold's header (IPKE, "POKEMON HG") and its party struct, but number their Pokémon (544–1075
// = the National Dex + 50, forms after them), moves, abilities and items their own way. Recognised by what the ROM holds,
// never by a checksum or a file name; read with the National Dex's numbers, what isn't safe for it switched off. The
// synthetic ROM below has hg-engine's layout (include/constants/species.h, src/pokemon.c, data/FormToSpeciesMapping.c)
// with names from the app's own lists; the last test runs on a real ROM when there is one:
//   SOULDEW_TEST_ROMS=/folder/with/roms node --test test/hgengine.test.mjs
// (any .nds in the folder recognised as hg-engine – "Pokemon HeartGold Generations v2.0.nds"; never commit ROMs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hackProfile, hackOff, engineProfile, baseCodeOf } from '../shared/hackprofiles.mjs';
import { identifyRom, matchHackHeader, matchCatalog } from '../shared/romid.mjs';
import { findEntry, engineEntry, readLiveParty, readLiveBattle, LiveTables } from '../shared/live/parse.mjs';
import { encryptPK4 } from '../shared/gen4save.mjs';
import { hgEngineFacts, hgEngineSpecies, hgEngineTables, hgFormTable, hgAbility } from '../shared/live/hgengine.mjs';
import { romTypes } from '../shared/live/romtypes.mjs';
import { linkUnavailable } from '../shared/link.mjs';
import { cheatSupported } from '../shared/live/cheats.mjs';
import { raidSupport } from '../shared/live/raidhp.mjs';
import { battleOk } from '../shared/live/selfcheck.mjs';
import { ndsRom, narc } from './fixtures/nds.mjs';

const DATA = mkdtempSync(join(tmpdir(), 'sls-hgengine-'));
process.env.SLS_DATA_DIR = DATA;
const { scanLibrary } = await import('../server/lib/library.mjs');
const { romData } = await import('../server/lib/romloc.mjs');
const { saveParser, isHgssGame } = await import('../server/lib/savewatch.mjs');
test.after(() => rmSync(DATA, { recursive: true, force: true }));

const json = (f) => JSON.parse(readFileSync(new URL(`../shared/data/${f}`, import.meta.url), 'utf8'));
const SHARED = decodeURIComponent(new URL('../shared/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1');
const catalog = json('catalog.json');
const TABLE = json('addresses.json');
const api = json('pokeapi.json');
const gen4 = json('gen4.json');
const LANGS = ['en', 'de', 'fr', 'es', 'it'];
const EN = api.names.en;
const OPTS = {
  dexNames: EN, dexNamesOther: ['de', 'fr', 'es', 'it'].map((l) => api.names[l]), gen4Chars: gen4.chars,
  moveNames: LANGS.map((l) => api.moves[l]), abilityNames: LANGS.map((l) => api.abilities[l]),
};
const T = new LiveTables({ gen4 });

// ---------------------------------------------------------------- a synthetic hg-engine HeartGold

const put16 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; };
const put32 = (b, o, v) => { put16(b, o, v & 0xffff); put16(b, o + 2, (v >>> 16) & 0xffff); };
// the Gen 4 code of a character (inverse of gen4.json chars); one it doesn't have is left out
const code4 = Object.fromEntries(Object.entries(gen4.chars).map(([k, v]) => [v, Number(k)]));
/** An encrypted Gen 4 message file (the inverse of romloc.mjs gen4Messages). */
function gen4Text(strings, seed = 0x1234) {
  const enc = strings.map((s) => [...[...String(s)].map((c) => code4[c]).filter((c) => c !== undefined), 0xffff]);
  const head = 4 + strings.length * 8;
  const b = new Uint8Array(head + enc.reduce((n, e) => n + e.length * 2, 0));
  put16(b, 0, strings.length);
  put16(b, 2, seed);
  let off = head;
  enc.forEach((e, i) => {
    const k = (((seed * 0x2fd) & 0xffff) * (i + 1)) & 0xffff;
    const k32 = (k | (k << 16)) >>> 0;
    put32(b, 4 + i * 8, (off ^ k32) >>> 0);
    put32(b, 8 + i * 8, (e.length ^ k32) >>> 0);
    let ck = (0x91bd3 * (i + 1)) & 0xffff;
    e.forEach((c, j) => {
      put16(b, off + j * 2, c ^ ck);
      ck = (ck + 0x493d) & 0xffff;
    });
    off += e.length * 2;
  });
  return b;
}

// hg-engine's species: 1–493, Egg, Bad Egg, 496–543 unused, 544–1075 the National Dex + 50, then three forms – Mega
// Venusaur, Mega Charizard X, Alolan Rattata (FormToSpeciesMapping order). The game shortens long names to 10 letters.
const FORM_START = 1076;
const FORMS = [{ base: 3, form: 1 }, { base: 6, form: 1 }, { base: 19, form: 1 }];
const PERSONAL = FORM_START + FORMS.length;
const SHORT = { 806: 'Blacefalon', 823: 'Corviknite', 993: 'Iron Neck' };
function speciesNames() {
  const n = EN.slice(0, 494);
  n.push('Egg', 'Bad Egg');
  while (n.length < 544) n.push('-----');
  for (let id = 494; id <= 1025; id++) n.push(SHORT[id] || EN[id]);
  while (n.length < PERSONAL) n.push('-----');
  return n;
}
// moves: HeartGold's 467, three placeholders, then Hone Claws (the National #468) … as hg-engine numbers them
const MOVES = [...api.moves.en.slice(0, 468), 'MOVE_468', 'MOVE_469', 'MOVE_470', 'Hone Claws', 'Wide Guard', 'Temper Flare'];
// abilities: the National ones, then hg-engine's own order at the end (Hospitality is its 299, the National #299 Mind’s Eye)
const ABILITIES = [...api.abilities.en.slice(0, 299), 'Hospitality', 'Mind’s Eye'];
const ITEMS = ['None', 'Master Ball', 'Ultra Ball', 'Great Ball', 'Poké Ball', ...Array.from({ length: 600 }, (_, i) => `Item ${i + 5}`)];
ITEMS[540] = 'Charizardite X';

function personal({ count = PERSONAL } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const e = new Uint8Array(44);
    // types: Normal (0) everywhere, Fairy (9) for Clefairy, Bunnelby's slot (709) Normal/Ground (0, 4), Alolan Rattata
    // Dark/Normal (17, 0), Mega Charizard X Fire/Dragon (10, 16); catch rate 45
    const t = i === 35 ? [9, 9] : i === 709 ? [0, 4] : i === FORM_START + 2 ? [17, 0] : i === FORM_START + 1 ? [10, 16] : [0, 0];
    e[6] = t[0];
    e[7] = t[1];
    e[8] = 45;
    return e;
  });
}
function addons() {
  const files = Array.from({ length: 14 }, () => new Uint8Array(4));
  const data = new Uint8Array(FORM_START * 64);
  const back = new Uint8Array(FORMS.length * 2);
  FORMS.forEach((f, i) => {
    put16(data, (32 * f.base + f.form - 1) * 2, (FORM_START + i) | (f.base === 19 ? 0 : 0x8000));
    put16(back, i * 2, f.base);
  });
  files[11] = data;
  files[12] = back;
  return files;
}
function hgEngineRom({ code = 'IPKE', names = speciesNames(), count = PERSONAL } = {}) {
  const banks = Array.from({ length: 751 }, () => gen4Text(['']));
  banks[222] = gen4Text(ITEMS);
  banks[237] = gen4Text(names);
  banks[720] = gen4Text(ABILITIES);
  banks[750] = gen4Text(MOVES);
  return ndsRom({ title: 'POKEMON HG', code, files: { 'a/0/0/2': narc(personal({ count })), 'a/0/2/7': narc(banks), 'a/0/2/8': narc(addons()) } });
}
let ROM = null;
const rom = () => (ROM ||= hgEngineRom());

// ---------------------------------------------------------------- recognised by its content

test('hg-engine: recognised by its content – HeartGold’s or SoulSilver’s code with far more personal data than 508', () => {
  assert.deepEqual(hgEngineFacts(rom()), { engine: 'hg-engine', personal: PERSONAL });
  assert.ok(hgEngineFacts(hgEngineRom({ code: 'IPGF' })), 'SoulSilver, any language');
  // HeartGold itself (508 entries – a hack that only retouched its data keeps them) and other games: no
  assert.equal(hgEngineFacts(hgEngineRom({ count: 508, names: speciesNames().slice(0, 508) })), null);
  assert.equal(hgEngineFacts(hgEngineRom({ code: 'CPUE' })), null, 'Platinum');
  assert.equal(hgEngineFacts(hgEngineRom({ code: 'IREO' })), null, 'Black 2');
  assert.equal(hgEngineFacts(new Uint8Array(0x100)), null);
  // the header alone says HeartGold: no checksum, no file name, no code of its own
  const h = identifyRom(rom().subarray(0, 0x200), 'nds');
  assert.deepEqual([h.system, h.code, h.title], ['nds', 'IPKE', 'POKEMON HG']);
  assert.equal(matchHackHeader(h, catalog), null, 'by its header it is HeartGold');
  assert.equal(matchHackHeader({ ...h, engine: 'hg-engine' }, catalog)?.id, 'heartgold-generations');
  assert.equal(matchCatalog(h, catalog)?.game?.id, 'pokemon-heartgold');
});

test('hg-engine: one profile – built on HeartGold, no code of its own, randomizer, link, raids and cheats off', () => {
  const p = engineProfile('hg-engine');
  assert.equal(p.hackId, 'heartgold-generations');
  assert.equal(p.code, null);
  assert.equal(p.randomizer, 'unsupported');
  assert.equal(hackProfile({ hackId: 'heartgold-generations' }), p);
  assert.equal(hackProfile({ system: 'nds', engine: 'hg-engine' }), p);
  assert.equal(hackProfile({ system: 'nds', code: 'IPKE' }), null, 'HeartGold itself has no profile');
  assert.equal(baseCodeOf('IPKE'), 'IPKE');
  assert.equal(baseCodeOf(''), '', 'no code: never the profile’s base code');
  for (const f of ['link', 'raid', 'cheats']) assert.equal(hackOff({ hackId: 'heartgold-generations' }, f), true, f);
  assert.equal(hackOff({ system: 'nds', code: 'IPKE' }, 'cheats'), false, 'HeartGold keeps its cheats');
  const h = catalog.hacks.find((x) => x.id === p.hackId);
  assert.equal(h.uprCompatible, 'no', 'the New-run wizard turns the randomizer off (UPR ZX would break the ROM)');
  assert.equal(h.baseGameId, 'pokemon-heartgold');
  assert.equal(h.romEngine, 'hg-engine');
  assert.equal(linkUnavailable({ system: 'nds', code: 'IPKE', hackId: p.hackId }), 'hack');
  assert.equal(linkUnavailable({ system: 'nds', code: 'IPKE' }), null, 'HeartGold links');
});

test('hg-engine: the library recognises the ROM by its content – as the hack, its game HeartGold – also in a zip and after an update', () => {
  const lib = join(DATA, 'Library');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'whatever name.nds'), rom());
  writeFileSync(join(lib, 'HeartGold.nds'), hgEngineRom({ count: 508, names: speciesNames().slice(0, 508) }));
  const roms = scanLibrary({}).roms;
  const hg = roms.find((r) => r.name === 'whatever name.nds');
  assert.equal(hg.engine, 'hg-engine');
  assert.equal(hg.hackId, 'heartgold-generations');
  assert.equal(hg.gameId, 'pokemon-heartgold');
  const plain = roms.find((r) => r.name === 'HeartGold.nds');
  assert.equal(plain.engine, null, 'looked into, not hg-engine');
  assert.equal(plain.hackId, null);
  // the index of an older souldew (no `engine`): read again
  const again = scanLibrary({}).roms.find((r) => r.name === 'whatever name.nds');
  assert.equal(again.hackId, 'heartgold-generations', 'from the index');
});

// ---------------------------------------------------------------- the species, by the names in the ROM

test('hg-engine: species by the National Dex – 544–1075 are +50, checked by the names (shortened ones keep their place)', () => {
  const s = hgEngineSpecies(rom(), OPTS);
  assert.equal(s.engine, 'hg-engine');
  assert.equal(s.gen, 4);
  assert.equal(s.max, FORM_START - 1);
  assert.equal(s.formStart, FORM_START);
  assert.equal(s.source.msg, 'a/0/2/7#237');
  assert.equal(s.changed, 0);
  assert.deepEqual(s.unknown, {});
  for (let i = 1; i <= 493; i++) assert.equal(s.map[i], i);
  assert.deepEqual([s.map[494], s.map[495], s.map[520]], [0, 0, 0], 'Egg, Bad Egg and the unused slots are no Pokémon');
  for (let i = 544; i <= 1075; i++) assert.equal(s.map[i], i - 50, `${i}`);
  // Route 29's Bunnelby, Wooloo and Pawmi; Victini and Pecharunt at the ends; the shortened names
  assert.deepEqual([709, 881, 971, 544, 1075, 856, 873, 1043].map((i) => s.map[i]), [659, 831, 921, 494, 1025, 806, 823, 993]);
  // the forms: their species and form (the party struct never holds these numbers – any struct that does is read)
  assert.deepEqual([s.map[1076], s.forms[1076], s.map[1077], s.forms[1077], s.map[1078], s.forms[1078]], [3, 1, 6, 1, 19, 1]);
  const f = hgFormTable(rom(), null, PERSONAL);
  assert.equal(f.start, FORM_START);
  assert.deepEqual(f.byBase(6), [null, 1077]);
});

test('hg-engine: a slot whose name is another Pokémon is that one; a name no Pokémon has is the hack’s own; a translated ROM reads alike', () => {
  const names = speciesNames();
  names[709] = 'Eevee'; // a hack that put another Pokémon there
  names[712] = 'Zorblax'; // one of its own (a fakémon)
  const s = hgEngineSpecies(hgEngineRom({ names }), OPTS);
  assert.equal(s.map[709], 133);
  assert.equal(s.map[712], 662, 'the layout fits nearly everywhere: a name it can’t place keeps its place’s Pokémon');
  // a French ROM (the translation in progress): the same numbers by the French names
  const fr = [...api.names.fr.slice(0, 494), 'Œuf', 'Œuf raté'];
  while (fr.length < 544) fr.push('-----');
  for (let id = 494; id <= 1025; id++) fr.push(api.names.fr[id]);
  while (fr.length < PERSONAL) fr.push('-----');
  const sf = hgEngineSpecies(hgEngineRom({ names: fr }), OPTS);
  assert.ok(sf, 'found by the French names');
  assert.deepEqual([709, 881, 971, 1075].map((i) => sf.map[i]), [659, 831, 921, 1025]);
  // names that don't fit the layout: nothing is guessed – each by its own name, the rest the hack's own
  const odd = speciesNames();
  for (let i = 544; i <= 1075; i++) odd[i] = `Fakemon${i}`;
  odd[600] = 'Pikachu';
  const so = hgEngineSpecies(hgEngineRom({ names: odd }), OPTS);
  assert.equal(so.source.layout, false);
  assert.equal(so.map[600], 25);
  assert.equal(so.map[709], 0);
  assert.equal(so.unknown[709], 'Fakemon709');
  // a bank whose first 493 aren't the National Dex's: no species table at all (fail closed)
  const wrong = speciesNames().map((n, i) => (i && i <= 493 ? `X${i}` : n));
  assert.equal(hgEngineSpecies(hgEngineRom({ names: wrong }), OPTS), null);
});

test('hg-engine: moves, abilities and items in the app’s numbers – by the ROM’s names', () => {
  const t = hgEngineTables(rom(), OPTS);
  assert.equal(t.moves.map[33], 33, 'Tackle stays');
  assert.equal(t.moves.map[471], 468, 'Hone Claws is hg-engine’s 471, the National #468');
  assert.deepEqual([t.moves.map[468], t.moves.map[469], t.moves.map[470]], [0, 0, 0], 'placeholders are no moves');
  assert.equal(t.moves.map[473], 0, 'a Generation 9 move the app doesn’t know: left out, not another one');
  assert.equal(t.abilities.map[65], 65, 'Overgrow');
  assert.equal(t.abilities.map[299], 301, 'Hospitality');
  assert.equal(t.abilities.map[300], 299, 'Mind’s Eye');
  assert.equal(t.items.names[1], 'Master Ball');
  assert.equal(t.items.names[540], 'Charizardite X');
  assert.equal(hgEngineTables(hgEngineRom({ count: 508, names: speciesNames().slice(0, 508) }), OPTS), null, 'not on retail HeartGold');
});

test('hg-engine: the ROM data (server) – species, forms, moves, items, abilities, Fairy types and the header’s engine', () => {
  const r = romData(rom(), SHARED);
  assert.equal(r.vanilla, false);
  assert.equal(r.header.engine, 'hg-engine');
  assert.equal(r.header.code, 'IPKE');
  assert.equal(r.species.engine, 'hg-engine');
  assert.equal(r.species.map[709], 659);
  assert.equal(r.species.abilities.map[299], 301);
  assert.equal(r.items.names[540], 'Charizardite X');
  assert.equal(r.moves.map[471], 468);
  // its types by the National Dex: Fairy (type 9, '???' in HeartGold) for Clefairy, Bunnelby's slot Normal/Ground, the
  // forms' own types
  assert.equal(r.types.fairy, true);
  assert.deepEqual(r.types.species[35], ['fairy']);
  assert.deepEqual(r.types.species[659], ['normal', 'ground']);
  assert.deepEqual(r.types.forms[19], { 1: ['dark', 'normal'] });
  assert.deepEqual(r.types.forms[6], { 1: ['fire', 'dragon'] });
  // retail HeartGold's layout: none of it
  const plain = romData(hgEngineRom({ count: 508, names: speciesNames().slice(0, 508) }), SHARED);
  assert.equal(plain.species, null);
  assert.equal(plain.header.engine, undefined);
  assert.equal(romTypes(rom(), { speciesMap: null })?.species?.[659], undefined, 'without the map: HeartGold’s 493 only');
});

// ---------------------------------------------------------------- live: the team and the battle

const TID = 4242;
const SID = 777;
const OT = ((SID << 16) | TID) >>> 0;
const BASE = 0x0227c218; // SaveData (behind the pointer at 0x02111880, as in HeartGold)
const BMONS = BASE + 0x49e14; // the battle's BattleMon array (addresses.json battleMons)
const FLAG = 0x02246f48;

function pk4({ pid, species, level = 5, hp = 20, maxHp = 20, moves = [33], item = 0, ability = 0, form = 0 }) {
  const d = new Uint8Array(236);
  const dv = new DataView(d.buffer);
  dv.setUint32(0, pid, true);
  dv.setUint16(0x08, species, true);
  dv.setUint16(0x0a, item, true);
  dv.setUint16(0x0c, TID, true);
  dv.setUint16(0x0e, SID, true);
  // the experience (21 bits) with hg-engine's abilityMSB in bit 31, the ability's low byte at +0x15
  dv.setUint32(0x10, (125 | ((ability >> 8) << 31)) >>> 0, true);
  d[0x15] = ability & 0xff;
  moves.forEach((m, i) => dv.setUint16(0x28 + i * 2, m, true));
  d[0x40] = form << 3;
  dv.setUint16(0x46, 126, true);
  d[0x84] = level;
  d[0x8c] = level;
  dv.setUint16(0x8e, hp, true);
  dv.setUint16(0x90, maxHp, true);
  return encryptPK4(d);
}
function bmon({ species, level = 3, hp = 15, maxHp = 15, pid, otId = OT, moves = [33] }) {
  const d = new Uint8Array(0xc0);
  const dv = new DataView(d.buffer);
  dv.setUint16(0, species, true);
  moves.forEach((m, i) => dv.setUint16(0x0c + i * 2, m, true));
  d[0x34] = level;
  dv.setUint32(0x4c, hp, true);
  dv.setUint32(0x50, maxHp, true);
  dv.setUint32(0x68, pid, true);
  dv.setUint32(0x74, otId, true);
  return d;
}
function ram(team) {
  const m = new Uint8Array(0x400000);
  const w = (addr, bytes) => m.set(bytes, addr - 0x02000000);
  w(0x02111880, [BASE & 0xff, (BASE >> 8) & 0xff, (BASE >> 16) & 0xff, BASE >>> 24]);
  w(BASE + 0xa0, [6, 0, 0, 0, team.length, 0, 0, 0, ...team.flatMap((x) => [...pk4(x)])]);
  // the trainer of the save data (general block +0x10, trainer +0x64: TID +0x10, SID +0x12)
  w(BASE + 0x10 + 0x64 + 0x10, [TID & 0xff, TID >> 8, SID & 0xff, SID >> 8]);
  const read = (addr, len) => (addr >= 0x02000000 && addr + len <= 0x02400000 ? m.slice(addr - 0x02000000, addr - 0x02000000 + len) : null);
  return { w, read };
}
const HG = findEntry(TABLE, { platform: 'nds', code: 'IPKE', title: 'POKEMON HG' });
const tablesOf = (r) => T.withSpecies(r.species, r).withRom(r);

test('hg-engine: the live entry – HeartGold’s, marked as the hack once the ROM data says so (cheats and raids off)', () => {
  const e = findEntry(TABLE, { platform: 'nds', code: 'IPKE', title: 'POKEMON HG', engine: 'hg-engine' });
  assert.equal(e.hack, 'heartgold-generations');
  assert.equal(e.engine, 'hg-engine');
  assert.equal(e.gen, 4);
  assert.equal(e.saveDataPtrAddr, HG.saveDataPtrAddr, 'HeartGold’s save data pointer stays');
  assert.deepEqual(engineEntry(HG, { engine: 'hg-engine' }), e);
  assert.equal(engineEntry(HG, { code: 'IPKE' }), HG, 'a retail HeartGold: the entry as it was');
  assert.equal(engineEntry(e, { engine: 'hg-engine' }), e, 'once');
  assert.equal(cheatSupported(e, 'rareCandy'), false);
  assert.equal(raidSupport(e).ok, false);
  // a battle's opponent past Arceus is a real one in a hack (the self-check), not in HeartGold
  const fight = { enemy: { species: 831, level: 3, hp: 10, maxHp: 15 } };
  assert.equal(battleOk(fight, 0).ok, true);
  assert.equal(battleOk(fight, 4).ok, false);
});

test('hg-engine: the team – Bunnelby, Wooloo, Pawmi by the National Dex, moves, abilities past 255 and held items by the game’s names', () => {
  const r = romData(rom(), SHARED);
  const TT = tablesOf(r);
  const team = [
    { pid: 0x11110001, species: 155 }, // Cyndaquil: the same number in both
    { pid: 0x11110002, species: 709, moves: [33, 471, 473], ability: 299, item: 540 }, // Bunnelby: Hone Claws, a Gen 9 move
    { pid: 0x11110003, species: 881, ability: 65 }, // Wooloo
    { pid: 0x11110004, species: 971 }, // Pawmi
    { pid: 0x11110005, species: 19, form: 1 }, // Alolan Rattata: the base species and the form byte
  ];
  const { read } = ram(team);
  const e = engineEntry(HG, r.header);
  const res = readLiveParty(e, read, TT, {});
  assert.deepEqual(res.party.map((m) => m.species), [155, 659, 831, 921, 19]);
  const bun = res.party[1];
  assert.deepEqual(bun.moves, [33, 468], 'Tackle, Hone Claws; the move the app doesn’t know is left out');
  assert.equal(bun.summary.ability, 301, 'Hospitality: hg-engine’s 299 – 9 bits, the top one in the experience field');
  assert.equal(bun.itemOwn, true);
  assert.equal(bun.itemName, 'Charizardite X');
  assert.equal(res.party[2].summary.ability, 65);
  assert.equal(res.party[4].form, 1);
  // read as retail HeartGold: the game's numbers would be taken for the National Dex's (its Victini, 544, is Venipede),
  // and a team with a number past 649 isn't read at all – which is why the play view waits for the ROM data
  const victini = [team[0], { pid: 0x11110006, species: 544 }];
  assert.equal(readLiveParty(HG, ram(victini).read, T, {}).party[1].species, 544);
  assert.equal(readLiveParty(e, ram(victini).read, TT, {}).party[1].species, 494);
  assert.equal(readLiveParty(HG, read, T, {}), null);
  // the ability's 9 bits
  const d = new Uint8Array(236);
  d[0x15] = 0x2b;
  d[0x13] = 0x80;
  assert.equal(hgAbility(d), 0x12b);
});

test('hg-engine: the battle – the opponent in the battle structs by the National Dex (a wild Wooloo on Route 29)', () => {
  const r = romData(rom(), SHARED);
  const TT = tablesOf(r);
  const lead = { pid: 0x22220001, species: 155, level: 6, hp: 22, maxHp: 22 };
  const { w, read } = ram([lead]);
  const e = engineEntry(HG, r.header);
  const state = {};
  const res = readLiveParty(e, read, TT, state);
  assert.equal(res.party[0].species, 155);
  w(FLAG, [0x00, 0x21]); // in battle
  w(BMONS, bmon({ species: 155, level: 6, hp: 22, maxHp: 22, pid: lead.pid }));
  w(BMONS + 0xc0, bmon({ species: 881, level: 3, pid: 0x33330001, moves: [33, 471] }));
  const fight = readLiveBattle(e, read, TT, state, res.party);
  assert.equal(fight.kind, 'wild');
  assert.equal(fight.enemy.species, 831, 'Wooloo, not hg-engine’s 881 (Dreepy’s National number)');
  assert.deepEqual(fight.enemy.moves, [33, 468]);
  assert.equal(fight.active.index, 0);
  // read as retail HeartGold, an opponent past Arceus is none
  const st2 = {};
  const res2 = readLiveParty(HG, read, T, st2);
  const f2 = readLiveBattle(HG, read, T, st2, res2.party);
  assert.notEqual(f2?.enemy?.species, 881);
});

test('hg-engine: the place – the map through the field system’s Location (its save data keeps it elsewhere than HeartGold)', async () => {
  const { readLocation } = await import('../shared/live/location.mjs');
  const maps = json('maps.json');
  const { w, read } = ram([{ pid: 0x44440001, species: 155 }]);
  const FS = 0x02300000;
  const LOC = 0x02310000;
  const fs = parseInt(HG.world.fieldSystem, 16);
  w(fs, [FS & 0xff, (FS >> 8) & 0xff, (FS >> 16) & 0xff, FS >>> 24]);
  w(FS + 0x20, [LOC & 0xff, (LOC >> 8) & 0xff, (LOC >> 16) & 0xff, LOC >>> 24]);
  w(LOC, [33, 0, 0, 0]); // Route 29 (measured in HeartGold Generations: FieldSystem → Location map 33)
  const trainer = BASE + 0x10 + 0x64; // a named trainer in the save data (location.mjs gen4HasTrainer)
  w(trainer, [0x2b, 0x01, 0xff, 0xff]);
  const mapLoc = Array(540).fill(0);
  mapLoc[33] = 177;
  const rom = { gen: 4, family: 'hgss', mapLoc, names: Object.assign([], { 177: 'Route 29' }) };
  const e = engineEntry(HG, { engine: 'hg-engine' });
  const state = {};
  readLiveParty(e, read, T, state);
  const r = readLocation(maps, e, read, { rom, state });
  assert.equal(r?.id, 177);
  assert.equal(r.romName, 'Route 29');
  // HeartGold itself reads its save data's own field (0x1244 – nothing written there here)
  assert.equal(readLocation(maps, HG, read, { rom, state: {} }), null);
});

test('hg-engine: its battery saves aren’t read as HeartGold’s (another numbering) – no save parser, no graveyard edits', () => {
  const game = { id: 'pokemon-heartgold', system: 'nds', code: 'IPKE', title: 'POKEMON HG', hackId: 'heartgold-generations' };
  assert.equal(saveParser(game, { gen4, addresses: TABLE }), false);
  assert.equal(isHgssGame(game), false);
  assert.equal(isHgssGame({ ...game, hackId: null }), true, 'HeartGold keeps its parser');
  assert.equal(typeof saveParser({ ...game, hackId: null }, { gen4, addresses: TABLE }), 'function');
});

// ---------------------------------------------------------------- the real ROM

const ROMS = process.env.SOULDEW_TEST_ROMS;
const real = () => {
  if (!ROMS || !existsSync(ROMS)) return [];
  return readdirSync(ROMS).filter((f) => /\.nds$/i.test(f)).map((f) => join(ROMS, f)).filter((p) => {
    try {
      return !!hgEngineFacts(new Uint8Array(readFileSync(p)));
    } catch {
      return false;
    }
  });
};
test('real hg-engine ROMs: HeartGold Generations is recognised, its species table is hg-engine’s, its Gen 5+ Pokémon are named', { skip: !ROMS && 'set SOULDEW_TEST_ROMS to a folder with ROMs' }, () => {
  const files = real();
  if (!files.length) return;
  for (const f of files) {
    const bytes = new Uint8Array(readFileSync(f));
    const r = romData(bytes, SHARED);
    assert.equal(r.header.engine, 'hg-engine', f);
    const s = r.species;
    for (let i = 1; i <= 493; i++) assert.equal(s.map[i], i, `${f} #${i}`);
    for (let i = 544; i <= 1075; i++) assert.equal(s.map[i], i - 50, `${f} #${i}`);
    assert.deepEqual([709, 881, 971].map((i) => s.map[i]), [659, 831, 921], 'Bunnelby, Wooloo, Pawmi');
    assert.equal(r.types.fairy, true);
    assert.deepEqual(r.types.species[35], ['fairy']);
    assert.ok(r.moves.map.filter(Boolean).length > 500);
    assert.ok(r.items.names.length > 537);
  }
});
