// HeartGold/SoulSilver ROMs built on hg-engine (github.com/BluRosie/hg-engine – Pokémon HeartGold Generations and other
// hacks): they keep HeartGold's game code (IPKE …) and its party struct (PK4, 236 bytes), but number their Pokémon,
// moves, abilities and items their own way. Nothing in the header says so – they are told apart by what the ROM holds,
// never by a checksum or a file name (a hack's every new version and translation has a checksum of its own):
//
// - the personal data (a/0/0/2) has an entry per species and per form: 508 in HeartGold, 1,393 in hg-engine with every
//   Pokémon up to Pecharunt;
// - the species names (text bank 237 of a/0/2/7 in HeartGold Generations – looked for, not assumed) say which number is
//   which Pokémon.
//
// hg-engine's numbers (include/constants/species.h): 1–493 the National Dex's, 494 Egg, 495 Bad Egg, 496–543 unused,
// 544–1075 the National Dex's + 50 (Victini 544 … Pecharunt 1075), then a hack's own Pokémon (NUM_OF_FAKEMONS) and the
// alternate forms (SPECIES_MEGA_START …: Megas, regional forms – 1076–1392 in HeartGold Generations v2.0). The party
// struct keeps the *base* species and the form in its form byte (+0x40 bits 3–7, as HeartGold); a form's own number is
// only used to look up its data (GetSpeciesBasedOnForm: a/0/2/8 file 11, 32 u16 per species; file 12 the way back).
// The ability (9 bits) takes the top bit of the experience field (+0x10 bit 31: `abilityMSB`, src/pokemon.c), the
// battle struct keeps it as a u16 at +0x7A. Moves are u16 everywhere, numbered hg-engine's way (include/constants/
// moves.h: Hone Claws is 471, not 468).
//
// Each number is mapped to the National Dex / the app's numbers by the ROM's own names (any of the languages the app
// knows – a translated ROM keeps working), the species table checked against hg-engine's layout: a name the game had to
// shorten ("Blacefalon", "Iron Neck") keeps its place's Pokémon when nearly every other one fits.
import { listNdsFiles, ndsFile, parseNarc } from '../nds.mjs';
import { gen4Messages } from './romloc.mjs';
import { nameKey, gen3MoveMap } from './romspecies.mjs';
import { baseCodeOf } from '../hackprofiles.mjs';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);

/** HeartGold's personal data has 508 entries (493 species, Egg, Bad Egg and the forms of Deoxys … Rotom). */
const RETAIL_PERSONAL = 508;
/** hg-engine's layout: the Pokémon after Arceus sit 50 numbers further on (SPECIES_VICTINI = 544). */
export const HG_SHIFT = 50;
export const HG_FIRST_LATER = 544;
const LAST_DEX = 1025;

const isHgss = (rom) => {
  if (!rom || rom.length < 0x200) return false;
  const code = baseCodeOf(String.fromCharCode(...rom.subarray(0x0c, 0x10))).slice(0, 3);
  return code === 'IPK' || code === 'IPG';
};

/** The number of files in a NARC without unpacking it (BTAF follows the 16-byte header: its count at +8). */
function narcCount(narc) {
  if (!narc || narc.length < 0x1c) return 0;
  if (String.fromCharCode(narc[0x10], narc[0x11], narc[0x12], narc[0x13]) !== 'BTAF') return parseNarc(narc).length;
  return u16(narc, 0x18);
}

/**
 * Is this a HeartGold/SoulSilver ROM on hg-engine? By its content: HeartGold's or SoulSilver's game code (any language)
 * and far more personal data entries than the retail games' 508. → { engine: 'hg-engine', personal } or null. Cheap –
 * the library asks it of every DS ROM it finds. Never throws.
 */
export function hgEngineFacts(rom, files = null) {
  try {
    if (!isHgss(rom)) return null;
    const fs = files || listNdsFiles(rom);
    const personal = narcCount(ndsFile(rom, 'a/0/0/2', fs));
    // (Renegade-style hacks that only retouched the retail data keep 508; hg-engine has an entry per Pokémon and form)
    if (personal < RETAIL_PERSONAL + 100) return null;
    return { engine: 'hg-engine', personal };
  } catch {
    return null;
  }
}

/** The text banks of a/0/2/7 (decrypted lazily, once each). */
function textBanks(rom, files, chars) {
  const narc = ndsFile(rom, 'a/0/2/7', files);
  if (!narc) return null;
  const raw = parseNarc(narc);
  const cache = new Map();
  return {
    length: raw.length,
    count: (b) => (raw[b]?.length >= 2 ? u16(raw[b], 0) : 0),
    get: (b) => {
      if (!cache.has(b)) cache.set(b, gen4Messages(raw[b], chars));
      return cache.get(b);
    },
  };
}

/** A slot the game leaves empty: '-----', '' or a placeholder such as "MOVE_468". */
const blank = (s) => !nameKey(s) || /^-+$/.test(String(s).trim()) || /^(MOVE|ABILITY|ITEM|SPECIES)_\d+$/i.test(String(s).trim());

/**
 * The form table (a/0/2/8 – hg-engine's ARC_CODE_ADDONS: file 11 CODE_ADDON_FORM_DATA, 32 u16 per species: form k's own
 * number at k − 1, 0x8000 marking a form that reverts after battle; file 12 CODE_ADDON_FORM_SPECIES_MAPPING, a form's
 * number − SPECIES_MEGA_START → its species). → { start, of: Map(form number → { base, form }), byBase(base) → [null,
 * form 1's number, …] } or null.
 */
export function hgFormTable(rom, files = null, personal = 0) {
  try {
    const fs = files || listNdsFiles(rom);
    const narc = ndsFile(rom, 'a/0/2/8', fs);
    if (!narc) return null;
    const add = parseNarc(narc);
    const data = add[11];
    const back = add[12];
    if (!data || !back || data.length % 64 || back.length < 2) return null;
    const n = back.length >> 1;
    const start = (personal || data.length / 64 + n) - n; // (SPECIES_MEGA_START: the forms take the last entries)
    if (start < HG_FIRST_LATER) return null;
    const of = new Map();
    for (let i = 0; i < n; i++) {
      const base = u16(back, i * 2);
      if (!base || base >= start) continue;
      let form = 0;
      for (let k = 1; k <= 32 && !form; k++) {
        const o = (32 * base + k - 1) * 2;
        if (o + 2 <= data.length && (u16(data, o) & 0x7fff) === start + i) form = k;
      }
      of.set(start + i, { base, form });
    }
    const byBase = (base) => {
      const out = [null];
      for (let k = 1; k <= 32; k++) {
        const o = (32 * base + k - 1) * 2;
        const v = o + 2 <= data.length ? u16(data, o) & 0x7fff : 0;
        if (!v) break;
        out[k] = v;
      }
      return out;
    };
    return { start, of, byBase };
  } catch {
    return null;
  }
}

/**
 * The species of an hg-engine ROM by the National Dex. `opts` = { dexNames, dexNamesOther, gen4Chars } (as romSpecies).
 * → { gen: 4, engine: 'hg-engine', count, max, changed, map, unknown, forms, formStart, source } – `map[n]` the National
 * Dex number of the game's species n (0: none – Egg, unused), `forms[n]` the form of a form's own number, `max` the last
 * species before the forms – or null (not such a ROM, or its names don't fit: nothing is guessed). Never throws.
 */
export function hgEngineSpecies(rom, opts = {}) {
  try {
    const files = listNdsFiles(rom);
    const facts = hgEngineFacts(rom, files);
    if (!facts) return null;
    const dex = opts.dexNames || [];
    if (dex.length < 494) return null;
    const lists = [dex, ...(opts.dexNamesOther || [])];
    const byKey = new Map();
    for (const l of lists) (l || []).forEach((n, id) => n && id && !byKey.has(nameKey(n)) && byKey.set(nameKey(n), id));
    const is = (id, s) => lists.some((l) => l?.[id] && nameKey(l[id]) === nameKey(s));
    const T = textBanks(rom, files, opts.gen4Chars);
    if (!T) return null;
    // the bank with one name per personal data entry whose first 493 are the National Dex's (237 in HeartGold
    // Generations; 238 has them with articles – "a Bulbasaur" – and fails)
    let names = null;
    let bank = -1;
    for (let b = 0; b < T.length && !names; b++) {
      if (T.count(b) !== facts.personal) continue;
      const n = T.get(b);
      let same = 0;
      for (let i = 1; i <= 493; i++) if (is(i, n[i])) same++;
      if (same >= 480) {
        names = n;
        bank = b;
      }
    }
    if (!names) return null;
    const forms = hgFormTable(rom, files, facts.personal);
    const start = forms?.start || facts.personal;
    // hg-engine's layout, checked by the names: how many of 544… are the National Dex's + 50
    let fit = 0;
    let named = 0;
    for (let i = HG_FIRST_LATER; i < start && i - HG_SHIFT <= LAST_DEX; i++) {
      if (blank(names[i])) continue;
      named++;
      if (is(i - HG_SHIFT, names[i])) fit++;
    }
    const layout = named > 0 && fit >= named * 0.9;
    const map = [0];
    const unknown = {};
    const formOf = {};
    let changed = 0;
    for (let i = 1; i < facts.personal; i++) {
      const s = names[i];
      let id = 0;
      if (i >= start) {
        // an alternate form: its species' number and the form (the party struct never holds these – kept for any
        // struct that does)
        const f = forms?.of.get(i);
        id = f ? map[f.base] || 0 : 0;
        if (id && f.form) formOf[i] = f.form;
      } else if (i <= 493) id = is(i, s) ? i : byKey.get(nameKey(s)) || (blank(s) ? 0 : i);
      else if (i < HG_FIRST_LATER) id = blank(s) || /^(egg|bad egg|œuf|oeuf|ei|huevo|uovo)/i.test(String(s).trim()) ? 0 : byKey.get(nameKey(s)) || 0;
      else if (blank(s)) id = 0;
      else {
        const want = i - HG_SHIFT <= LAST_DEX ? i - HG_SHIFT : 0;
        // its place's Pokémon (the name may be shortened to the game's 10 letters), another Pokémon if the name says
        // so, else one only the ROM knows
        id = want && is(want, s) ? want : byKey.get(nameKey(s)) || (layout && want ? want : 0);
      }
      map[i] = id;
      // (a name no Pokémon has in a later species' place: one of the hack's own – a fakémon)
      if (!id && i >= HG_FIRST_LATER && i < start && !blank(s)) unknown[i] = s;
      const expected = i <= 493 ? i : i >= HG_FIRST_LATER && i < start && i - HG_SHIFT <= LAST_DEX ? i - HG_SHIFT : null;
      if (expected !== null && id !== expected) changed++;
    }
    return {
      gen: 4, engine: 'hg-engine', count: facts.personal - 1, max: start - 1, formStart: start, changed, map, unknown,
      ...(Object.keys(formOf).length ? { forms: formOf } : {}),
      source: { msg: `a/0/2/7#${bank}`, personal: 'a/0/0/2', forms: forms ? 'a/0/2/8#11,12' : null, layout },
    };
  } catch {
    return null;
  }
}

// The first entries of each list in the app's languages (the bank is found by them, in any of these languages)
const FIRST_MOVE = ['Pound', 'Pfund', 'Écras’Face', 'Destructor', 'Botta'];
const FIRST_ABILITY = ['Stench', 'Duftnote', 'Puanteur', 'Hedor', 'Tanfo'];

/** The longest text bank whose entry 1 is one of `firsts` and that has more than `min` entries. */
function bankBy(T, firsts, min) {
  const keys = new Set(firsts.map(nameKey));
  let best = null;
  for (let b = 0; b < T.length; b++) {
    if (T.count(b) <= min) continue;
    const n = T.get(b);
    if (!keys.has(nameKey(n[1])) || (best && n.length <= best.names.length)) continue;
    best = { bank: b, names: n };
  }
  return best;
}

/**
 * An hg-engine ROM's moves, abilities and items in the app's numbers. `opts` = { gen4Chars, moveNames, abilityNames } –
 * the app's lists by number, English first, then the other languages (server/lib/romloc.mjs). → { moves: { map },
 * abilities: { map, names }, items: { names } } (map[game's number] = the app's number, 0: one the app doesn't know –
 * Generation 8/9 moves past its list –, left out) or null. Never throws.
 */
export function hgEngineTables(rom, opts = {}) {
  try {
    const files = listNdsFiles(rom);
    if (!hgEngineFacts(rom, files)) return null;
    const T = textBanks(rom, files, opts.gen4Chars);
    if (!T) return null;
    const mv = bankBy(T, FIRST_MOVE, 467);
    const ab = bankBy(T, FIRST_ABILITY, 123);
    // item names: Master Ball … Poké Ball as items 1–4 (the same names in the app's languages but German), more than
    // HeartGold's 536
    let items = null;
    for (let b = 0; b < T.length && !items; b++) {
      if (T.count(b) <= 537) continue;
      const n = T.get(b);
      if (/^(MASTERBALL|MEISTERBALL)$/.test(nameKey(n[1])) && nameKey(n[4]) === 'POKEBALL') items = n.map((s) => (blank(s) ? '' : s));
    }
    const moves = mv ? gen3MoveMap(mv.names.map((s) => (blank(s) ? '' : s)), opts.moveNames || []) : null;
    const abilities = ab ? gen3MoveMap(ab.names.map((s) => (blank(s) ? '' : s)), opts.abilityNames || []) : null;
    return {
      moves: moves ? { map: moves.map, source: `a/0/2/7#${mv.bank}` } : null,
      abilities: abilities ? { map: abilities.map, names: ab.names.map((s) => (blank(s) ? '' : s)), source: `a/0/2/7#${ab.bank}` } : null,
      items: items ? { names: items } : null,
    };
  } catch {
    return null;
  }
}

/**
 * The ability of a decrypted hg-engine PK4 (`d`: decryptPK4().data): the byte at +0x15 and `abilityMSB`, the top bit of
 * the experience field (+0x10 bit 31 – hg-engine's PokemonDataBlockA). The game's number, not the app's.
 */
export const hgAbility = (d) => d[0x15] | ((d[0x13] >> 7) << 8);
