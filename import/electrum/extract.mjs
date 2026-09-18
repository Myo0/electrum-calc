#!/usr/bin/env node
// Electrum data extractor: parse hg-engine `data/*.c` designated-initializer
// files into @smogon/calc-shaped JSON, written to calc/src/data/electrum/.
//
// Usage:  node import/electrum/extract.mjs [--src <path-to-hg-engine-checkout>]
// Default src: $ELECTRUM_SRC or ~/hg-engine-electrum-dev
//
// No dependencies. Node >= 18.

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CALC_DATA_OUT = path.resolve(HERE, '../../calc/src/data/electrum');
const UI_DATA_OUT = path.resolve(HERE, '../../src/js/data'); // browser-global .js (sets, party order)

const argv = process.argv.slice(2);
const srcFlag = argv.indexOf('--src');
const SRC = path.resolve(
  srcFlag !== -1 ? argv[srcFlag + 1]
    : process.env.ELECTRUM_SRC || `${process.env.HOME}/hg-engine-electrum-dev`
);

if (!fs.existsSync(path.join(SRC, 'data', 'Species.c'))) {
  console.error(`Can't find data/Species.c under ${SRC}. Pass --src <checkout> or set ELECTRUM_SRC.`);
  process.exit(1);
}
console.log(`Source: ${SRC}`);
fs.mkdirSync(CALC_DATA_OUT, {recursive: true});

// Real/unmodified canonical base stats, keyed by the same display name convention as
// SPECIES_OUT (see extractSpecies()). Dumped once from calc/src/data/species.ts's `VANILLA_SPECIES`
// export (`node -e "require('./calc/dist/data/species.js').VANILLA_SPECIES"`, normalized to
// {hp,atk,def,spa,spd,spe}) -- static, since real Pokemon stats never change; re-dump only if
// @smogon/calc's own upstream data is intentionally updated. Used to auto-detect hack-side base
// stat buffs/nerfs for the dex detail panel's "Changes:" line.
const VANILLA_BASE_STATS = JSON.parse(fs.readFileSync(path.join(HERE, 'vanilla_base_stats.json'), 'utf8'));
// The 49 Legends Z-A mega slots have no real/canonical stats to diff against (homebrew, not in any
// official game) -- their own "vanilla" is the stat line they were first given when filled in
// (commit 8388fb9, 2026-08-29), dumped by hand from `git show 8388fb9:data/Species.c`. Keyed by
// SPECIES_MEGA_* const name, not display name (more direct -- no name-matching needed).
const ZA_MEGA_ORIGINAL_STATS = JSON.parse(fs.readFileSync(path.join(HERE, 'za_mega_original_stats.json'), 'utf8'));

// Diff `bs` ({hp,atk,def,spa,spd,spe}) against a reference stat line, returning only the stats
// that actually differ (e.g. {atk: 10, spe: -5}). No reference (a fakemon / custom species with no
// vanilla entry and no ZA-mega original) -> no changes to report, not "everything changed".
function baseStatChanges(name, bs, constKey) {
  const vanilla = (constKey && ZA_MEGA_ORIGINAL_STATS[constKey]) || VANILLA_BASE_STATS[name];
  if (!vanilla) return {};
  const out = {};
  for (const stat of ['hp', 'atk', 'def', 'spa', 'spd', 'spe']) {
    const d = bs[stat] - vanilla[stat];
    if (d) out[stat] = d;
  }
  return out;
}

/* ----------------------------- C parsing helpers ---------------------------- */

// Yield {key, body} for each top-level `[<PREFIX>...] = { ... }` block.
function* entries(text, prefix) {
  const head = new RegExp(`\\[(${prefix}[A-Z0-9_]+)\\]\\s*=\\s*\\{`, 'g');
  let m;
  while ((m = head.exec(text))) {
    const key = m[1];
    let i = m.index + m[0].length; // just past the opening {
    let depth = 1;
    for (; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '"') { // skip string literal
        i++;
        while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      }
    }
    yield {key, body: text.slice(m.index + m[0].length, i - 1)};
    head.lastIndex = i;
  }
}

// Scalar field:  .name = <value>,   -> trimmed value (quotes stripped)
function scalar(body, name) {
  const m = body.match(new RegExp(`\\.${name}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|[^,{}\\n]+)`));
  if (!m) return undefined;
  let v = m[1].trim();
  if (v.startsWith('"')) return v.slice(1, -1);
  return v;
}

// Brace field:  .name = { ... }  -> inner text
function braceField(body, name) {
  const head = new RegExp(`\\.${name}\\s*=\\s*\\{`);
  const m = body.match(head);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  let depth = 1;
  for (; i < body.length && depth > 0; i++) {
    if (body[i] === '{') depth++;
    else if (body[i] === '}') depth--;
  }
  return body.slice(m.index + m[0].length, i - 1);
}

// Split `A, B, C` -> ['A','B','C'] (top level only, trims, drops empties/comments)
function listItems(inner) {
  if (inner == null) return [];
  return inner
    .replace(/\/\/[^\n]*/g, '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

const read = f => fs.readFileSync(path.join(SRC, f), 'utf8');
const readMaybe = f => { try { return read(f); } catch { return ''; } };

// `#define PREFIX_FOO 123`  ->  { PREFIX_FOO: 123 }  (plain numeric defines only)
function numericDefines(file, prefix) {
  const map = {};
  const re = new RegExp(`^#define\\s+(${prefix}[A-Z0-9_]+)\\s+(\\d+)\\s*(?://.*)?$`, 'gm');
  let m;
  while ((m = re.exec(read(file)))) map[m[1]] = +m[2];
  return map;
}

// Like numericDefines but also resolves simple computed ones:
//   #define ABILITY_X (ABILITY_Y + 1)   |   #define ABILITY_X ABILITY_Y   |   bare int
// Chains can bottom out through a helper constant that doesn't share the target prefix
// (e.g. SPECIES_HISUIAN_REGIONAL_START -> MAX_MISC_FORM_NUM -> SPECIES_ENAMORUS_THERIAN),
// so the resolution graph is built from every #define in the file, not just prefixed ones --
// only the final output is filtered down to `prefix`. Both operands of a +/- expression can
// themselves be symbols needing resolution, not just a literal offset (e.g.
// SPECIES_MAX_MON_NUM = SPECIES_PECHARUNT + NUM_OF_FAKEMONS). Iterated to a fixed point.
function resolvedDefines(file, prefix) {
  const raw = {};
  const re = /^#define\s+([A-Z][A-Z0-9_]*)\s+(.+?)\s*(?:\/\/.*)?$/gm;
  let m;
  while ((m = re.exec(read(file)))) raw[m[1]] = m[2].trim().replace(/^\(|\)$/g, '').trim();
  const map = {};
  const term = t => /^\d+$/.test(t) ? +t : (t in map ? map[t] : undefined);
  for (let pass = 0; pass < 30; pass++) {
    let changed = false;
    for (const [k, expr] of Object.entries(raw)) {
      if (k in map) continue;
      const e = expr.match(/^([A-Z0-9][A-Z0-9_]*)\s*(?:([+\-])\s*([A-Z0-9][A-Z0-9_]*))?$/);
      if (!e) continue;
      const lhs = term(e[1]);
      if (lhs === undefined) continue;
      if (!e[2]) { map[k] = lhs; changed = true; continue; }
      const rhs = term(e[3]);
      if (rhs === undefined) continue;
      map[k] = e[2] === '+' ? lhs + rhs : lhs - rhs;
      changed = true;
    }
    if (!changed) break;
  }
  const out = {};
  const keyRe = new RegExp(`^${prefix}`);
  for (const [k, v] of Object.entries(map)) if (keyRe.test(k)) out[k] = v;
  return out;
}

// data/text/<bank>.txt  ->  array where line i (0-based) is the string for id i.
const textBank = n => readMaybe(`data/text/${n}.txt`).split('\n');

// { CONST: <display name> } from a numeric-define header + a parallel text bank.
function constToBankName(headerFile, prefix, bank) {
  const ids = numericDefines(headerFile, prefix);
  const lines = textBank(bank);
  const out = {};
  for (const [k, id] of Object.entries(ids)) {
    const nm = (lines[id] || '').trim();
    if (nm) out[k] = nm;
  }
  return out;
}

/* ------------------------------- enum maps -------------------------------- */

const TYPE = {
  TYPE_NORMAL: 'Normal', TYPE_FIGHTING: 'Fighting', TYPE_FLYING: 'Flying',
  TYPE_POISON: 'Poison', TYPE_GROUND: 'Ground', TYPE_ROCK: 'Rock',
  TYPE_BUG: 'Bug', TYPE_GHOST: 'Ghost', TYPE_STEEL: 'Steel',
  TYPE_FIRE: 'Fire', TYPE_WATER: 'Water', TYPE_GRASS: 'Grass',
  TYPE_ELECTRIC: 'Electric', TYPE_PSYCHIC: 'Psychic', TYPE_ICE: 'Ice',
  TYPE_DRAGON: 'Dragon', TYPE_DARK: 'Dark', TYPE_FAIRY: 'Fairy',
};
const NON_TYPE = new Set(['TYPE_MYSTERY', 'TYPE_TYPELESS', 'TYPE_NONE', 'TYPE_STELLAR']);

// ABILITY_FOO_BAR -> "Foo Bar", with known special-cases from the calc's naming.
const ABILITY_SPECIAL = {
  ABILITY_NONE: '',
  ABILITY_SOUL_HEART: 'Soul-Heart',
  ABILITY_AS_ONE_GLASTRIER: 'As One (Glastrier)',
  ABILITY_AS_ONE_SPECTRIER: 'As One (Spectrier)',
  ABILITY_LIGHTNING_ROD: 'Lightning Rod',
  ABILITY_RECEIVER: 'Receiver',
};
function abilityName(sym) {
  if (sym in ABILITY_SPECIAL) return ABILITY_SPECIAL[sym];
  return sym.replace(/^ABILITY_/, '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

const SPLIT = {SPLIT_PHYSICAL: 'Physical', SPLIT_SPECIAL: 'Special', SPLIT_STATUS: 'Status'};

// move .effect -> partial MoveData bits relevant to damage
const EFFECT_EXTRA = {
  MOVE_EFFECT_RECOIL_QUARTER: {recoil: [1, 4]},
  MOVE_EFFECT_RECOIL_THIRD: {recoil: [1, 3]},
  MOVE_EFFECT_RECOIL_HALF: {recoil: [1, 2]},
  MOVE_EFFECT_RECOIL_HALF_MAX_HP: {mindBlownRecoil: true},
  MOVE_EFFECT_RECOIL_BURN_HIT: {recoil: [1, 3]},
  MOVE_EFFECT_RECOIL_PARALYZE_HIT: {recoil: [1, 3]},
  MOVE_EFFECT_CRASH_ON_MISS: {hasCrashDamage: true},
  MOVE_EFFECT_CONFUSE_HIT_CRASH_ON_MISS: {hasCrashDamage: true},
  MOVE_EFFECT_RECOVER_HALF_DAMAGE_DEALT: {drain: [1, 2]},
  MOVE_EFFECT_RECOVER_HALF_DAMAGE_DEALT_SLEEP: {drain: [1, 2]},
  MOVE_EFFECT_ABSORB_HALF: {drain: [1, 2]},
  MOVE_EFFECT_MULTI_HIT: {multihit: [2, 5]},
  MOVE_EFFECT_TWO_TO_FIVE_HITS: {multihit: [2, 5]},
  MOVE_EFFECT_HIT_TWICE: {multihit: 2},
  MOVE_EFFECT_HIT_TWICE_AND_FLINCH: {multihit: 2},
  MOVE_EFFECT_POISON_MULTI_HIT: {multihit: 2},
  MOVE_EFFECT_HIT_THREE_TIMES: {multihit: 3},
  MOVE_EFFECT_HIT_THREE_TIMES_ALWAYS_CRITICAL: {multihit: 3, willCrit: true},
  MOVE_EFFECT_HIT_THREE_TIMES_INCREMENT_BASE_POWER_10: {multihit: 3},
  MOVE_EFFECT_HIT_THREE_TIMES_INCREMENT_BASE_POWER_20: {multihit: 3},
  MOVE_EFFECT_UP_TO_10_HITS: {multihit: [2, 5]},
  MOVE_EFFECT_ALWAYS_CRITICAL: {willCrit: true},
  MOVE_EFFECT_ALWAYS_HIT_HIGH_CRIT: {willCrit: true},
  MOVE_EFFECT_REMOVE_PROTECT: {breaksProtect: true},
  MOVE_EFFECT_SHADOW_FORCE: {breaksProtect: true},
};

// Gap 1: stat-override moves. Canon-standard, unchanged in Electrum. Keyed by calc name.
const MOVE_OVERRIDES = {
  'Psyshock': {overrideDefensiveStat: 'def'},
  'Psystrike': {overrideDefensiveStat: 'def'},
  'Secret Sword': {overrideDefensiveStat: 'def'},
  'Body Press': {overrideOffensiveStat: 'def'},
  'Foul Play': {overrideOffensivePokemon: 'target'},
  'Sacred Sword': {ignoreDefensive: true},
  'Chip Away': {ignoreDefensive: true},
  'Darkest Lariat': {ignoreDefensive: true},
};

// Custom Electrum abilities (canon range ends at Poison Puppeteer / 310). Cute Charm /
// Liquid Voice / Libero are *reworked*, not renamed, so they keep canon names.
const CUSTOM_ABILITIES = [
  'Piercing Drill', 'Dragonize', 'Eelevate', 'Mega Sol', 'Fire Mane', 'Spicy Spray', 'Permafrost',
];

// GameFreak genderRatio byte -> calc gender ('M' | 'F' | 'N' | undefined)
function gender(ratio) {
  const n = Number(ratio);
  if (n === 255) return 'N';
  if (n === 254) return 'F';
  if (n === 0) return 'M';
  return undefined;
}

/* ------------------------------- species -------------------------------- */

// Parse one Species.c entry body into a calc SpeciesData (no name/forme fields).
function parseSpeciesBody(key, body, warnings) {
  const sd = braceField(body, 'speciesData');
  if (!sd) return null;

  const bsRaw = braceField(sd, 'baseStats') ?? '';
  const bs = {
    hp: +scalar(bsRaw, 'hp'), at: +scalar(bsRaw, 'attack'), df: +scalar(bsRaw, 'defense'),
    sa: +scalar(bsRaw, 'spAttack'), sd: +scalar(bsRaw, 'spDefense'), sp: +scalar(bsRaw, 'speed'),
  };
  if (!Number.isFinite(bs.hp) || bs.hp === 0) return null; // placeholder / blank slot

  const types = [];
  for (const t of listItems(braceField(sd, 'types'))) {
    if (NON_TYPE.has(t)) continue;
    if (TYPE[t]) { if (!types.includes(TYPE[t])) types.push(TYPE[t]); }
    else warnings.push(`${key}: unknown type ${t}`);
  }
  if (!types.length) types.push('Normal');

  const abils = listItems(braceField(sd, 'abilities')).map(abilityName).filter(Boolean);
  const wHg = +scalar(braceField(body, 'metricsData') ?? '', 'weightHectograms');

  const entry = {types: types.slice(0, 2), bs, weightkg: Number.isFinite(wHg) && wHg > 0 ? +(wHg / 10).toFixed(2) : 0.1};
  // Form entries carry a placeholder genderRatio; extractSpecies() strips gender on forms.
  const g = gender(scalar(sd, 'genderRatio'));
  if (g) entry.gender = g;
  if (abils.length) entry.abilities = {0: abils[0]};
  return entry;
}

// PokeFormDataTbl.c:  [SPECIES_BASE] = { NEEDS_REVERSION | SPECIES_FORM, SPECIES_FORM2, ... }
// Invert to  formConst -> baseConst  for every form (mega / primal / regional / battle).
// Side effect: also fills FORM_BY_BASE_AND_INDEX[base] = [formConst, ...] in list order
// (form_no N == index N-1), used to resolve MON_WITH_FORM(base, N) in Trainers.c.
let FORM_BY_BASE_AND_INDEX = {};
function parseFormTable() {
  const map = {};
  FORM_BY_BASE_AND_INDEX = {};
  let t;
  try { t = read('data/PokeFormDataTbl.c'); } catch { return map; }
  for (const {key, body} of entries(t, 'SPECIES_')) {
    for (const item of listItems(body)) {
      // strip flag prefixes like `NEEDS_REVERSION | ` -> last SPECIES_ token
      const toks = item.split('|').map(s => s.trim()).filter(s => s.startsWith('SPECIES_'));
      if (toks.length) {
        map[toks[toks.length - 1]] = key;
        (FORM_BY_BASE_AND_INDEX[key] ??= []).push(toks[toks.length - 1]);
      }
    }
  }
  return map;
}

// form const -> calc species-key suffix (or null to skip: gmax, overworld).
function formSuffix(formConst, baseConst) {
  const f = formConst.replace(/^SPECIES_/, '');
  const b = baseConst.replace(/^SPECIES_/, '');
  if (f.startsWith('GIGANTAMAX_') || f.includes('OVERWORLD')) return null;
  if (f.startsWith('MEGA_')) {
    let rest = f.slice('MEGA_'.length);
    if (rest.startsWith(b + '_')) rest = rest.slice(b.length + 1);
    else if (rest === b) rest = '';
    return rest ? `-Mega-${titleize(rest)}` : '-Mega';
  }
  if (f.startsWith('PRIMAL_')) return '-Primal';
  const REGION = {ALOLAN: 'Alola', GALARIAN: 'Galar', HISUIAN: 'Hisui', PALDEAN: 'Paldea'};
  for (const [k, v] of Object.entries(REGION)) {
    if (f === `${b}_${k}`) return `-${v}`;
    if (f.startsWith(`${b}_${k}_`)) return `-${v}-${titleize(f.slice(b.length + k.length + 2))}`;
  }
  // battle forme: SPECIES_ROTOM_WASH -> -Wash, SPECIES_DEOXYS_ATTACK -> -Attack
  if (f.startsWith(b + '_')) {
    const s = titleize(f.slice(b.length + 1));
    return `-${{Trashy: 'Trash', Sandy: 'Sandy'}[s] ?? s}`;
  }
  return null;
}
function titleize(s) {
  return s.toLowerCase().replace(/_/g, '-').replace(/\b\w/g, c => c.toUpperCase());
}

// SPECIES_* const -> display name (base species only), populated by extractSpecies().
let SPECIES_CONST_TO_NAME = {};
// SPECIES_* const -> calc key incl. forms (SPECIES_MEGA_LUCARIO_Z -> "Lucario-Mega-Z"),
// populated by extractSpecies(), reused by extractTrainers().
let SPECIES_CONST_TO_CALCKEY = {};

// Electrum's Species.c `.name` field is capped at 10 chars, so ~26 gen-8/9 names come out
// truncated/mangled ("Fletchinder" -> "Flechinder", "Basculegion" -> "Basclegion", "Iron
// Valiant" -> "Iron Valor"). Correct them at the point Species.c is read (extractSpecies
// pass 1) so every downstream key is right: calc species.ts, mega-stone map, trainer sets,
// save maps, dex ids / URLs, and sprite filenames. Forms inherit the fixed base name.
// The extractor still flags any NEW mismatch it sees so this list can be extended.
const SPECIES_NAME_OVERRIDES = {
  SPECIES_FLETCHINDER: 'Fletchinder', SPECIES_CORVISQUIRE: 'Corvisquire', SPECIES_CORVIKNIGHT: 'Corviknight',
  SPECIES_BARRASKEWDA: 'Barraskewda', SPECIES_CENTISKORCH: 'Centiskorch', SPECIES_MEOWSCARADA: 'Meowscarada',
  SPECIES_DUDUNSPARCE: 'Dudunsparce', SPECIES_BRUTE_BONNET: 'Brute Bonnet', SPECIES_FLUTTER_MANE: 'Flutter Mane',
  SPECIES_SLITHER_WING: 'Slither Wing', SPECIES_SANDY_SHOCKS: 'Sandy Shocks', SPECIES_ROARING_MOON: 'Roaring Moon',
  SPECIES_IRON_JUGULIS: 'Iron Jugulis', SPECIES_IRON_VALIANT: 'Iron Valiant', SPECIES_POLTCHAGEIST: 'Poltchageist',
  SPECIES_BASCULEGION: 'Basculegion', SPECIES_CRABOMINABLE: 'Crabominable', SPECIES_BLACEPHALON: 'Blacephalon',
  SPECIES_POLTEAGEIST: 'Polteageist', SPECIES_STONJOURNER: 'Stonjourner', SPECIES_SQUAWKABILLY: 'Squawkabilly',
  SPECIES_KILOWATTREL: 'Kilowattrel', SPECIES_BRAMBLEGHAST: 'Brambleghast', SPECIES_WALKING_WAKE: 'Walking Wake',
  SPECIES_FEZANDIPITI: 'Fezandipiti', SPECIES_GOUGING_FIRE: 'Gouging Fire', SPECIES_IRON_BOULDER: 'Iron Boulder',
};

// data/Evolutions.c -> Set of SPECIES_* consts that still have a real evolution.
// The calc keys Eviolite off species.nfe, so without this every mon reads as fully evolved.
function nfeSpeciesSet() {
  const set = new Set();
  const text = readMaybe('data/Evolutions.c');
  if (!text) return set;
  const evo = /\{\s*(EVO_[A-Z0-9_]+)\s*,\s*[^,{}]*,\s*((?:MON_WITH_FORM\([^)]*\)|SPECIES_[A-Z0-9_]+))\s*\}/g;
  for (const {key, body} of entries(text, 'SPECIES_')) {
    let m;
    while ((m = evo.exec(body))) {
      if (m[1] !== 'EVO_NONE' && m[2] !== 'SPECIES_NONE') { set.add(key); break; }
    }
    evo.lastIndex = 0;
  }
  return set;
}

function extractSpecies() {
  const text = read('data/Species.c');
  const warnings = [];

  const formMap = parseFormTable(); // formConst -> baseConst
  const nfeSet = nfeSpeciesSet();   // SPECIES_* consts that can still evolve (for Eviolite)

  // Pass 1: collect every entry; build const->name (base species only).
  const all = [];
  const constToName = SPECIES_CONST_TO_NAME;
  for (const {key, body} of entries(text, 'SPECIES_')) {
    const name = SPECIES_NAME_OVERRIDES[key] || scalar(braceField(body, 'textData') ?? '', 'name');
    const isForm = key in formMap;
    // Form entries carry `.name = "-----"` in Species.c; name is derived from formMap.
    if ((!name || name === '-----') && !isForm) continue;
    const data = parseSpeciesBody(key, body, warnings);
    if (!data) continue;
    all.push({key, name, data, isForm});
    if (name && name !== '-----' && !isForm && !(key in constToName)) constToName[key] = name;
  }

  const out = {};
  const seenName = new Set();
  let base = 0, forms = 0, skipped = 0;

  // Pass 2: base species = first entry per display name that isn't a form.
  for (const {key, name, data, isForm} of all) {
    if (isForm) continue;
    if (seenName.has(name)) { skipped++; continue; } // dup display name, no form-table entry
    seenName.add(name);
    if (nfeSet.has(key)) data.nfe = true;
    out[name] = data;
    SPECIES_CONST_TO_CALCKEY[key] = name;
    base++;
  }

  // Pass 3: forms (mega / primal / regional / battle) via PokeFormDataTbl.
  for (const {key, data, isForm} of all) {
    if (!isForm) continue;
    const baseName = constToName[formMap[key]];
    if (!baseName) { warnings.push(`form ${key}: base ${formMap[key]} has no name`); continue; }
    const suf = formSuffix(key, formMap[key]);
    if (suf === null) { skipped++; continue; } // gmax / overworld
    const formeName = `${baseName}${suf}`;
    delete data.gender; // forms inherit gender from the base species
    data.baseSpecies = baseName;
    if (nfeSet.has(key)) data.nfe = true;
    out[formeName] = data;
    SPECIES_CONST_TO_CALCKEY[key] = formeName;
    if (out[baseName]) (out[baseName].otherFormes ??= []).push(formeName);
    forms++;
  }

  writeTs('species.ts', 'ELECTRUM_SPECIES', out, '{[name: string]: SpeciesData}', "import type {SpeciesData} from '../species';");
  console.log(`species: ${base} base + ${forms} forms = ${Object.keys(out).length} keys  (${skipped} skipped: gmax/overworld/dup)`);
  if (warnings.length) console.log(`  ${warnings.length} warnings (first 10):\n   ` + warnings.slice(0, 10).join('\n   '));
}

/* -------------------------------- moves --------------------------------- */

function extractMoves() {
  const text = read('data/Moves.c');
  const out = {};
  const warnings = [];
  let count = 0;

  for (const {key, body} of entries(text, 'MOVE_')) {
    if (key === 'MOVE_NONE') { out['(No Move)'] = {bp: 0, category: 'Status', type: 'Normal'}; continue; }

    const name = scalar(braceField(body, 'names') ?? '', 'name');
    const d = braceField(body, 'data') ?? '';
    const b = braceField(body, 'battle') ?? '';
    if (!name || !d) { warnings.push(`skip ${key}: no name/data`); continue; }

    const typeSym = (scalar(d, 'type') || '').trim();
    const type = TYPE[typeSym] ?? (NON_TYPE.has(typeSym) ? '???' : null);
    if (!type) { warnings.push(`${key}: unknown type ${typeSym}`); continue; }

    const category = SPLIT[(scalar(d, 'split') || '').trim()] ?? 'Status';
    const bp = +scalar(d, 'power') || 0;

    const entry = {bp, type};
    if (category !== 'Physical') entry.category = category; // calc default is Physical

    const prio = +scalar(b, 'priority');
    if (Number.isFinite(prio) && prio !== 0) entry.priority = prio;

    // target: only meaningful for damaging moves; substring-match so compound
    // `RANGE_ALL_ADJACENT | RANGE_USER` style values resolve.
    if (category !== 'Status') {
      const tgtSym = scalar(b, 'target') || '';
      let tgt;
      if (tgtSym.includes('RANGE_ADJACENT_OPPONENTS')) tgt = 'allAdjacentFoes';
      else if (tgtSym.includes('RANGE_ALL_ADJACENT')) tgt = 'allAdjacent';
      else if (tgtSym.includes('RANGE_RANDOM_OPPONENT')) tgt = 'randomNormal';
      else if (tgtSym.includes('RANGE_ALLY')) tgt = 'adjacentAlly';
      if (tgt) entry.target = tgt;
    }

    const flags = scalar(b, 'flags') || '';
    if (flags.includes('FLAG_CONTACT')) entry.makesContact = true;

    const eff = (scalar(d, 'effect') || '').trim();
    if (EFFECT_EXTRA[eff]) Object.assign(entry, EFFECT_EXTRA[eff]);
    if (MOVE_OVERRIDES[name]) Object.assign(entry, MOVE_OVERRIDES[name]);

    out[name] = entry;
    count++;
  }

  writeTs('moves.ts', 'ELECTRUM_MOVES', out, '{[name: string]: DeepPartial<MoveData>}',
    "import type {MoveData} from '../moves';\nimport type {DeepPartial} from '../../util';");
  console.log(`moves: ${count} entries`);
  if (warnings.length) console.log(`  ${warnings.length} warnings (first 10):\n   ` + warnings.slice(0, 10).join('\n   '));
}

/* ------------------------------ abilities ------------------------------- */

function extractAbilities() {
  // Electrum's canon abilities are a subset of the calc's SV list (the merge brought
  // in Ruin/Paradox/etc.), so we only emit the custom additions; Phase 3 concatenates.
  writeTs('abilities.ts', 'ELECTRUM_ABILITIES', {custom: CUSTOM_ABILITIES}, '{custom: string[]}', '');
  console.log(`abilities: ${CUSTOM_ABILITIES.length} custom (${CUSTOM_ABILITIES.join(', ')})`);
  console.log(`  reworked (canon names, effects in mechanics): Cute Charm, Liquid Voice, Libero`);
}

/* --------------------------------- items -------------------------------- */

// ITEM_* const -> display name.  data/text/222.txt line i == name for item id i.
// A handful of placeholder/blank slots are dropped.
let ITEM_CONST_TO_NAME = null;
function itemConstToName() {
  if (ITEM_CONST_TO_NAME) return ITEM_CONST_TO_NAME;
  const raw = constToBankName('include/constants/item.h', 'ITEM_', 222);
  ITEM_CONST_TO_NAME = {};
  for (const [k, nm] of Object.entries(raw)) {
    if (nm && nm !== 'None' && nm !== '?????' && nm !== '-----' && !/^\?+$/.test(nm)) ITEM_CONST_TO_NAME[k] = nm;
  }
  return ITEM_CONST_TO_NAME;
}

// src/battle/mega.c  sMegaTable[]  ->  { "<Stone Name>": "<Base Species>" }
function parseMegaStoneMap(idToName) {
  const t = read('src/battle/mega.c');
  const s = t.indexOf('sMegaTable[]');
  const tbl = t.slice(s, t.indexOf('\n};', s));
  const out = {};
  const re = /\.monindex\s*=\s*(SPECIES_[A-Z0-9_]+)\s*,[\s\S]*?\.itemindex\s*=\s*(ITEM_[A-Z0-9_]+)\s*,/g;
  let m;
  while ((m = re.exec(tbl))) {
    const sp = SPECIES_CONST_TO_NAME[m[1]];
    const stone = idToName[m[2]];
    if (sp && stone) out[stone] = sp;
  }
  return out;
}

// src/battle/mega.c sMegaTable[] -> { "<Stone Name>": { base: "SPECIES_X", mega: "X-Mega[-Y]" } }
// via .monindex + .form (1-based index into the base's form list).
function parseMegaStoneToForm(idToName) {
  const t = read('src/battle/mega.c');
  const s = t.indexOf('sMegaTable[]');
  const tbl = t.slice(s, t.indexOf('\n};', s));
  const out = {};
  const re = /\.monindex\s*=\s*(SPECIES_[A-Z0-9_]+)\s*,[\s\S]*?\.itemindex\s*=\s*(ITEM_[A-Z0-9_]+)\s*,[\s\S]*?\.form\s*=\s*(\d+)/g;
  let m;
  while ((m = re.exec(tbl))) {
    const [, base, itemConst, form] = m;
    const stone = idToName[itemConst];
    const formConst = (FORM_BY_BASE_AND_INDEX[base] || [])[+form - 1];
    const mega = formConst && SPECIES_CONST_TO_CALCKEY[formConst];
    if (stone && mega) out[stone] = {base, mega};
  }
  return out;
}

// itemdata.c  ->  Set of ITEM_* consts with an in-battle effect: a real hold effect,
// or meaningful Fling power (>= 50, i.e. notable Fling fodder like Iron Ball / Big Nugget).
// "no hold effect" sentinels: 0, HOLD_EFFECT_NONE, SOUBI_NONE.
const NO_HOLD_EFFECT = new Set(['0', 'HOLD_EFFECT_NONE', 'SOUBI_NONE']);
function battleItemConsts() {
  const set = new Set();
  for (const {key, body} of entries(read('data/itemdata/itemdata.c'), 'ITEM_')) {
    const he = (scalar(body, 'holdEffect') || '').trim();
    const fp = +scalar(body, 'flingPower') || 0;
    if ((he && !NO_HOLD_EFFECT.has(he)) || fp >= 50) set.add(key);
  }
  return set;
}

function extractItems() {
  const idToName = itemConstToName();

  const megaStones = parseMegaStoneMap(idToName);      // { stone: baseSpecies }
  const battle = battleItemConsts();

  // Electrum battle-relevant item names = in-battle-effect items + every mega stone.
  const names = new Set(Object.keys(megaStones));
  for (const k of battle) if (idToName[k]) names.add(idToName[k]);

  writeTs('items.ts', 'ELECTRUM_ITEMS',
    {items: [...names].sort(), megaStones},
    '{items: string[]; megaStones: {[stone: string]: string}}', '');
  console.log(`items: ${names.size} battle names (${Object.keys(megaStones).length} mega stones, ${battle.size} in-battle-effect items)`);
}

/* -------------------------------- trainers ------------------------------- */

// MOVE_* const -> display name, from data/Moves.c `.names = { .name = "..." }`.
let MOVE_CONST_TO_NAME = null;
function moveConstToName() {
  if (MOVE_CONST_TO_NAME) return MOVE_CONST_TO_NAME;
  MOVE_CONST_TO_NAME = {MOVE_NONE: ''};
  for (const {key, body} of entries(read('data/Moves.c'), 'MOVE_')) {
    const nm = scalar(braceField(body, 'names') ?? '', 'name');
    if (nm) MOVE_CONST_TO_NAME[key] = nm;
  }
  return MOVE_CONST_TO_NAME;
}

// yield each depth-1 `{ ... }` group inside a brace body (e.g. the mon blocks of `.party`).
function* braceGroups(inner) {
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === '{') {
      let depth = 1, j = i + 1;
      for (; j < inner.length && depth; j++) {
        if (inner[j] === '{') depth++;
        else if (inner[j] === '}') depth--;
      }
      yield inner.slice(i + 1, j - 1);
      i = j;
    } else i++;
  }
}

const titleWord = s => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());

// MON_WITH_FORM(base, N) fallbacks for numbered battle-forme consts not carried by
// PokeFormDataTbl name text.  Indexed by form_no.
const MWF_ALIAS = {
  SPECIES_ROTOM: {1: 'Rotom-Heat', 2: 'Rotom-Wash', 3: 'Rotom-Frost', 4: 'Rotom-Fan', 5: 'Rotom-Mow'},
};

function speciesCalcKey(sym, warnings) {
  if (SPECIES_CONST_TO_CALCKEY[sym]) return SPECIES_CONST_TO_CALCKEY[sym];
  const guess = titleWord(sym.replace(/^SPECIES_/, '').replace(/_/g, ' '));
  warnings.push(`unmapped species ${sym} -> "${guess}"`);
  return guess;
}

/* --- trainer-split (spreadsheet) parsing ------------------------------------ */

const SPLITS_DIR = path.resolve(HERE, '../../design/trainer-splits');
const REGION_SUFFIX = {Alolan: 'Alola', Galarian: 'Galar', Hisuian: 'Hisui', Paldean: 'Paldea'};
const CSV_DATA_LABELS = new Set(['Pokémon', 'Pokemon', 'Level', 'Held Item', 'Ability', 'Nature', 'Status', 'Moves']);

// Pre-battle status -> calc `.status` dropdown value (CALC_STATUS keys in shared_controls.js).
// `data/Trainers.c` `.status` is the battle STATUS_* bitfield; the spreadsheet writes a word.
function statusName(raw) {
  if (raw == null || raw === '') return '';
  if (typeof raw === 'number' || /^\d+$/.test(raw)) {
    const v = +raw;
    if (v & 0x80) return 'Badly Poisoned';   // STATUS_BAD_POISON (check before plain poison)
    if (v & 0x40) return 'Paralyzed';         // STATUS_PARALYSIS
    if (v & 0x20) return 'Frozen';            // STATUS_FREEZE (Electrum: Frostbite)
    if (v & 0x10) return 'Burned';            // STATUS_BURN
    if (v & 0x08) return 'Poisoned';          // STATUS_POISON
    if (v & 0x07) return 'Asleep';            // STATUS_SLEEP (turn count in low bits)
    return '';
  }
  const s = String(raw).toLowerCase().trim();
  if (!s || s === 'healthy' || s === 'none' || s === '-') return '';
  if (s.startsWith('burn')) return 'Burned';
  if (s.startsWith('tox') || s.includes('badly')) return 'Badly Poisoned';
  if (s.startsWith('poison') || s === 'psn') return 'Poisoned';
  if (s.startsWith('paral')) return 'Paralyzed';
  if (s.startsWith('sleep') || s.startsWith('asleep') || s === 'slp') return 'Asleep';
  if (s.startsWith('frost') || s.startsWith('froz') || s.startsWith('freez') || s === 'frz') return 'Frozen';
  return '';
}

// spreadsheet species string -> calc species key
function csvSpeciesToKey(name) {
  let s = name.trim();
  let m = s.match(/^(Alolan|Galarian|Hisuian|Paldean)\s+(.+)$/);
  if (m) return `${m[2].trim()}-${REGION_SUFFIX[m[1]]}`;
  m = s.match(/^Mega\s+(.+?)(?:\s+([XYZ]))?$/);
  if (m) return `${m[1].trim()}-Mega${m[2] ? `-${m[2]}` : ''}`;
  return s.replace(/\s+/g, ' ');
}

// key for loose label matching: lowercase, drop tags, treat space/hyphen/slash alike.
// The HGSS "Pkmn Trainer" class is 2 currency glyphs in the text bank -> "pkmn";
// accents are folded (Pokefan), other non-ascii (Swimmer\u2642 etc.) are dropped.
const normLabel = s => s.toLowerCase()
  .replace(/[[(].*$/, '')
  .replace(/[\u20a6\u20a7]+/g, 'pkmn')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^\x00-\x7f]+/g, '')
  .replace(/\bpokemon\b/g, 'pkmn')
  .replace(/[-\s/]+/g, ' ').trim();

// multiset-intersection size of two "a|b|c" fingerprint strings
function fpOverlap(a, b) {
  const bag = {};
  for (const x of b.split('|')) bag[x] = (bag[x] || 0) + 1;
  let n = 0;
  for (const x of a.split('|')) if (bag[x] > 0) { bag[x]--; n++; }
  return n;
}

// read splits.txt -> [{slug, file, flags[]}] in progression order
function readSplitsManifest() {
  let txt = '';
  try { txt = fs.readFileSync(path.join(SPLITS_DIR, 'splits.txt'), 'utf8'); } catch { return []; }
  const out = [];
  for (const raw of txt.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(\S+)\s+(.+\.csv)\s*(.*)$/);
    if (m) out.push({slug: m[1], file: m[2], flags: m[3].trim().split(/\s+/).filter(Boolean)});
  }
  return out;
}

// parse one transposed split CSV -> [{slug, area, rawLabel, team:[{csvName,level,ability,nature,item,moves[]}]}]
function parseSplitCsv(slug, file, warnings) {
  const abs = path.join(SPLITS_DIR, file);
  if (!fs.existsSync(abs)) { warnings.push(`split ${slug}: file not found (${file})`); return []; }
  const rows = fs.readFileSync(abs, 'utf8').split('\n').map(l => l.replace(/\r$/, '').split(',').map(c => c.trim()));
  const trainers = [];
  let area = '', cur = null, section = null, moveRows = 0;
  const flush = () => { if (cur && cur.team.length) trainers.push(cur); cur = null; section = null; };

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const a = row[0] || '', b = row[1] || '';
    const rest = row.slice(2).join('').trim();
    const cols = row.slice(1).map(c => c.trim());

    if (a === 'Name') { flush(); cur = {slug, area, rawLabel: b, team: []}; moveRows = 0; continue; }

    // area header: only col B set, and the very next row starts a trainer
    if (a === '' && b && !rest && !CSV_DATA_LABELS.has(b) &&
        !(section === 'moves' && moveRows < 4) && (rows[r + 1] || [])[0] === 'Name') {
      area = b; continue;
    }
    if (!cur) continue;

    if (a === 'Pokémon' || a === 'Pokemon') { section = 'species'; continue; }
    if (a === '' && section === 'species') {
      cur.team = cols.filter(Boolean).map(csvName => ({csvName, moves: []}));
      section = null; continue;
    }
    if (a === 'Level')     { cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].level = parseInt(v, 10) || undefined; }); continue; }
    if (a === 'Held Item') { cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].item = v; }); continue; }
    if (a === 'Ability')   { cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].ability = v; }); continue; }
    if (a === 'Nature')    { cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].nature = v; }); continue; }
    if (a === 'Status')    { cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].status = v; }); continue; }
    if (a === 'Moves')     { section = 'moves'; moveRows = 1; cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].moves.push(v); }); continue; }
    if (a === '' && section === 'moves' && moveRows < 4) {
      moveRows++;
      cols.forEach((v, i) => { if (cur.team[i] && v) cur.team[i].moves.push(v); });
      continue;
    }
    if (a) section = null;
  }
  flush();
  return trainers;
}

function extractTrainers() {
  const warnings = [];
  const className = constToBankName('include/constants/trainerclass.h', 'TRAINERCLASS_', 730);
  const itemName = itemConstToName();
  const moveName = moveConstToName();
  const megaStoneToForm = parseMegaStoneToForm(itemName);   // stone name -> {base, mega}
  const megaConverted = [];   // "<trainer> : <mega>" for the run summary

  const IV_ORDER = ['hp', 'at', 'df', 'sp', 'sa', 'sd']; // hg-engine setIvs: hp,atk,def,speed,spatk,spdef

  const records = [];
  for (const {key, body} of entries(read('data/Trainers.c'), '')) {
    if (!/^\d+$/.test(key)) continue;
    const id = +key;
    const tname = scalar(braceField(body, 'textData') ?? body, 'name') ?? scalar(body, 'name');
    const dataBlk = braceField(body, 'data') ?? '';
    const clsSym = (scalar(dataBlk, 'trainerClass') || '').trim();
    const cls = className[clsSym] || titleWord((clsSym || '').replace(/^TRAINERCLASS_/, '').replace(/_/g, ' '));
    const partyInner = braceField(body, 'party');
    if (!partyInner) continue;

    const team = [];
    for (const mon of braceGroups(partyInner)) {
      const spSym = (scalar(mon, 'species') || '').trim();
      if (!spSym || spSym === 'SPECIES_NONE') continue;
      let species;
      const mwf = mon.match(/\.species\s*=\s*MON_WITH_FORM\(\s*(SPECIES_[A-Z0-9_]+)\s*,\s*(\d+)\s*\)/);
      if (mwf) {
        const [, base, no] = mwf;
        const formConst = (FORM_BY_BASE_AND_INDEX[base] || [])[+no - 1];
        species = (formConst && SPECIES_CONST_TO_CALCKEY[formConst])
          || MWF_ALIAS[base]?.[+no]
          || SPECIES_CONST_TO_CALCKEY[base]
          || speciesCalcKey(base, warnings);
        if (!(formConst && SPECIES_CONST_TO_CALCKEY[formConst]) && !MWF_ALIAS[base]?.[+no]) {
          warnings.push(`MON_WITH_FORM(${base}, ${no}) unresolved -> "${species}"`);
        }
      } else {
        species = speciesCalcKey(spSym, warnings);
      }
      const set = {level: +scalar(mon, 'level') || 1};

      const abil = (scalar(mon, 'ability') || '').trim();
      if (abil && abil !== 'ABILITY_NONE') set.ability = abilityName(abil);

      const item = (scalar(mon, 'item') || '').trim();
      if (item && item !== 'ITEM_NONE' && itemName[item]) set.item = itemName[item];

      // Trainer AI always mega-evolves at the first opportunity, so a mon holding
      // its own mega stone is effectively always in mega form -> load the mega
      // directly (and let the mega's own ability apply).
      const _ms = set.item && megaStoneToForm[set.item];
      if (_ms && _ms.base === (mwf ? mwf[1] : spSym)) {
        species = _ms.mega;
        delete set.ability;
        megaConverted.push(`${cls} ${tname} : ${_ms.mega}`.trim());
      }

      const nat = (scalar(mon, 'nature') || '').trim();
      if (nat && nat.startsWith('NATURE_')) set.nature = titleWord(nat.slice(7).replace(/_/g, ' '));

      const ivs = listItems(braceField(mon, 'setIvs')).map(Number);
      if (ivs.length === 6 && ivs.some(v => v !== 31)) {
        set.ivs = {}; IV_ORDER.forEach((k, i) => (set.ivs[k] = ivs[i]));
      }
      const evs = listItems(braceField(mon, 'setEvs')).map(Number);
      if (evs.length === 6 && evs.some(v => v > 0)) {
        set.evs = {}; IV_ORDER.forEach((k, i) => (set.evs[k] = evs[i]));
      }

      set.moves = listItems(braceField(mon, 'moves'))
        .map(s => moveName[s.trim()] ?? '')
        .filter(Boolean);

      // Pre-battle status (Policeman Keith's burned Linoone, etc.) -- `.status` is the STATUS_* bitfield.
      const st = statusName(scalar(mon, 'status'));
      if (st) set.status = st;

      team.push({species, set});
    }
    if (!team.length) continue;
    const label = `${cls} ${tname}`.trim();
    records.push({
      id, cls, tname, label, team,
      fpS: team.map(t => t.species).slice().sort().join('|'),
    });
  }

  // Index ROM records for matching the spreadsheet against.
  const byNorm = new Map();      // normLabel -> [record]
  const byFpS = new Map();       // species multiset -> [record]
  for (const r of records) {
    (byNorm.get(normLabel(r.label)) ?? byNorm.set(normLabel(r.label), []).get(normLabel(r.label))).push(r);
    (byFpS.get(r.fpS) ?? byFpS.set(r.fpS, []).get(r.fpS)).push(r);
  }

  // Walk the spreadsheet splits in progression order; keep ONLY trainers that
  // appear there.  Matched trainers use the ROM set (authoritative IVs/EVs/etc.);
  // unmatched ones fall back to the sheet's own data.
  const manifest = readSplitsManifest();
  if (!manifest.length) {
    console.log('trainers: no design/trainer-splits/splits.txt - emitting all ROM trainers');
    manifest.push(null);
  }

  const SETDEX = {}, PARTY_ORDER = {};
  const GROUPS = [];            // [{label, trainers: [key, ...]}] for the split-grouped picker
  const DOUBLE_BATTLES = [];    // [{enemy1: key, enemy2: key}] - 2-trainer doubles
  const DOUBLE_FORMAT = [];     // keys whose battle format is doubles (auto-check the box)
  const dispCount = {};
  const usedRom = new Set();   // ROM record ids already claimed by a sheet trainer
  let csvTotal = 0, matched = 0;
  const unmatched = [];

  // Explicit CSV rawLabel -> data/Trainers.c [id] overrides, for trainers matchRom() can't
  // disambiguate on its own (e.g. two "Amy & Mimi" TWINS records with the identical species
  // set -> ambiguous fingerprint -> would fall back to stale sheet data). Add a line here when
  // a `dev refresh` doesn't pick up a ROM edit because the trainer is listed "sheet-only".
  const CSV_TO_ROM_ID = {
    'Twins Amy & Mimi (Double)': 387,
    // Whitney split — teams rewritten 2026-09-09, fingerprints no longer match matchRom().
    // Keys are slug-scoped ("Lyra/Ethan [CHOSE ...]" also appears in the Falkner split).
    'whitney/Rival Silver (Player chose Fennekin)': 269,
    'whitney/Rival Silver (Player chose Mudkip)': 1,
    'whitney/Rival Silver (Player chose Chikorita)': 266,
    'whitney/PKMN Trainer Lyra/Ethan [CHOSE FENNEKIN]': 394,
    'whitney/PKMN Trainer Lyra/Ethan [CHOSE MUDKIP]': 442,
    'whitney/PKMN Trainer Lyra/Ethan [CHOSE CHIKORITA]': 443,
    'whitney/Youngster Samuel': 62,
    'whitney/PKMN Ranger Ian': 64,
    'whitney/Policeman Keith': 6,
    'whitney/Ruin Maniac Todd': 66,
    'whitney/Leader Whitney [BOSS]': 30,
  };

  const emit = (disp, area, speciesList, setFor) => {
    let key = area ? `${area} · ${disp}` : disp;
    if (dispCount[key]) key = `${key} #${++dispCount[key]}`;
    else dispCount[key] = 1;
    PARTY_ORDER[key] = speciesList;
    speciesList.forEach((sp, i) => { (SETDEX[sp] ??= {})[key] = setFor(i); });
    if (GROUPS.length) GROUPS[GROUPS.length - 1].trainers.push(key);
    return key;
  };

  if (manifest[0] === null) {
    // no manifest: emit every ROM trainer (previous behaviour)
    const lc = {};
    for (const r of records) lc[r.label] = (lc[r.label] || 0) + 1;
    const seen = {};
    for (const r of records) {
      const d = lc[r.label] > 1 ? `${r.label} #${(seen[r.label] = (seen[r.label] || 0) + 1)}` : r.label;
      emit(d, '', r.team.map(t => t.species), i => r.team[i].set);
    }
  } else {
    for (const {slug, file} of manifest) {
      const csvTrainers = parseSplitCsv(slug, file, warnings);
      if (!csvTrainers.length) continue;
      // "Electrum Trainer Battles - Falkner Split.csv" -> "Falkner Split"
      const label = file.replace(/^.* - /, '').replace(/\.csv$/i, '').trim() || slug;
      GROUPS.push({label, trainers: []});
      for (const t of csvTrainers) {
        csvTotal++;
        const csvKeys = t.team.map(m => csvSpeciesToKey(m.csvName));
        const csvFpS = csvKeys.slice().sort().join('|');
        // display label: keep "(Double)"; turn "[CHOSE FENNEKIN]" into "(vs Fennekin)";
        // drop other [tags] and (BOSS)/(Optional) noise.
        const dispBase = t.rawLabel
          .replace(/\s*\[chose\s+([a-z]+)\]/ig, (_, s) => ` (vs ${titleWord(s)})`)
          .replace(/\s*[[(](boss|optional)[\])]/ig, '')
          .replace(/\s*\[[^\]]*\]/g, '')
          .replace(/\s{2,}/g, ' ').trim();
        // Match one label string against the ROM records (label candidates + best
        // species-overlap, preferring an unclaimed record). Returns a record or null.
        const matchRom = labelText => {
          const h = labelText.replace(/\s*#\d+\s*$/, '');
          const lks = new Set([normLabel(h)]);
          const sl = h.match(/^(.*?)(\w+)\/(\w+)(.*)$/);
          if (sl) { lks.add(normLabel(`${sl[1]}${sl[2]}${sl[4]}`)); lks.add(normLabel(`${sl[1]}${sl[3]}${sl[4]}`)); }
          const cs = [...lks].flatMap(k => byNorm.get(k) || []);
          let r = cs.find(c => c.fpS === csvFpS && !usedRom.has(c.id)) || cs.find(c => c.fpS === csvFpS);
          if (!r && cs.length) {
            const scored = cs.map(c => ({c, n: fpOverlap(c.fpS, csvFpS)}))
              .sort((a, b) => b.n - a.n || a.c.id - b.c.id).filter(s => s.n >= 1);
            const fresh = scored.find(s => !usedRom.has(s.c.id));
            if (fresh) r = fresh.c;
            else if (scored.length && scored[0].n >= Math.min(csvKeys.length, scored[0].c.team.length) - 1) r = scored[0].c;
          }
          if (!r) { const fh = byFpS.get(csvFpS) || []; if (fh.length === 1) r = fh[0]; }
          return r;
        };
        const emitFromCsv = disp => emit(disp, t.area, csvKeys, i => {
          const m = t.team[i], s = {level: m.level || 1};
          if (m.ability) s.ability = m.ability;
          if (m.item) s.item = m.item;
          if (m.nature) s.nature = m.nature;
          if (m.moves && m.moves.length) s.moves = m.moves.slice(0, 4);
          const st = statusName(m.status);
          if (st) s.status = st;
          return s;
        });
        const isDoublesFmt = /\(doubles?\b/i.test(t.rawLabel);

        // Explicit ROM-id override (see CSV_TO_ROM_ID above): skip all matching heuristics.
        const forcedId = CSV_TO_ROM_ID[`${slug}/${t.rawLabel}`] ?? CSV_TO_ROM_ID[t.rawLabel] ?? CSV_TO_ROM_ID[dispBase];
        if (forcedId != null) {
          const rec = records.find(r => r.id === forcedId);
          if (rec) {
            matched++;
            usedRom.add(rec.id);
            const key = emit(dispBase, t.area, rec.team.map(x => x.species), i => rec.team[i].set);
            if (isDoublesFmt && key) DOUBLE_FORMAT.push(key);
            continue;
          }
          unmatched.push(`${slug}: ${t.rawLabel} (CSV_TO_ROM_ID -> ${forcedId} not found)`);
        }

        // 2-trainer double ("X & Y (Double)"): if BOTH sides resolve to distinct ROM
        // records, emit them separately + pair them; else fall through to one entry.
        const segs = t.rawLabel.split(' & ');
        let handledAsPair = false;
        if (segs.length === 2) {
          const clean = s => s.replace(/\s*\((?:double[^)]*|tag[^)]*|optional)\)/ig, '')
            .replace(/\s*\[[^\]]*\]/g, '').replace(/\s{2,}/g, ' ').trim();
          const r1 = matchRom(segs[0]);
          if (r1) usedRom.add(r1.id);
          const r2 = matchRom(segs[1]);
          if (r1 && r2 && r1.id !== r2.id) {
            const k1 = emit(clean(segs[0]), t.area, r1.team.map(x => x.species), i => r1.team[i].set);
            const k2 = emit(clean(segs[1]), t.area, r2.team.map(x => x.species), i => r2.team[i].set);
            if (r2) usedRom.add(r2.id);
            DOUBLE_BATTLES.push({enemy1: k1, enemy2: k2});
            DOUBLE_FORMAT.push(k1, k2);
            matched++;
            handledAsPair = true;
          } else if (r1) {
            usedRom.delete(r1.id); // let the single-entry path reclaim it
          }
        }

        if (!handledAsPair) {
          const rec = matchRom(t.rawLabel.split(' & ')[0]);
          let key;
          if (rec) { matched++; usedRom.add(rec.id); key = emit(dispBase, t.area, rec.team.map(x => x.species), i => rec.team[i].set); }
          else { unmatched.push(`${slug}: ${t.rawLabel}`); key = emitFromCsv(dispBase); }
          if (isDoublesFmt && key) DOUBLE_FORMAT.push(key);
        }
      }
    }
  }

  // Overworld field conditions by area (user-verified). Trainer keys are
  // "<area> · <disp>" (with an optional " #N" slot suffix), so match the area
  // prefix. Values are calc weather-radio ids: rain/snow/fog, plus "gravity"
  // which toggles the #gravity checkbox instead. Fog is informational in the
  // calc (only Solar Beam / Solar Blade take a -50% BP hit under it).
  const AREA_WEATHER = {
    'Route 33': 'rain',
    'Route 41': 'rain',
    'Lake of Rage': 'rain',
    'Mahogany Gym': 'snow',
    'Ice Path (1F)': 'snow',
    'Ice Path (B1F)': 'snow',
    'Ice Path (B2F)': 'snow',
    'Goldenrod Radio Tower (Observation Deck)': 'gravity',
    'Ecruteak Gym': 'fog',
  };
  const WEATHER_TRAINERS = {rain: [], snow: [], fog: [], gravity: []};
  for (const k of Object.keys(PARTY_ORDER)) {
    const w = AREA_WEATHER[k.split(' · ')[0]];
    if (w) WEATHER_TRAINERS[w].push(k);
  }

  writeJsGlobals('electrum_sets.js', {
    SETDEX_ELECTRUM: SETDEX,
    PARTY_ORDER_ELECTRUM: PARTY_ORDER,
    TRAINER_GROUPS_ELECTRUM: GROUPS,
    DOUBLE_BATTLES_ELECTRUM: DOUBLE_BATTLES,
    DOUBLE_FORMAT_ELECTRUM: [...new Set(DOUBLE_FORMAT)],
    WEATHER_TRAINERS_ELECTRUM: WEATHER_TRAINERS,
  });
  console.log(`trainers: overworld field conditions -> ` +
    Object.entries(WEATHER_TRAINERS).map(([w, a]) => `${w}:${a.length}`).join(' '));
  console.log(`trainers: ${megaConverted.length} mon(s) holding their mega stone loaded as the mega form` +
    (megaConverted.length ? `:\n   ` + [...new Set(megaConverted)].join('\n   ') : ''));
  console.log(`trainers: ${Object.keys(PARTY_ORDER).length} in dropdown` +
    (manifest[0] === null ? '' : ` (${matched}/${csvTotal} spreadsheet trainers matched to ROM, ${unmatched.length} sheet-only)`) +
    ` -> ${Object.keys(SETDEX).length} species in SETDEX_ELECTRUM`);
  if (unmatched.length) console.log(`  sheet-only (no ROM match, using sheet data):\n   ` + unmatched.slice(0, 20).join('\n   ') + (unmatched.length > 20 ? `\n   ...+${unmatched.length - 20} more` : ''));
  if (warnings.length) {
    const uniq = [...new Set(warnings)];
    console.log(`  ${uniq.length} distinct warnings (first 10):\n   ` + uniq.slice(0, 10).join('\n   '));
  }
}

/* --------------------------------- sprites ------------------------------ */

const ICON_OUT = path.resolve(HERE, '../../src/img/dex/icon/species');
const LARGE_OUT = path.resolve(HERE, '../../src/img/dex/large/species');
const toID = s => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// dex id: like toID but keeps the ♀/♂ split (Nidoran) instead of colliding on "nidoran".
const dexId = s => toID(String(s).replace(/♀/g, ' f').replace(/♂/g, ' m'));

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = buf => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// hg-engine icon PNGs are colortype-3 (palette) with the green key colour at index 0 and
// no alpha. Splice in a 1-byte tRNS chunk after PLTE so index 0 renders transparent.
function pngKeyIndex0Transparent(file) {
  const b = fs.readFileSync(file);
  if (b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) return false;
  let o = 8, plteEnd = -1, hasTrns = false;
  while (o + 12 <= b.length) {
    const len = b.readUInt32BE(o);
    const type = b.toString('ascii', o + 4, o + 8);
    if (type === 'tRNS') hasTrns = true;
    if (type === 'PLTE') plteEnd = o + 12 + len;
    if (type === 'IEND') break;
    o += 12 + len;
  }
  if (plteEnd < 0 || hasTrns) return false;
  const data = Buffer.from([0x00]);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write('tRNS', 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  fs.writeFileSync(file, Buffer.concat([b.subarray(0, plteEnd), chunk, b.subarray(plteEnd)]));
  return true;
}

function pngChunk(type, data) {
  const c = Buffer.alloc(12 + data.length);
  c.writeUInt32BE(data.length, 0);
  c.write(type, 4, 'ascii');
  data.copy(c, 8);
  c.writeUInt32BE(crc32(c.subarray(4, 8 + data.length)), 8 + data.length);
  return c;
}

function pngPaeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Undo PNG scanline filtering -> flat raw bitmap (bpr bytes/row, no filter bytes).
function pngUnfilter(data, height, bpr, bpp) {
  const stride = bpr + 1, out = Buffer.alloc(height * bpr);
  for (let y = 0; y < height; y++) {
    const ft = data[y * stride], inOff = y * stride + 1, outOff = y * bpr;
    for (let x = 0; x < bpr; x++) {
      const raw = data[inOff + x];
      const a = x >= bpp ? out[outOff + x - bpp] : 0;
      const b = y > 0 ? out[outOff - bpr + x] : 0;
      const c = x >= bpp && y > 0 ? out[outOff - bpr + x - bpp] : 0;
      let v;
      switch (ft) {
        case 0: v = raw; break;
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: v = raw + pngPaeth(a, b, c); break;
        default: throw new Error('pngUnfilter: bad filter type ' + ft);
      }
      out[outOff + x] = v & 0xff;
    }
  }
  return out;
}

// hg-engine party icons are 32x64 = a 2-frame vertical strip (idle frame 0 on top,
// frame 1 below). The dex only shows a static icon, and only the list view has the
// CSS to crop one frame — everywhere else (evo tree, forme chips, learnset / ability
// / location lists) rendered the raw 32x64 and stacked/overflowed. Rewrite the file
// in place keeping just the top width x width frame so every <img> is a clean square.
function pngCropTopFrame(file) {
  const b = fs.readFileSync(file);
  if (b.length < 8 || b.readUInt32BE(0) !== 0x89504e47) return false;
  const chunks = [];
  for (let o = 8; o + 12 <= b.length;) {
    const len = b.readUInt32BE(o), type = b.toString('ascii', o + 4, o + 8);
    chunks.push({type, data: b.subarray(o + 8, o + 8 + len)});
    o += 12 + len;
    if (type === 'IEND') break;
  }
  const ihdr = chunks.find(c => c.type === 'IHDR');
  if (!ihdr) return false;
  const width = ihdr.data.readUInt32BE(0), height = ihdr.data.readUInt32BE(4);
  const bitDepth = ihdr.data[8], colorType = ihdr.data[9], interlace = ihdr.data[12];
  if (interlace !== 0 || height !== width * 2) return false;   // only untouched 2-frame strips
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 4 ? 2 : 1;
  const bpr = Math.ceil(width * bitDepth * channels / 8);
  const bpp = Math.max(1, Math.ceil(bitDepth * channels / 8));
  const idat = Buffer.concat(chunks.filter(c => c.type === 'IDAT').map(c => c.data));
  const raw = pngUnfilter(zlib.inflateSync(idat), height, bpr, bpp);
  const newHeight = height / 2, stride = bpr + 1;
  const filtered = Buffer.alloc(newHeight * stride);          // filter type 0 (None) on every row
  for (let y = 0; y < newHeight; y++) raw.copy(filtered, y * stride + 1, y * bpr, y * bpr + bpr);
  const newIhdr = Buffer.from(ihdr.data);
  newIhdr.writeUInt32BE(newHeight, 4);
  const newIdat = zlib.deflateSync(filtered, {level: 9});
  const parts = [b.subarray(0, 8)];
  let wroteIdat = false;
  for (const c of chunks) {
    if (c.type === 'IHDR') parts.push(pngChunk('IHDR', newIhdr));
    else if (c.type === 'IDAT') { if (!wroteIdat) { parts.push(pngChunk('IDAT', newIdat)); wroteIdat = true; } }
    else parts.push(pngChunk(c.type, Buffer.from(c.data)));
  }
  fs.writeFileSync(file, Buffer.concat(parts));
  return true;
}

// Copy hg-engine party icons (data/graphics/sprites/<folder>/icon.png) into the calc,
// plus the male front battle sprite (<folder>/male/front.png) as the "large" art the
// Box tab renders. Folder name == SPECIES_<NAME> const lowercased; resolve via
// SPECIES_CONST_TO_CALCKEY (base + forms) -> toID(calc key) -> <id>.png so it matches
// the backfilled SPECIES map.
function extractSprites() {
  const dir = path.join(SRC, 'data', 'graphics', 'sprites');
  if (!fs.existsSync(dir)) { console.log('sprites: data/graphics/sprites not found - skipped'); return; }
  fs.mkdirSync(ICON_OUT, {recursive: true});
  fs.mkdirSync(LARGE_OUT, {recursive: true});
  // Clean slate for the female variants — the folder has picked up 0-byte "-f.png"
  // stubs over time, and we only want the ones this run actually emits.
  for (const f of fs.readdirSync(LARGE_OUT)) {
    if (f.endsWith('-f.png')) fs.rmSync(path.join(LARGE_OUT, f));
  }
  let copied = 0, keyed = 0, cropped = 0, fronts = 0, frontsKeyed = 0, frontsFemale = 0;
  const unmapped = [];
  for (const folder of fs.readdirSync(dir)) {
    const src = path.join(dir, folder, 'icon.png');
    if (!fs.existsSync(src)) continue;
    const key = SPECIES_CONST_TO_CALCKEY['SPECIES_' + folder.toUpperCase()];
    if (!key) { unmapped.push(folder); continue; }
    const dest = path.join(ICON_OUT, `${dexId(key)}.png`);
    fs.copyFileSync(src, dest);
    if (pngCropTopFrame(dest)) cropped++;
    if (pngKeyIndex0Transparent(dest)) keyed++;
    copied++;

    // Female-only species (Kangaskhan, Wormadam, Nidoran-F, Ogerpon, Salazzle, ...) and
    // the -Female form folders ship a 0-byte male/front.png stub with the real art under
    // female/front.png — fall back to that so the panel isn't blank.
    const frontM = path.join(dir, folder, 'male', 'front.png');
    const frontFem = path.join(dir, folder, 'female', 'front.png');
    const sizeOf = p => { try { return fs.statSync(p).size; } catch { return 0; } };
    const front = sizeOf(frontM) > 100 ? frontM : (sizeOf(frontFem) > 100 ? frontFem : frontM);
    if (sizeOf(front) > 100) {
      const fdest = path.join(LARGE_OUT, `${dexId(key)}.png`);
      fs.copyFileSync(front, fdest);
      if (pngKeyIndex0Transparent(fdest)) frontsKeyed++;
      fronts++;

      // Gender-dimorphic species: hg-engine ships female/front.png in every folder,
      // but it's a byte copy of the male one for the ~1100 non-dimorphic mons (and a
      // 0-byte stub for a handful, e.g. Meowstic). Only emit <id>-f.png when it's a
      // real, distinct file AND we didn't already fall back to it above.
      if (front === frontM && fs.existsSync(frontFem)) {
        const fBuf = fs.readFileSync(frontFem);
        if (fBuf.length > 100 && !fBuf.equals(fs.readFileSync(frontM))) {
          fs.writeFileSync(path.join(LARGE_OUT, `${dexId(key)}-f.png`), fBuf);
          frontsFemale++;
        }
      }
    }
  }
  console.log(`sprites: ${copied} party icons -> src/img/dex/icon/species/  (${keyed} keyed transparent, ${cropped} cropped 32x64 -> 32x32)`);
  console.log(`sprites: ${fronts} front sprites -> src/img/dex/large/species/  (${frontsKeyed} keyed transparent, ${frontsFemale} female variants, ${unmapped.length} folders unmapped: numbered formes / non-species)`);
}

const ITEM_ICON_OUT = path.resolve(HERE, '../../src/img/dex/icon/items');

// hg-engine bag icons live at data/graphics/item/<ITEM_ const, lowercased, minus the
// ITEM_ prefix>.png (see tools/source/dumptools/dump_item_gfx.py). Slots with no real
// art there are a byte copy of unknown_7a.png -> skip those. Copy to
// src/img/dex/icon/items/<toID(name)>.png so box-controls' <img
// src="/img/dex/icon/items/${item.id}.png"> resolves. Same colortype-3 green-key PNG
// format as the species icons, so splice a tRNS chunk to make palette index 0 transparent.
function extractItemSprites() {
  const dir = path.join(SRC, 'data', 'graphics', 'item');
  if (!fs.existsSync(dir)) { console.log('item sprites: data/graphics/item not found - skipped'); return; }
  const blankPath = path.join(dir, 'unknown_7a.png');
  const blank = fs.existsSync(blankPath) ? fs.readFileSync(blankPath) : null;
  fs.mkdirSync(ITEM_ICON_OUT, {recursive: true});
  const idToName = itemConstToName();
  const seen = new Set();
  let copied = 0, keyed = 0, placeholder = 0, noPng = 0;
  for (const [k, name] of Object.entries(idToName)) {
    const id = toID(name);
    if (!id || seen.has(id)) continue;
    const src = path.join(dir, k.replace(/^ITEM_/, '').toLowerCase() + '.png');
    if (!fs.existsSync(src)) { noPng++; continue; }
    const buf = fs.readFileSync(src);
    if (blank && buf.equals(blank)) { placeholder++; continue; }
    const dest = path.join(ITEM_ICON_OUT, `${id}.png`);
    fs.writeFileSync(dest, buf);
    if (pngKeyIndex0Transparent(dest)) keyed++;
    seen.add(id);
    copied++;
  }
  console.log(`item sprites: ${copied} icons -> src/img/dex/icon/items/  (${keyed} keyed transparent, ${placeholder} placeholder-only skipped, ${noPng} consts with no png)`);
}

/* ------------------------------ save maps ------------------------------ */

// numeric-id -> calc-name maps so the PK4 save parser can resolve hg-engine's
// internal ids (which differ from Plat Kaizo's).
function extractSaveMaps() {
  const spConst = resolvedDefines('include/constants/species.h', 'SPECIES_'); // {SPECIES_X: id} -- must resolve expression-based regional/Mega form constants (e.g. SPECIES_SNEASEL_HISUIAN), not just literals
  const mvConst = numericDefines('include/constants/moves.h', 'MOVE_');
  const itConst = numericDefines('include/constants/item.h', 'ITEM_');
  const abConst = numericDefines('include/constants/ability.h', 'ABILITY_');
  const moveName = moveConstToName();   // {MOVE_X: "Name"}
  const itemName = itemConstToName();   // {ITEM_X: "Name"}

  const ID_SPECIES = {};        // baseId -> calc key
  const ID_SPECIES_FORMS = {};  // baseId -> [formKey by form index 1..]
  for (const [k, id] of Object.entries(spConst)) {
    if (k in FORM_BY_BASE_AND_INDEX) {
      ID_SPECIES_FORMS[id] = FORM_BY_BASE_AND_INDEX[k].map(fc => SPECIES_CONST_TO_CALCKEY[fc] || null);
    }
    const nm = SPECIES_CONST_TO_CALCKEY[k];
    if (nm && !(id in ID_SPECIES)) ID_SPECIES[id] = nm;
  }
  const ID_MOVE = {0: ''};
  for (const [k, id] of Object.entries(mvConst)) if (moveName[k]) ID_MOVE[id] = moveName[k];
  const ID_ITEM = {0: ''};
  for (const [k, id] of Object.entries(itConst)) if (itemName[k]) ID_ITEM[id] = itemName[k];
  const ID_ABILITY = {};
  for (const [k, id] of Object.entries(abConst)) { const n = abilityName(k); if (n) ID_ABILITY[id] = n; }

  // baseId -> growth-rate enum (0..5), from Species.c `.expRate = GROWTH_*`.
  const GROWTH = {GROWTH_MEDIUM_FAST: 0, GROWTH_ERRATIC: 1, GROWTH_FLUCTUATING: 2,
    GROWTH_MEDIUM_SLOW: 3, GROWTH_FAST: 4, GROWTH_SLOW: 5};
  const ID_GROWTH = {};
  for (const {key, body} of entries(read('data/Species.c'), 'SPECIES_')) {
    const id = spConst[key];
    if (id == null || id in ID_GROWTH) continue;
    const g = (scalar(braceField(body, 'speciesData') ?? '', 'expRate') || '').trim();
    if (g in GROWTH) ID_GROWTH[id] = GROWTH[g];
  }

  // calc species name -> base experience yield, from data/BaseExperienceTable.c
  // ([SPECIES_X] = N). Used by the "Experience" panel under the enemy team.
  const BASEEXP = {};
  {
    const t = readMaybe('data/BaseExperienceTable.c') || '';
    for (const m of t.matchAll(/\[\s*(SPECIES_[A-Z0-9_]+)\s*\]\s*=\s*(\d+)/g)) {
      const nm = SPECIES_CONST_TO_CALCKEY[m[1]];
      if (nm && !(nm in BASEEXP)) BASEEXP[nm] = +m[2];
    }
  }

  writeJsGlobals('electrum_save_maps.js', {
    ELECTRUM_ID_SPECIES: ID_SPECIES,
    ELECTRUM_ID_SPECIES_FORMS: ID_SPECIES_FORMS,
    ELECTRUM_ID_MOVE: ID_MOVE,
    ELECTRUM_ID_ITEM: ID_ITEM,
    ELECTRUM_ID_ABILITY: ID_ABILITY,
    ELECTRUM_ID_GROWTH: ID_GROWTH,
    ELECTRUM_BASEEXP: BASEEXP,
  });
  console.log(`save maps: ${Object.keys(ID_SPECIES).length} species / ${Object.keys(ID_MOVE).length} moves / ${Object.keys(ID_ITEM).length} items / ${Object.keys(ID_ABILITY).length} abilities`);
}

/* --------------------------------- dex --------------------------------- */
// Regenerates the Pokedex browser globals under src/js/data/dex/ from hg-engine data:
//   species.js (SPECIES), moves.js (MOVES), abilities.js (ABILITIES), items.js (ITEMS),
//   locations.js (LOCATIONS), encounter_methods.js (ENCOUNTER_METHODS).
// natures.js / types.js / stats.js / categories.js are game-agnostic gen-6 standard and
// stay as hand-maintained files. Must run AFTER extractSpecies() (needs SPECIES_CONST_TO_*).

const DEX_OUT = path.join(UI_DATA_OUT, 'dex');

function writeDexGlobal(file, name, obj) {
  fs.mkdirSync(DEX_OUT, {recursive: true});
  const keys = Object.keys(obj);
  const body = keys.map((k, i) =>
    `  ${JSON.stringify(k)}: ${JSON.stringify(obj[k])}${i < keys.length - 1 ? ',' : ''}`).join('\n');
  fs.writeFileSync(path.join(DEX_OUT, file),
    `/* GENERATED by import/electrum/extract.mjs - do not edit by hand. */\n` +
    `const ${name} = {\n${body}\n};\n`);
}

const GROWTH_NAME = {
  GROWTH_MEDIUM_FAST: 'Medium Fast', GROWTH_ERRATIC: 'Erratic', GROWTH_FLUCTUATING: 'Fluctuating',
  GROWTH_MEDIUM_SLOW: 'Medium Slow', GROWTH_FAST: 'Fast', GROWTH_SLOW: 'Slow',
};

// genderRatio byte: P(female) = byte/256; 255 = genderless.
function genderRatioStr(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n === 255) return 'Genderless';
  if (n === 0) return '100% Male';
  if (n === 254) return '100% Female';
  const f = +(n / 256 * 100).toFixed(1);
  return `${+(100 - f).toFixed(1)}% Male, ${f}% Female`;
}

function genFromDexNum(n) {
  if (!n) return 0;
  const b = [151, 251, 386, 493, 649, 721, 809, 905, 1025];
  for (let i = 0; i < b.length; i++) if (n <= b[i]) return i + 1;
  return 9;
}

// Encounter slot probabilities — authoritative per the user's Electrum encounter
// spreadsheet (these override the raw src/field/encounter_check.c roll ranges).
const LAND_RATES = [10, 10, 10, 10, 10, 10, 10, 10, 10, 5, 4, 1];
const SURF_RATES = [40, 20, 20, 10, 10];
const ROD_RATES  = [40, 20, 20, 10, 10];
const RS_RATES   = [70, 30];
const HB_RATES   = [20, 20, 20, 20, 10, 10];

// Hand-curated display-name fixes; the auto-derived name from the ENCDATA_/headbutt
// field is used otherwise. User feeds corrections in here over time.
const LOCATION_NAME_OVERRIDES = {
  ENCDATA_D24R0101_RUINS_OF_ALPH_OUTSIDE: 'Ruins of Alph',
};
const HB_LOCATION_OVERRIDES = {};

// ENCDATA_ symbols whose location is not worth listing in the dex (interior-only
// Unown rooms, unused duplicates, ...). Skipped entirely in the encounter loop.
const LOCATION_SKIP = new Set([
  'ENCDATA_D24R0205_RUINS_OF_ALPH_INSIDE_MAIN_ROOM',
  'ENCDATA_D24R0216_RUINS_OF_ALPH_INSIDE_MAIN_ROOM_UNUSED',
  'ENCDATA_D24R0218_RUINS_OF_ALPH_INSIDE_MAIN_ROOM_UNUSED',
  'ENCDATA_D24R0217_RUINS_OF_ALPH_INSIDE_LADDER_ROOM',
]);

function extractDex() {
  const moveName = moveConstToName();          // MOVE_* -> "Name"
  const itemName = itemConstToName();          // ITEM_* -> "Name"
  const spNum    = resolvedDefines('include/constants/species.h', 'SPECIES_'); // resolves aliases like SPECIES_MAX_MON_NUM
  const mvNum    = numericDefines('include/constants/moves.h', 'MOVE_');
  const abNum    = resolvedDefines('include/constants/ability.h', 'ABILITY_'); // handles computed custom abilities
  const formMap  = parseFormTable();           // formConst -> baseConst

  const mvId = c => toID(moveName[c] || String(c).replace(/^MOVE_/, ''));
  const itId = c => toID(itemName[c] || String(c).replace(/^ITEM_/, ''));
  const spId = c => {
    const mwf = String(c).match(/MON_WITH_FORM\(\s*(SPECIES_[A-Z0-9_]+)\s*,\s*(\d+)\s*\)/);
    if (mwf) c = (FORM_BY_BASE_AND_INDEX[mwf[1]] || [])[+mwf[2] - 1] || mwf[1];
    return dexId(SPECIES_CONST_TO_CALCKEY[c] || SPECIES_CONST_TO_NAME[c] || String(c).replace(/^SPECIES_/, ''));
  };

  // Truncated Species.c names (10-char cap) are corrected at read time via the module-scope
  // SPECIES_NAME_OVERRIDES, so `calcKey` here is already the full name. This still flags any
  // NEW mismatch so the override list can be grown.
  const nameFromConst = c => String(c).replace(/^SPECIES_/, '').toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, x => x.toUpperCase());
  const nameMismatch = [];

  const bodyByConst = {};
  for (const {key, body} of entries(read('data/Species.c'), 'SPECIES_'))
    if (!(key in bodyByConst)) bodyByConst[key] = body;

  const hiddenAbil = {};
  for (const m of readMaybe('data/HiddenAbilityTable.c')
    .matchAll(/\[\s*(SPECIES_[A-Z0-9_]+)\s*\]\s*=\s*(ABILITY_[A-Z0-9_]+)/g)) hiddenAbil[m[1]] = m[2];

  const baseExp = {};
  for (const m of readMaybe('data/BaseExperienceTable.c')
    .matchAll(/\[\s*(SPECIES_[A-Z0-9_]+)\s*\]\s*=\s*(\d+)/g)) if (!(m[1] in baseExp)) baseExp[m[1]] = +m[2];

  // per-species front-sprite animation data from data/SpriteOffsets.c:
  //   animId  -> selects a transform program in NARC a/0/9/0 (import/electrum/anim/)
  //   frames  -> the HGSS 2-frame swap timeline [[frameNo,duration,hShift,vShift], ...]
  //   animDelay -> ticks to wait before the timeline starts
  // Consumed by src/js/dex-sprite-vm.js on the species panel.
  const spriteAnimId = {}, spriteFrames = {};
  {
    const so = readMaybe('data/SpriteOffsets.c');
    for (const bm of so.matchAll(/\[\s*(SPECIES_[A-Z0-9_]+)\s*\]\s*=\s*\{/g)) {
      const key = bm[1];
      const seg = so.slice(bm.index, bm.index + 2400);
      const am = seg.match(/\.frontHeader\s*=\s*\{[^}]*?\.animation\s*=\s*(-?\d+)/);
      const dm = seg.match(/\.frontHeader\s*=\s*\{[^}]*?\.animationDelay\s*=\s*(-?\d+)/);
      if (am) spriteAnimId[key] = +am[1];
      const ff = seg.match(/\.frontFrames\s*=\s*\{([\s\S]*?)\.backHeader/);
      if (ff) {
        const frames = [];
        for (const fm of ff[1].matchAll(/\.frameNo\s*=\s*(-?\d+)\s*,\s*\.duration\s*=\s*(\d+)\s*,\s*\.horizontalShift\s*=\s*(-?\d+)\s*,\s*\.verticalShift\s*=\s*(-?\d+)/g)) {
          if (+fm[1] === -1) break;
          frames.push([+fm[1], +fm[2], +fm[3], +fm[4]]);
        }
        if (frames.length) spriteFrames[key] = {frames, animDelay: dm ? +dm[1] : 0};
      }
    }
  }
  const sf = c => spriteFrames[c] || {};

  let learn = {};
  try { learn = JSON.parse(read('data/learnsets/learnsets.json')); } catch { /* no learnsets */ }

  /* ---- evolutions ---- */
  const EVO_MAP = {
    EVO_LEVEL: ['Level', 'num'], EVO_LEVEL_NINJASK: ['Level', 'num'],
    EVO_LEVEL_ATK_GT_DEF: ['Atk > Def', 'num'], EVO_LEVEL_ATK_EQ_DEF: ['Atk = Def', 'num'],
    EVO_LEVEL_ATK_LT_DEF: ['Atk < Def', 'num'],
    EVO_LEVEL_MALE: ['Level (Male)', 'num'], EVO_LEVEL_FEMALE: ['Level (Female)', 'num'],
    EVO_LEVEL_PID_LO: ['Random', 'num'], EVO_LEVEL_PID_HI: ['Random', 'num'],
    EVO_LEVEL_DAY: ['Level (Day)', 'num'], EVO_LEVEL_NIGHT: ['Level (Night)', 'num'],
    EVO_LEVEL_DUSK: ['Level (Dusk)', 'num'], EVO_LEVEL_RAIN: ['Level (Rain)', 'num'],
    EVO_LEVEL_NATURE_AMPED: ['Level (Amped)', 'num'], EVO_LEVEL_NATURE_LOW_KEY: ['Level (Low Key)', 'num'],
    EVO_LEVEL_DARK_TYPE_MON_IN_PARTY: ['Level (Dark-type in party)', 'num'],
    EVO_BEAUTY: ['Beauty', 'num'],
    EVO_FRIENDSHIP: ['Friendship', 'none'], EVO_FRIENDSHIP_DAY: ['Friendship (Day)', 'none'],
    EVO_FRIENDSHIP_NIGHT: ['Friendship (Night)', 'none'],
    EVO_STONE: ['Item', 'item'], EVO_STONE_MALE: ['Item (Male)', 'item'], EVO_STONE_FEMALE: ['Item (Female)', 'item'],
    EVO_TRADE_ITEM: ['Trade (Item)', 'item'], EVO_ITEM_DAY: ['Item (Day)', 'item'], EVO_ITEM_NIGHT: ['Item (Night)', 'item'],
    EVO_TRADE: ['Trade', 'none'], EVO_TRADE_SPECIFIC_MON: ['Trade', 'species'],
    EVO_HAS_MOVE: ['Move learned', 'move'], EVO_HAS_MOVE_TYPE: ['Move type', 'none'],
    EVO_OTHER_PARTY_MON: ['Party Pokemon', 'species'],
    EVO_MAGNETIC_FIELD: ['Magnetic Field', 'none'], EVO_MOSSY_ROCK: ['Moss Rock', 'none'], EVO_ICY_ROCK: ['Ice Rock', 'none'],
    EVO_LETS_GO: ['Walk 1000 steps', 'none'], EVO_FORM_ARGUMENT: ['Level', 'num'],
  };
  const evoExtra = (kind, p) =>
    kind === 'num' ? (/^\d+$/.test(p) ? p : '') :
    kind === 'item' ? itId(p) : kind === 'move' ? mvId(p) : kind === 'species' ? spId(p) : '';
  const evosByConst = {};
  for (const {key, body} of entries(readMaybe('data/Evolutions.c'), 'SPECIES_')) {
    const list = [];
    for (const m of body.matchAll(/\{\s*(EVO_[A-Z0-9_]+)\s*,\s*([^,{}]+?)\s*,\s*((?:MON_WITH_FORM\([^)]*\)|SPECIES_[A-Z0-9_]+))\s*\}/g)) {
      const [, evoC, praw, tgt] = m;
      if (evoC === 'EVO_NONE' || tgt === 'SPECIES_NONE') continue;
      const p = praw.trim();
      const info = EVO_MAP[evoC] || [titleize(evoC.replace(/^EVO_/, '')),
        p.startsWith('ITEM_') ? 'item' : p.startsWith('MOVE_') ? 'move' :
        p.startsWith('SPECIES_') ? 'species' : /^\d+$/.test(p) ? 'num' : 'none'];
      list.push({species: spId(tgt), method: info[0], extra: String(evoExtra(info[1], p))});
    }
    if (list.length) evosByConst[key] = list;
  }

  /* ---- species.js ---- */
  const SPECIES_OUT = {none: {num: 0, id: 'none', name: '-----', abilities: [], learnset: [], available: true}};
  for (const [constKey, calcKey] of Object.entries(SPECIES_CONST_TO_CALCKEY)) {
    const body = bodyByConst[constKey];
    if (!body) continue;
    const sd = braceField(body, 'speciesData') ?? '';
    const bsRaw = braceField(sd, 'baseStats') ?? '';
    const bs = {
      hp: +scalar(bsRaw, 'hp'), atk: +scalar(bsRaw, 'attack'), def: +scalar(bsRaw, 'defense'),
      spa: +scalar(bsRaw, 'spAttack'), spd: +scalar(bsRaw, 'spDefense'), spe: +scalar(bsRaw, 'speed'),
    };
    if (!Number.isFinite(bs.hp) || bs.hp === 0) continue;

    const isForm = constKey in formMap;
    const baseConst = isForm ? formMap[constKey] : constKey;
    const name = calcKey;                 // already corrected at read time
    const id = dexId(name);
    if (!isForm && !SPECIES_NAME_OVERRIDES[constKey] && !/MAX_MON|_NONE|EGG$/.test(constKey)) {
      const exp = nameFromConst(constKey);
      if (dexId(name) !== dexId(exp) && !/[.'’♀♂:-]/.test(name) && !/[àáâäéèêëíîïóôöúûüñç]/i.test(name))
        nameMismatch.push(`${constKey}: "${name}" vs "${exp}"`);
    }

    const types = [];
    for (const t of listItems(braceField(sd, 'types'))) if (TYPE[t] && !types.includes(TYPE[t].toLowerCase())) types.push(TYPE[t].toLowerCase());
    if (!types.length) types.push('normal');

    const abils = [];
    for (const a of listItems(braceField(sd, 'abilities'))) { const n = abilityName(a); if (n && !abils.includes(toID(n))) abils.push(toID(n)); }
    const haC = hiddenAbil[constKey] || hiddenAbil[baseConst];
    const haN = haC && haC !== 'ABILITY_NONE' ? abilityName(haC) : '';
    let ha = haN ? toID(haN) : '';
    // If the Hidden Ability is already one of the regular ability slots (Metapod = Shed Skin /
    // Shed Skin; Turtwig line = Shell Armor as a normal slot AND the HA), it isn't a functionally
    // distinct HA -- don't flag one, or the panel styles that regular ability as "(Hidden)".
    if (ha && abils.includes(ha)) ha = '';
    if (ha && !abils.includes(ha)) abils.push(ha);  // `abilities` carries all (incl HA) for the detail panel

    // Electrum keys the last mon's block by SPECIES_MAX_MON_NUM (= SPECIES_PECHARUNT + fakemons).
    const num = spNum[baseConst] ?? spNum[constKey] ??
      (/MAX_MON_NUM|MAX_CANONICAL/.test(constKey) ? (spNum.SPECIES_PECHARUNT || 1075) : 0);
    let L = learn[constKey] || learn[baseConst] || {};
    // Auto-transform battle forms (Aegislash-Blade, Wishiwashi-School, Darmanitan-Zen, ...)
    // carry only a partial stub learnset in learnsets.json — fall back to the base's fuller
    // list so the detail panel shows the real movepool.
    const lsSize = x => x ? (x.LevelMoves || []).length + (x.MachineMoves || []).length +
      (x.TutorMoves || []).length + (x.EggMoves || []).length : 0;
    if (isForm && lsSize(L) < lsSize(learn[baseConst])) L = learn[baseConst];
    const ls = [];
    for (const e of (L.LevelMoves || [])) ls.push({move: mvId(e.Move), method: 'level', level: e.Level});
    for (const mv of (L.MachineMoves || [])) ls.push({move: mvId(mv), method: 'tm'});
    for (const mv of (L.TutorMoves || [])) ls.push({move: mvId(mv), method: 'tutor'});
    for (const mv of (L.EggMoves || [])) ls.push({move: mvId(mv), method: 'egg'});

    const wild = braceField(sd, 'wildHeldItems') ?? '';
    const heldItems = {};
    const wc = (scalar(wild, 'common') || '').trim(), wr = (scalar(wild, 'rare') || '').trim();
    if (wc && wc !== 'ITEM_NONE') heldItems[itId(wc)] = 50;
    if (wr && wr !== 'ITEM_NONE') heldItems[itId(wr)] = 5;

    const wHg = +scalar(braceField(body, 'metricsData') ?? '', 'weightHectograms');

    SPECIES_OUT[id] = {
      // Electrum inserts ~50 slots after gen 4, so national >=~494 species read +50 vs the
      // canonical dex number. Undo that shift just for the generation bucket.
      num, id, name, gen: genFromDexNum(num > 493 && num <= 1075 ? num - 50 : num),
      baseStats: bs, bst: bs.hp + bs.atk + bs.def + bs.spa + bs.spd + bs.spe,
      types, catchRate: +scalar(sd, 'catchRate') || 0,
      expYield: baseExp[constKey] ?? baseExp[baseConst] ?? 0,
      genderRatio: genderRatioStr(scalar(sd, 'genderRatio')),
      heldItems, growthRate: GROWTH_NAME[(scalar(sd, 'expRate') || '').trim()] || 'Medium Fast',
      abilities: abils, hiddenAbility: ha, evos: evosByConst[constKey] || [], prevo: '', learnset: ls,
      animId: spriteAnimId[constKey] ?? spriteAnimId[baseConst] ?? 0,
      frames: (sf(constKey).frames || sf(baseConst).frames || []),
      animDelay: (sf(constKey).animDelay ?? sf(baseConst).animDelay ?? 0),
      baseSpecies: isForm ? dexId(SPECIES_CONST_TO_CALCKEY[baseConst] || '') : '',
      formes: [], weight: Number.isFinite(wHg) && wHg > 0 ? +(wHg / 10).toFixed(1) : 0.1,
      changes: baseStatChanges(name, bs, constKey), available: true,
    };
  }

  // Gen-4 alternate formes (Deoxys A/D/S, Wormadam Sandy/Trash, Giratina-Origin,
  // Shaymin-Sky, Rotom Heat/Wash/Frost/Fan/Mow) sit in Species.c as bare numbered
  // slots SPECIES_496..507 with no name and no PokeFormDataTbl row — pokemon.c
  // resolves them by arithmetic. Wire them up as hidden forms so the base species'
  // detail panel can show them (they stay out of the main list via hideFromList).
  {
    const GEN4 = {
      SPECIES_496: ['SPECIES_DEOXYS', 'Attack'],  SPECIES_497: ['SPECIES_DEOXYS', 'Defense'],
      SPECIES_498: ['SPECIES_DEOXYS', 'Speed'],   SPECIES_499: ['SPECIES_WORMADAM', 'Sandy'],
      SPECIES_500: ['SPECIES_WORMADAM', 'Trash'], SPECIES_501: ['SPECIES_GIRATINA', 'Origin'],
      SPECIES_502: ['SPECIES_SHAYMIN', 'Sky'],    SPECIES_503: ['SPECIES_ROTOM', 'Heat'],
      SPECIES_504: ['SPECIES_ROTOM', 'Wash'],     SPECIES_505: ['SPECIES_ROTOM', 'Frost'],
      SPECIES_506: ['SPECIES_ROTOM', 'Fan'],      SPECIES_507: ['SPECIES_ROTOM', 'Mow'],
    };
    for (const [slot, [baseConst, sufWord]] of Object.entries(GEN4)) {
      const body = bodyByConst[slot];
      const baseId = dexId(SPECIES_CONST_TO_CALCKEY[baseConst] || '');
      const base = SPECIES_OUT[baseId];
      if (!body || !base) continue;
      const sd = braceField(body, 'speciesData') ?? '';
      const bsRaw = braceField(sd, 'baseStats') ?? '';
      const bs = {
        hp: +scalar(bsRaw, 'hp'), atk: +scalar(bsRaw, 'attack'), def: +scalar(bsRaw, 'defense'),
        spa: +scalar(bsRaw, 'spAttack'), spd: +scalar(bsRaw, 'spDefense'), spe: +scalar(bsRaw, 'speed'),
      };
      if (!Number.isFinite(bs.hp) || bs.hp === 0) continue;
      const name = `${base.name}-${sufWord}`;
      const id = dexId(name);
      if (SPECIES_OUT[id]) continue;
      const types = [];
      for (const t of listItems(braceField(sd, 'types'))) if (TYPE[t] && !types.includes(TYPE[t].toLowerCase())) types.push(TYPE[t].toLowerCase());
      if (!types.length) types.push('normal');
      const abils = [];
      for (const a of listItems(braceField(sd, 'abilities'))) { const n = abilityName(a); if (n && !abils.includes(toID(n))) abils.push(toID(n)); }
      const L = learn[slot] || learn[`${baseConst}_${sufWord.toUpperCase()}`] || learn[baseConst] || {};
      const ls = [];
      for (const e of (L.LevelMoves || [])) ls.push({move: mvId(e.Move), method: 'level', level: e.Level});
      for (const mv of (L.MachineMoves || [])) ls.push({move: mvId(mv), method: 'tm'});
      for (const mv of (L.TutorMoves || [])) ls.push({move: mvId(mv), method: 'tutor'});
      for (const mv of (L.EggMoves || [])) ls.push({move: mvId(mv), method: 'egg'});
      const wHg = +scalar(braceField(body, 'metricsData') ?? '', 'weightHectograms');
      SPECIES_OUT[id] = {
        num: base.num, id, name, gen: base.gen,
        baseStats: bs, bst: bs.hp + bs.atk + bs.def + bs.spa + bs.spd + bs.spe,
        types, catchRate: +scalar(sd, 'catchRate') || base.catchRate || 0,
        expYield: baseExp[slot] ?? base.expYield ?? 0,
        genderRatio: base.genderRatio,
        heldItems: {}, growthRate: base.growthRate,
        abilities: abils.length ? abils : base.abilities.slice(),
        hiddenAbility: '', evos: [], prevo: '', learnset: ls.length ? ls : base.learnset,
        baseSpecies: baseId, formes: [],
        weight: Number.isFinite(wHg) && wHg > 0 ? +(wHg / 10).toFixed(1) : base.weight,
        changes: baseStatChanges(name, bs), available: true, hideFromList: 1,
      };

      // sprites: these numbered slots have a real distinct icon.png but their
      // male/front.png is a blank placeholder -> icon from the slot folder, big
      // art from the base species' front.
      try {
        const num = slot.replace('SPECIES_', '');
        const spriteDir = path.join(SRC, 'data', 'graphics', 'sprites');
        const sIcon = path.join(spriteDir, num, 'icon.png');
        if (fs.existsSync(sIcon)) {
          const d = path.join(ICON_OUT, `${id}.png`);
          fs.copyFileSync(sIcon, d); pngCropTopFrame(d); pngKeyIndex0Transparent(d);
        }
        const baseFolder = path.join(spriteDir, baseConst.replace('SPECIES_', '').toLowerCase());
        const sz = p => { try { return fs.statSync(p).size; } catch { return 0; } };
        let baseFront = path.join(baseFolder, 'male', 'front.png');
        if (sz(baseFront) <= 100) baseFront = path.join(baseFolder, 'female', 'front.png');  // Wormadam etc.
        const ldest = path.join(LARGE_OUT, `${id}.png`);
        if (sz(baseFront) > 100 && sz(ldest) <= 100) {   // missing or a stale blank stub
          fs.copyFileSync(baseFront, ldest); pngKeyIndex0Transparent(ldest);
        }
      } catch { /* sprite copy best-effort */ }
    }
  }

  for (const [id, s] of Object.entries(SPECIES_OUT)) {
    for (const e of (s.evos || [])) if (SPECIES_OUT[e.species] && !SPECIES_OUT[e.species].prevo) SPECIES_OUT[e.species].prevo = id;
    if (s.baseSpecies && SPECIES_OUT[s.baseSpecies] && !SPECIES_OUT[s.baseSpecies].formes.includes(id))
      SPECIES_OUT[s.baseSpecies].formes.push(id);
  }

  // Form-list curation (Corbin's audit, 2026-09-03; Castform weather formes moved
  //   T1 -> T2 2026-09-17 so they're clickable on Castform's detail panel per the
  //   Forecast rework -- Cherrim's Sunshine forme deliberately left in T1, untouched).
  //   Three passes:
  //   TIER 1 — hard delete, surfaced nowhere (list OR detail panel): aesthetic-only
  //     variants — size (Large/Totem), noble (Lord), rarity re-skins (Antique/
  //     Masterpiece), flower/colour palettes, LGPE partners, eggs, auto weather
  //     Cherrim. Runs BEFORE the signature dedup so a deleted twin (e.g.
  //     Electrode-Lord, a byte copy of Electrode-Hisui) can't evict the form we keep.
  //   COSMETIC DEDUP — a form whose types + stats + abilities match another kept
  //     entry of the same species (Vivillon patterns, Furfrou trims, Alcremie
  //     sweets, Flabebe colours, Pikachu caps, Minior cores, Deerling seasons, ...).
  //   TIER 2 — kept in the data (base species' detail panel will list them) but
  //     flagged `hideFromList`: mechanically-distinct forms that still shouldn't
  //     clog the main list — Therian / Origin / Crowned / Rider / Zen / transform
  //     battle forms / gender-split mons / Ogerpon masks / Zygarde cells / ...
  {
    const T1_IDS = new Set([
      'egg', 'badegg', 'pikachupartner', 'eeveepartner',
      'raticatealolalarge', 'marowakalolalarge',
      'cherrimsunshine',
      'rockruffowntempo', 'alcremielovesweet',
    ]);
    const T1_RE = /-(Large|Totem|Lord|Lady|Antique|Masterpiece|Own-Tempo|Sweet|East-Sea|West-Sea)$/i;
    const T1_FLOWER_RE = /-(Red|Yellow|Orange|Blue|White|Eternal)-Flower$/i;

    const T2_IDS = new Set([
      'castformsunny', 'castformrainy', 'castformsnowy',
      'dialgaorigin', 'palkiaorigin',
      'darmanitanzenmode', 'darmanitanzenmodegalarian',
      'tornadustherian', 'thundurustherian', 'landorustherian', 'enamorustherian',
      'meloettapirouette', 'greninjaash', 'greninjabattlebond',
      'meowsticfemale', 'indeedeefemale', 'basclegionfemale', 'basculegionfemale',
      'aegislashblade', 'wishiwashischool', 'miniorcorered',
      'necrozmadawnwings', 'necrozmaduskmane', 'necrozmaultraduskmane',
      'toxtricitylowkey', 'eiscuenoiceface',
      'zaciancrowned', 'zamazentacrowned', 'eternatuseternamax',
      'urshifurapidstrike', 'zarudedada', 'palafinhero',
      'calyrexicerider', 'calyrexshadowrider', 'ursalunabloodmoon',
      'revavroomcaph', 'dudunsparsthreesegment', 'dudunsparcethreesegment',
      'gimmighoulroaming', 'terapagosstellar', 'terapagosterastal',
    ]);
    const T2_RE = /-(Therian|Origin|Crowned|Ice-Rider|Shadow-Rider|Eternamax|Zen-Mode|Blade|Pirouette|Ash|Battle-Bond|Bloodmoon|Stellar|Terastal|Low-Key|Hangry|Noice-Face|Gulping|Gorging|School|Meteor|Dada|Roaming|Three-Segment|Sunshine|Female)$/i;
    // keep only the base entry for these multi-form lines (rest -> hidden, kept for the panel)
    const HIDE_ALL_ALTS = ['ogerpon', 'zygarde', 'pumpkaboo', 'gourgeist', 'oricorio'];
    const isHiddenAlt = id => HIDE_ALL_ALTS.some(b => id.startsWith(b) && id !== b);

    const T1 = new Set(), T2 = new Set();
    for (const [id, s] of Object.entries(SPECIES_OUT)) {
      if (id === 'none') continue;
      const nm = s.name || '';
      if (id === 'egg' || id === 'badegg' || /gmax|gigantamax|filler/i.test(id) || /(-Gmax|Filler)/.test(nm)) { T1.add(id); continue; }
      if (!s.baseSpecies) continue;   // never cull a base species
      // multi-form lines we reduce to their base entry: keep every alt in the data
      // (hidden) so the detail panel can show the whole set consistently.
      if (isHiddenAlt(id)) { T2.add(id); continue; }
      if (T1_IDS.has(id) || T1_RE.test(nm) || T1_FLOWER_RE.test(nm) || /totem/i.test(id) || /-Totem/.test(nm)) { T1.add(id); continue; }
      if (T2_IDS.has(id) || T2_RE.test(nm)) T2.add(id);
    }
    for (const id of T1) delete SPECIES_OUT[id];

    const sig = s => JSON.stringify([[...(s.types || [])].sort(), s.baseStats,
      [...(s.abilities || [])].sort(), s.hiddenAbility || '']);
    const byBase = {};
    for (const [id, s] of Object.entries(SPECIES_OUT)) {
      if (id === 'none') continue;
      const baseId = (s.baseSpecies && SPECIES_OUT[s.baseSpecies]) ? s.baseSpecies : id;
      (byBase[baseId] ??= []).push(id);
    }
    const cosmetic = new Set();
    for (const [baseId, ids] of Object.entries(byBase)) {
      if (ids.length < 2) continue;
      ids.sort((a, b) => (a === baseId ? -1 : b === baseId ? 1 : a.length - b.length || a.localeCompare(b)));
      const seen = new Set();
      for (const id of ids) { const k = sig(SPECIES_OUT[id]); if (seen.has(k)) cosmetic.add(id); else seen.add(k); }
    }
    for (const id of cosmetic) delete SPECIES_OUT[id];

    for (const id of T2) if (SPECIES_OUT[id]) SPECIES_OUT[id].hideFromList = 1;

    const gone = new Set([...T1, ...cosmetic]);   // Tier 2 ids stay linked for the detail panel
    for (const s of Object.values(SPECIES_OUT)) {
      if (s.formes) s.formes = s.formes.filter(f => !gone.has(f));
      if (s.evos) s.evos = s.evos.filter(e => !gone.has(e.species));
      if (gone.has(s.prevo)) s.prevo = '';
    }
    console.log(`dex: deleted ${T1.size} aesthetic + ${cosmetic.size} cosmetic-dup forms; hid ${[...T2].filter(id => SPECIES_OUT[id]).length} battle/alt forms from the list`);
  }

  // forms carry a form-slot index (1175+) or 0 instead of a national dex number -> inherit
  // the base species' number + generation so list sort / gen grouping behaves.
  for (const [id, s] of Object.entries(SPECIES_OUT)) {
    if (id === 'none' || (s.num && s.num <= 1075)) continue;
    let base = (s.baseSpecies && SPECIES_OUT[s.baseSpecies]) ||
      SPECIES_OUT[dexId(s.name.split('-')[0])] ||
      (s.prevo && SPECIES_OUT[s.prevo]);
    if (base && base.num && base.num <= 1075) { s.num = base.num; s.gen = base.gen; }
  }
  writeDexGlobal('species.js', 'SPECIES', SPECIES_OUT);
  if (nameMismatch.length) console.log(`  ${nameMismatch.length} species names look truncated/typo'd in Species.c (10-char cap) — add to SPECIES_NAME_OVERRIDES:\n   ` + nameMismatch.slice(0, 30).join('\n   '));

  /* ---- availability.js ---- (from import/electrum/available_mons.txt; propagated over evo families) */
  {
    const parent = {};
    const find = x => parent[x] === undefined ? (parent[x] = x) : (parent[x] === x ? x : (parent[x] = find(parent[x])));
    const union = (a, b) => {
      if (!a || !b || !SPECIES_OUT[a] || !SPECIES_OUT[b]) return;
      const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb;
    };
    for (const [id, s] of Object.entries(SPECIES_OUT)) {
      if (id === 'none') continue;
      find(id);
      // Propagate availability only along real evolution edges (prevo/evos), so an
      // "add the whole family" entry like Shuppet also covers Banette. Do NOT union
      // on baseSpecies: a regional form / Mega is available only when that exact
      // form is named in available_mons.txt (Alolan Sandshrew present != Kanto
      // Sandshrew present; Latias present != Latias-Mega present).
      if (s.prevo) union(id, s.prevo);
      for (const e of (s.evos || [])) union(id, e.species);
    }
    const idx = {};
    for (const [id, s] of Object.entries(SPECIES_OUT)) {
      if (id === 'none') continue;
      idx[id] = id;
      const bare = dexId(s.name.replace(/-.*/, ''));   // "Basculin-Blue-Striped" -> "basculin"
      if (bare && !idx[bare]) idx[bare] = id;
      if (s.baseSpecies && !idx[s.baseSpecies]) idx[s.baseSpecies] = id;
    }
    const allIds = Object.keys(SPECIES_OUT).filter(x => x !== 'none');
    const lev = (a, b) => {
      const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9;
      const d = Array.from({length: n + 1}, (_, i) => i);
      for (let i = 1; i <= m; i++) {
        let prev = d[0]; d[0] = i;
        for (let j = 1; j <= n; j++) {
          const t = d[j];
          d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
          prev = t;
        }
      }
      return d[n];
    };
    const REG = {alolan: 'Alola', galarian: 'Galar', hisuian: 'Hisui', paldean: 'Paldea'};
    const fuzzyLog = [];
    const resolveAvail = raw => {
      let n = String(raw).split(/[([]|<-/)[0].trim();
      if (!n || n[0] === '#') return null;
      const tries = [n];
      let m = n.match(/^mega\s+(.+?)(?:\s+([xyz]))?$/i);
      if (m) tries.push(m[1] + '-Mega' + (m[2] ? '-' + m[2].toUpperCase() : ''), m[1]);
      m = n.match(/^(alolan|galarian|hisuian|paldean)\s+(.+)$/i);
      if (m) tries.push(m[2] + '-' + REG[m[1].toLowerCase()], m[2]);
      tries.push(n.replace(/\s+(form(?:e)?|style|mode)\s*$/i, '').replace(/\s+(incarnate|therian|single strike|rapid strike|two-segment|three-segment|red-striped|blue-striped|white-striped|amped|low key|midday|midnight|dusk|shield|blade|zen|origin|altered)\s*$/i, '').trim());
      tries.push(n.split(/\s+/)[0]);
      for (const t of tries) { const id = idx[dexId(t)]; if (id) return id; }
      // last resort: edit-distance <= 2 against a species id (covers ROM name typos, e.g. Flechinder)
      const q = dexId(n);
      let best = null, bd = 3;
      for (const cand of allIds) { const d = lev(q, cand); if (d < bd) { bd = d; best = cand; } }
      if (best) { fuzzyLog.push(`${n} ~= ${best}`); return best; }
      return null;
    };
    const txtPath = path.join(HERE, 'available_mons.txt');
    const roots = new Set(); const unresolved = [];
    if (fs.existsSync(txtPath)) {
      for (const line of fs.readFileSync(txtPath, 'utf8').split('\n')) {
        if (!line.trim() || line.trim()[0] === '#') continue;
        const id = resolveAvail(line);
        if (id) roots.add(find(id)); else unresolved.push(line.trim());
      }
    }
    const AVAIL = {};
    for (const id of Object.keys(SPECIES_OUT)) if (id !== 'none' && roots.has(find(id))) AVAIL[id] = 1;
    writeDexGlobal('availability.js', 'DEX_AVAILABLE', AVAIL);
    console.log(`dex availability: ${Object.keys(AVAIL).length} available` +
      (unresolved.length ? `  (${unresolved.length} unresolved: ${unresolved.slice(0, 12).join(' | ')}${unresolved.length > 12 ? ' ...' : ''})` : ''));
    if (fuzzyLog.length) console.log(`  fuzzy-matched (likely ROM name typos): ${fuzzyLog.slice(0, 20).join(', ')}`);
  }

  /* ---- moves.js ---- */
  const FLAG_NAME = {FLAG_CONTACT: 'Contact', FLAG_PROTECT: 'Protect', FLAG_MIRROR_MOVE: 'MirrorMove',
    FLAG_MAGIC_COAT: 'MagicCoat', FLAG_SNATCH: 'Snatch'};
  const RANGE_TGT = [
    ['RANGE_ADJACENT_OPPONENTS', 'allAdjacentFoes'], ['RANGE_ALL_ADJACENT', 'allAdjacent'],
    ['RANGE_RANDOM_OPPONENT', 'randomNormal'], ['RANGE_OPPONENT_SIDE', 'foeSide'],
    ['RANGE_SINGLE_TARGET_USER_SIDE', 'allySide'], ['RANGE_USER_SIDE', 'allySide'],
    ['RANGE_ALLY', 'adjacentAlly'], ['RANGE_FIELD', 'all'], ['RANGE_USER', 'self'],
  ];
  const tmByMove = {};
  {
    const it = readMaybe('src/item.c'); const s = it.indexOf('sMachineMoves[]');
    if (s >= 0) {
      const seg = it.slice(s, it.indexOf('};', s));
      for (const m of seg.matchAll(/(MOVE_[A-Z0-9_]+)\s*,\s*\/\/\s*(?:TM|HM)0*(\d+)/g)) tmByMove[m[1]] = +m[2];
    }
  }
  // Gen 7 Z-moves — the 18 generic type-Z pairs all end _PHYSICAL/_SPECIAL (verified
  // nothing else does), plus the 17 signature Z-moves by const. Filtered out of the dex
  // moves list along with Dynamax "Max" moves (MOVE_MAX_*, but NOT MOVE_DYNAMAX_CANNON)
  // and Gigantamax "G-Max" moves (MOVE_G_MAX_*).
  const Z_MOVE_KEYS = new Set([
    'MOVE_CATASTROPIKA', 'MOVE_SINISTER_ARROW_RAID', 'MOVE_MALICIOUS_MOONSAULT', 'MOVE_OCEANIC_OPERETTA',
    'MOVE_GUARDIAN_OF_ALOLA', 'MOVE_SOUL_STEALING_7_STAR_STRIKE', 'MOVE_STOKED_SPARKSURFER', 'MOVE_PULVERIZING_PANCAKE',
    'MOVE_EXTREME_EVOBOOST', 'MOVE_GENESIS_SUPERNOVA', 'MOVE_10_000_000_VOLT_THUNDERBOLT', 'MOVE_LIGHT_THAT_BURNS_THE_SKY',
    'MOVE_SEARING_SUNRAZE_SMASH', 'MOVE_MENACING_MOONRAZE_MAELSTROM', 'MOVE_LETS_SNUGGLE_FOREVER',
    'MOVE_SPLINTERED_STORMSHARDS', 'MOVE_CLANGOROUS_SOULBLAZE',
  ]);
  const isZMaxGMax = k =>
    /_(PHYSICAL|SPECIAL)$/.test(k) || /^MOVE_MAX_/.test(k) || /^MOVE_G_MAX_/.test(k) || Z_MOVE_KEYS.has(k);

  // HGSS dex flavour text says "It may also ..." / "an attack that may lower ...";
  // splice in the real .effectChance so the Moves tab shows an explicit percentage.
  const withEffectChance = (desc, sc) => {
    if (!sc || sc <= 0 || !/\bmay\b/i.test(desc)) return desc;
    const cap = (m, s) => (/^[A-Z]/.test(m) ? s[0].toUpperCase() + s.slice(1) : s);
    return desc
      .replace(/\b(?:that|which) may(?: also)?\b/gi, `with a ${sc}% chance to`)
      .replace(/\bmay also\b/gi, m => cap(m, `also has a ${sc}% chance to`))
      .replace(/\bmay\b/gi, m => cap(m, `has a ${sc}% chance to`));
  };

  const MOVES_OUT = {};
  const moveEffectById = {};   // dex move id -> raw MOVE_EFFECT_* const (for the ability boost tables)
  let zMaxSkipped = 0;
  for (const {key, body} of entries(read('data/Moves.c'), 'MOVE_')) {
    if (key === 'MOVE_NONE') continue;
    if (isZMaxGMax(key)) { zMaxSkipped++; continue; }
    const name = scalar(braceField(body, 'names') ?? '', 'name');
    const d = braceField(body, 'data') ?? '', b = braceField(body, 'battle') ?? '';
    if (!name || !d) continue;
    const type = (TYPE[(scalar(d, 'type') || '').trim()] || '???').toLowerCase();
    const category = (SPLIT[(scalar(d, 'split') || '').trim()] || 'Status').toLowerCase();
    const flags = scalar(b, 'flags') || '';
    const tgtSym = scalar(b, 'target') || '';
    let tgt = 'normal';
    for (const [k, v] of RANGE_TGT) if (tgtSym.includes(k)) { tgt = v; break; }
    const id = toID(name);
    const effectChance = +scalar(d, 'effectChance') || 0;
    moveEffectById[id] = (scalar(d, 'effect') || '').trim();
    MOVES_OUT[id] = {
      num: mvNum[key] || 0, id, name, shortName: name, calcName: name, type, category,
      basePower: +scalar(d, 'power') || 0, accuracy: +scalar(d, 'accuracy') || 0, pp: +scalar(d, 'pp') || 0,
      secondaryChance: effectChance, priority: +scalar(b, 'priority') || 0, target: tgt,
      effect: withEffectChance((scalar(body, 'description') || '').replace(/\\+n/g, ' ').replace(/\s+/g, ' ').trim(), effectChance) || 'No additional effect.',
      hits: 1, flags: Object.keys(FLAG_NAME).filter(f => flags.includes(f)).map(f => FLAG_NAME[f]),
      machine: tmByMove[key] || 0, tutor: '', price: [], available: true,
    };
  }
  writeDexGlobal('moves.js', 'MOVES', MOVES_OUT);
  console.log(`dex moves: ${Object.keys(MOVES_OUT).length} kept, ${zMaxSkipped} Z / Max / G-Max skipped`);

  /* ---- ability "boosted moves" tables ---------------------------------------
   * Abilities that pump a move group defined by a hidden tag (slicing / punching /
   * biting / pulse / sound / recoil / contact / low-BP / added-effect). Each gets an
   * explicit before -> after base-power list the dex renders as its own tab.
   * Group membership mirrors the engine: name tables from
   * src/battle/other_battle_calculators.c, effect sets from
   * src/battle/battle_script_commands.c (Sheer Force) and CalcBaseDamage.c (Reckless). */
  const boostIds = consts => consts.map(c => toID(moveName[c])).filter(x => MOVES_OUT[x]);
  const SLICING_IDS = boostIds(['MOVE_AERIAL_ACE', 'MOVE_AIR_CUTTER', 'MOVE_AIR_SLASH', 'MOVE_AQUA_CUTTER',
    'MOVE_BEHEMOTH_BLADE', 'MOVE_BITTER_BLADE', 'MOVE_CEASELESS_EDGE', 'MOVE_CROSS_POISON', 'MOVE_CRUSH_CLAW',
    'MOVE_CUT', 'MOVE_DIRE_CLAW', 'MOVE_DRAGON_CLAW', 'MOVE_FURY_CUTTER', 'MOVE_KOWTOW_CLEAVE', 'MOVE_LEAF_BLADE',
    'MOVE_METAL_CLAW', 'MOVE_MIGHTY_CLEAVE', 'MOVE_NIGHT_SLASH', 'MOVE_POPULATION_BOMB', 'MOVE_PSYBLADE',
    'MOVE_PSYCHO_CUT', 'MOVE_RAZOR_LEAF', 'MOVE_RAZOR_SHELL', 'MOVE_SACRED_SWORD', 'MOVE_SECRET_SWORD',
    'MOVE_SHADOW_CLAW', 'MOVE_SLASH', 'MOVE_SOLAR_BLADE', 'MOVE_STONE_AXE', 'MOVE_TACHYON_CUTTER', 'MOVE_X_SCISSOR']);
  const PUNCHING_IDS = boostIds(['MOVE_BULLET_PUNCH', 'MOVE_COMET_PUNCH', 'MOVE_DIZZY_PUNCH', 'MOVE_DOUBLE_IRON_BASH',
    'MOVE_DRAIN_PUNCH', 'MOVE_DYNAMIC_PUNCH', 'MOVE_FIRE_PUNCH', 'MOVE_FOCUS_PUNCH', 'MOVE_HAMMER_ARM',
    'MOVE_HEADLONG_RUSH', 'MOVE_ICE_HAMMER', 'MOVE_ICE_PUNCH', 'MOVE_JET_PUNCH', 'MOVE_MACH_PUNCH', 'MOVE_MEGA_PUNCH',
    'MOVE_METEOR_MASH', 'MOVE_PLASMA_FISTS', 'MOVE_POWER_UP_PUNCH', 'MOVE_RAGE_FIST', 'MOVE_SHADOW_PUNCH',
    'MOVE_SKY_UPPERCUT', 'MOVE_SURGING_STRIKES', 'MOVE_THUNDER_PUNCH', 'MOVE_WICKED_BLOW']);
  const BITING_IDS = boostIds(['MOVE_BITE', 'MOVE_CRUNCH', 'MOVE_FIRE_FANG', 'MOVE_FISHIOUS_REND', 'MOVE_HYPER_FANG',
    'MOVE_ICE_FANG', 'MOVE_JAW_LOCK', 'MOVE_POISON_FANG', 'MOVE_PSYCHIC_FANGS', 'MOVE_THUNDER_FANG']);
  const PULSE_IDS = boostIds(['MOVE_AURA_SPHERE', 'MOVE_DARK_PULSE', 'MOVE_DRAGON_PULSE', 'MOVE_HEAL_PULSE',
    'MOVE_ORIGIN_PULSE', 'MOVE_TERRAIN_PULSE', 'MOVE_WATER_PULSE']);
  const SOUND_IDS = boostIds(['MOVE_ALLURING_VOICE', 'MOVE_BOOMBURST', 'MOVE_BUG_BUZZ', 'MOVE_CHATTER',
    'MOVE_CLANGING_SCALES', 'MOVE_CLANGOROUS_SOUL', 'MOVE_CLANGOROUS_SOULBLAZE', 'MOVE_CONFIDE', 'MOVE_DISARMING_VOICE',
    'MOVE_ECHOED_VOICE', 'MOVE_EERIE_SPELL', 'MOVE_GRASS_WHISTLE', 'MOVE_GROWL', 'MOVE_HEAL_BELL', 'MOVE_HOWL',
    'MOVE_HYPER_VOICE', 'MOVE_METAL_SOUND', 'MOVE_NOBLE_ROAR', 'MOVE_OVERDRIVE', 'MOVE_PARTING_SHOT',
    'MOVE_PERISH_SONG', 'MOVE_PSYCHIC_NOISE', 'MOVE_RELIC_SONG', 'MOVE_ROAR', 'MOVE_ROUND', 'MOVE_SCREECH',
    'MOVE_SING', 'MOVE_SNARL', 'MOVE_SNORE', 'MOVE_SPARKLING_ARIA', 'MOVE_SUPERSONIC', 'MOVE_TORCH_SONG', 'MOVE_UPROAR']);

  const RECKLESS_EFFECTS = new Set(['MOVE_EFFECT_CRASH_ON_MISS', 'MOVE_EFFECT_RECOIL_QUARTER',
    'MOVE_EFFECT_RECOIL_THIRD', 'MOVE_EFFECT_RECOIL_BURN_HIT', 'MOVE_EFFECT_RECOIL_PARALYZE_HIT',
    'MOVE_EFFECT_RECOIL_HALF', 'MOVE_EFFECT_RECOIL_HALF_MAX_HP', 'MOVE_EFFECT_CONFUSE_HIT_CRASH_ON_MISS']);
  const SHEER_FORCE_EFFECTS = new Set(['MOVE_EFFECT_FLINCH_HIT', 'MOVE_EFFECT_ALWAYS_FLINCH_FIRST_TURN_ONLY',
    'MOVE_EFFECT_RAISE_ALL_STATS_HIT', 'MOVE_EFFECT_BLIZZARD', 'MOVE_EFFECT_PARALYZE_HIT', 'MOVE_EFFECT_LOWER_ATTACK_HIT',
    'MOVE_EFFECT_LOWER_SPEED_HIT', 'MOVE_EFFECT_RAISE_SP_ATK_HIT', 'MOVE_EFFECT_CONFUSE_HIT', 'MOVE_EFFECT_LOWER_DEFENSE_HIT',
    'MOVE_EFFECT_LOWER_SP_DEF_HIT', 'MOVE_EFFECT_BURN_HIT', 'MOVE_EFFECT_FLINCH_BURN_HIT', 'MOVE_EFFECT_RAISE_SPEED_HIT',
    'MOVE_EFFECT_POISON_HIT', 'MOVE_EFFECT_FREEZE_HIT', 'MOVE_EFFECT_FLINCH_FREEZE_HIT', 'MOVE_EFFECT_RAISE_ATTACK_HIT',
    'MOVE_EFFECT_LOWER_ACCURACY_HIT', 'MOVE_EFFECT_BADLY_POISON_HIT', 'MOVE_EFFECT_LOWER_SP_ATK_HIT',
    'MOVE_EFFECT_RAISE_DEF_HIT', 'MOVE_EFFECT_THROAT_CHOP', 'MOVE_EFFECT_THUNDER', 'MOVE_EFFECT_HURRICANE',
    'MOVE_EFFECT_FLINCH_PARALYZE_HIT', 'MOVE_EFFECT_FLINCH_DOUBLE_DAMAGE_FLY_OR_BOUNCE', 'MOVE_EFFECT_LOWER_SP_DEF_2_HIT',
    'MOVE_EFFECT_PREVENT_ESCAPE_HIT', 'MOVE_EFFECT_THAW_AND_BURN_HIT', 'MOVE_EFFECT_CHATTER',
    'MOVE_EFFECT_FLINCH_MINIMIZE_DOUBLE_HIT', 'MOVE_EFFECT_RANDOM_PRIMARY_STATUS_HIT', 'MOVE_EFFECT_PREVENT_HEALING_HIT',
    'MOVE_EFFECT_SANDSEAR_STORM', 'MOVE_EFFECT_BLEAKWIND_STORM', 'MOVE_EFFECT_WILDBOLT_STORM',
    'MOVE_EFFECT_POISON_MULTI_HIT', 'MOVE_EFFECT_HIGH_CRITICAL_BURN_HIT', 'MOVE_EFFECT_HIGH_CRITICAL_POISON_HIT']);
  const SHEER_FORCE_MOVES = new Set(boostIds(['MOVE_SPARKLING_ARIA', 'MOVE_SPIRIT_SHACKLE', 'MOVE_ANCHOR_SHOT',
    'MOVE_CEASELESS_EDGE', 'MOVE_STONE_AXE', 'MOVE_ELECTRO_SHOT']));
  // -ate family / Normalize don't touch these (fixed-type or type-argument moves).
  const ATE_EXCLUDE = new Set(boostIds(['MOVE_HIDDEN_POWER', 'MOVE_WEATHER_BALL', 'MOVE_NATURAL_GIFT', 'MOVE_JUDGMENT',
    'MOVE_TECHNO_BLAST', 'MOVE_MULTI_ATTACK', 'MOVE_TERRAIN_PULSE']));

  const isDamaging = m => m.category !== 'status' && m.basePower > 1;
  function boostTable(mult, pick, note) {
    const moves = Object.values(MOVES_OUT).filter(m => isDamaging(m) && pick(m))
      .sort((a, b) => b.basePower - a.basePower || a.name.localeCompare(b.name))
      .map(m => ({id: m.id, name: m.name, type: m.type, category: m.category,
        bp: m.basePower, boosted: Math.round(m.basePower * mult)}));
    return {mult, note: note || '', moves};
  }
  const inList = arr => { const s = new Set(arr); return m => s.has(m.id); };
  const ATE_NOTE = 'Only moves that are Normal-type to begin with are converted and boosted; Hidden Power, Weather Ball, Natural Gift, Judgment, Techno Blast, Multi-Attack and Terrain Pulse are unaffected.';
  const ABILITY_BOOSTS = {
    292: boostTable(1.5, inList(SLICING_IDS)),                                              // Sharpness
    89:  boostTable(1.2, inList(PUNCHING_IDS)),                                             // Iron Fist
    173: boostTable(1.5, inList(BITING_IDS)),                                               // Strong Jaw
    178: boostTable(1.5, inList(PULSE_IDS)),                                                // Mega Launcher
    244: boostTable(1.3, inList(SOUND_IDS)),                                                // Punk Rock
    204: boostTable(1.2, inList(SOUND_IDS), 'These moves also become Water-type.'),         // Liquid Voice
    120: boostTable(1.2, m => RECKLESS_EFFECTS.has(moveEffectById[m.id])),                  // Reckless
    101: boostTable(1.5, m => m.basePower <= 60,                                            // Technician
      'Fixed-power moves only. Variable-power moves (Hidden Power, Low Kick, Return, …) and multi-hit moves also qualify whenever their effective per-hit power is 60 or less.'),
    125: boostTable(1.3, m => SHEER_FORCE_EFFECTS.has(moveEffectById[m.id]) || SHEER_FORCE_MOVES.has(m.id),  // Sheer Force
      'The move’s added effect is removed in exchange for the boost.'),
    181: boostTable(1.3, m => m.flags.includes('Contact')),                                 // Tough Claws
    184: boostTable(1.2, m => m.type === 'normal' && !ATE_EXCLUDE.has(m.id), ATE_NOTE),     // Aerilate
    182: boostTable(1.2, m => m.type === 'normal' && !ATE_EXCLUDE.has(m.id), ATE_NOTE),     // Pixilate
    174: boostTable(1.2, m => m.type === 'normal' && !ATE_EXCLUDE.has(m.id), ATE_NOTE),     // Refrigerate
    206: boostTable(1.2, m => m.type === 'normal' && !ATE_EXCLUDE.has(m.id), ATE_NOTE),     // Galvanize
    312: boostTable(1.2, m => m.type === 'normal' && !ATE_EXCLUDE.has(m.id), ATE_NOTE),     // Dragonize
    96:  boostTable(1.2, m => m.type === 'normal' && !ATE_EXCLUDE.has(m.id),                // Normalize
      'Every one of the Pokémon’s damaging moves is forced to Normal-type; moves that were already Normal-type get the same 20% boost.'),
  };

  /* ---- abilities.js ---- */
  const abDesc = textBank(722).map(s => s.replace(/\r/g, '').replace(/\\+n/g, ' ').trim());
  // Dex-only description rewrites, keyed by ability index (Corbin, 2026-09-03). The
  // in-game data/text/722.txt is deliberately terse (2-line DS box); these are the
  // fuller versions for the site. Two groups:
  //   (a) effect fixes — the ROM text still describes the pre-Electrum behaviour;
  //   (b) explicit numbers for boosts the vanilla text leaves vague.
  // 722.txt was updated for group (a) only (short form); group (b) lives here alone.
  const ABILITY_DESC_OVERRIDES = {
    // (a) effect fixes
    12:  "Prevents infatuation and Taunt, and blocks Intimidate.",
    35:  "On entering battle, lowers the foe’s Sp. Atk stat.",
    40:  "Prevents frostbite and blocks critical hits.",
    56:  "Deals 25% more damage to opposite-gender foes, 25% less to same-gender foes.",
    102: "Prevents status in sunny weather and blocks critical hits.",
    204: "Its sound-based moves become Water-type and gain 20% power.",
    312: "Normal-type moves become Dragon-type and gain 20% power.",
    313: "Immune to Ground-type moves. Raises its highest stat when it knocks out a Pokémon.",
    315: "This Pokémon always battles as if sunlight is active.",
    316: "Powers up the Pokémon’s Fire-type moves by 50%.",
    319: "Powers up the Pokémon’s Ice-type moves by 50% in snow.",
    320: "Water- and Ice-type moves against this Pokémon or its ally deal no damage; instead the attacker and its ally each take 20% of their max HP and have a separate 50% chance to be burned.",
    // (b) explicit boost figures
    3:   "Raises Speed by one stage at the end of each turn.",
    96:  "All the Pokémon’s moves become Normal-type and gain 20% power.",
    14:  "Boosts the Pokémon’s move accuracy by 30%.",
    18:  "Hit by a Fire move, it takes no damage and its Fire-type moves gain 50% power.",
    32:  "Doubles the chance of a move’s added effect.",
    33:  "Doubles the Pokémon’s Speed in rain.",
    34:  "Doubles the Pokémon’s Speed in sun.",
    37:  "Doubles the Pokémon’s Attack stat.",
    47:  "Halves damage taken from Fire- and Ice-type moves.",
    55:  "Raises Attack by 50%, but cuts physical accuracy to 80%.",
    62:  "Boosts Attack by 50% if the Pokémon has a status problem.",
    63:  "Boosts Defense by 50% if the Pokémon has a status problem.",
    65:  "Powers up Grass-type moves by 50% at 1/3 HP or less.",
    66:  "Powers up Fire-type moves by 50% at 1/3 HP or less.",
    67:  "Powers up Water-type moves by 50% at 1/3 HP or less.",
    68:  "Powers up Bug-type moves by 50% at 1/3 HP or less.",
    74:  "Doubles the Pokémon’s Attack stat.",
    79:  "Deals 25% more to same-gender foes, 25% less to opposite-gender foes.",
    85:  "Halves damage taken from Fire-type moves and burns.",
    89:  "Boosts the power of punching moves by 20%.",
    91:  "Same-type attack bonus becomes 2x instead of 1.5x.",
    94:  "In sun, boosts Sp. Atk by 50% but loses 1/8 max HP per turn.",
    95:  "Boosts Speed by 50% if the Pokémon has a status problem.",
    97:  "Critical hits deal 2.25x damage instead of 1.5x.",
    101: "Boosts moves of 60 base power or less by 50%.",
    110: "Doubles the damage of “not very effective” moves.",
    111: "Reduces supereffective damage taken by 25%.",
    // Electrum: reworked from a flat 50% Attack/Speed penalty for 5 turns into a ramp that
    // recovers over the following turns (see src/battle/other_battle_calculators.c CalcSpeed
    // + CalcBaseDamage.c). ROM text (722.txt) stays terse; this is the fuller site version.
    112: "Halves Attack and Speed on switch-in, recovering by 12.5% each turn until back to normal on turn 5.",
    116: "Reduces supereffective damage taken by 25%.",
    120: "Boosts moves that have recoil by 20%.",
    122: "In sun, raises the party’s Attack and Sp. Def by 50%.",
    125: "Drops added effects to raise move damage by 30%.",
    129: "Halves Attack and Sp. Atk when HP is half or less.",
    132: "Reduces damage taken by allies by 25%.",
    136: "Halves damage taken while HP is full.",
    137: "Boosts physical moves by 50% while poisoned.",
    138: "Boosts special moves by 50% while burned.",
    146: "Doubles the Pokémon’s Speed in a sandstorm.",
    148: "Boosts move power by 30% when the Pokémon moves last.",
    159: "In a sandstorm, boosts Rock-, Ground- and Steel-type moves by 30%.",
    173: "Boosts the power of biting moves by 50%.",
    174: "Normal-type moves become Ice-type and gain 20% power.",
    178: "Boosts aura and pulse moves by 50%.",
    179: "Boosts Defense by 50% on Grassy Terrain.",
    181: "Boosts contact moves by 30%.",
    182: "Normal-type moves become Fairy-type and gain 20% power.",
    184: "Normal-type moves become Flying-type and gain 20% power.",
    186: "Boosts every Pokémon’s Dark-type moves by 33%.",
    187: "Boosts every Pokémon’s Fairy-type moves by 33%.",
    200: "Boosts the Pokémon’s Steel-type moves by 50%.",
    202: "Doubles the Pokémon’s Speed in snow.",
    206: "Normal-type moves become Electric-type and gain 20% power.",
    217: "Boosts allies’ special moves by 30%.",
    218: "Halves contact damage, but doubles Fire-type damage taken.",
    231: "Halves damage taken while HP is full.",
    232: "Reduces supereffective damage taken by 25%.",
    233: "Boosts supereffective moves by 25%.",
    244: "Own sound moves gain 30%; sound moves taken are halved.",
    249: "Boosts the moves of nearby allies by 30%.",
    252: "Boosts allies’ Steel-type moves by 50%.",
    255: "Boosts Attack by 50%, but locks in the first move used.",
    262: "Boosts the Pokémon’s Electric-type moves by 30%.",
    263: "Boosts the Pokémon’s Dragon-type moves by 50%.",
    272: "Blocks status. Takes 33% less damage from Ghost-type moves.",
    276: "Boosts the Pokémon’s Rock-type moves by 50%.",
    281: "In sun or with Booster Energy, boosts its best stat by 30% (Speed by 50%).",
    282: "On Electric Terrain or with Booster Energy, boosts its best stat by 30% (Speed by 50%).",
    288: "Summons sun on entry. Raises Attack by 33% in sun.",
    289: "Sets Electric Terrain on entry. Raises Sp. Atk by 33% on it.",
    292: "Boosts the power of slicing moves by 50%.",
  };
  const ABIL_OUT = {};
  for (const [c, num] of Object.entries(abNum)) {
    const nm = abilityName(c);
    if (!nm) continue;
    const id = toID(nm);
    if (id in ABIL_OUT) continue;
    ABIL_OUT[id] = {num, id, name: nm, calcName: nm, desc: {battle: ABILITY_DESC_OVERRIDES[num] || abDesc[num] || '', overworld: ''}};
    if (ABILITY_BOOSTS[num] && ABILITY_BOOSTS[num].moves.length) ABIL_OUT[id].boost = ABILITY_BOOSTS[num];
  }
  writeDexGlobal('abilities.js', 'ABILITIES', ABIL_OUT);

  /* ---- items.js (names only; feeds evo-method / held-item links) ---- */
  // Electrum: "which items are actually searchable" allowlist. User's ask: the ROM's item.h has
  // thousands of key items / mail / medicine / apricorns / quest items with zero battle identity;
  // only surface items with real use-cases. Rather than inventing a new heuristic, this is the
  // Pokemon Showdown-canonical item list @smogon/calc already vendors (calc/src/data/items.ts,
  // the RBY->GSC->ADV->DPP->PK->BW->XY->SM->SS->SV chain) unioned with ELECTRUM_ITEMS.items (the
  // custom mega stones / hold-effect items from extractItems() below) -> ITEMS[9] in the compiled
  // calc, 622 entries, minus the 100 `TR00`-`TR99` gen-8 placeholders (Electrum has no TR mechanic;
  // TMs/HMs are handled separately below and always kept searchable regardless of this list).
  // Frozen as a static list (like SPECIES_NAME_OVERRIDES / ABILITY_DESC_OVERRIDES above) rather
  // than parsed live from the TS source, since it only changes once a Pokemon generation ships;
  // regenerate by reading `calc/dist/data/items.js` -> `ITEMS[9].filter(x => !/^TR\d\d$/.test(x))`
  // after any calc-side items.ts edit that should flow into dex search. Includes historical/retro
  // names (older gens' items, apostrophe-encoding variants) that harmlessly never match an
  // Electrum item name.
  const SHOWDOWN_ITEM_ALLOWLIST = new Set(["Ability Shield","Abomasite","Absolite","Absolite Z","Absorb Bulb","Adamant Crystal","Adamant Orb","Adrenaline Orb","Aerodactylite","Aggronite","Aguav Berry","Air Balloon","Alakazite","Aloraichium Z","Altarianite","Ampharosite","Amulet Coin","Apicot Berry","Armor Fossil","Aspear Berry","Assault Vest","Audinite","Auspicious Armor","Babiri Berry","Banettite","Barbaracite","Baxcalibrite","Beast Ball","Beedrillite","Belue Berry","Berry","Berry Juice","Berry Sweet","Berserk Gene","Big Nugget","Big Root","Binding Band","Bitter Berry","Black Belt","Black Glasses","Black Sludge","Blank Plate","Blastoisinite","Blazikenite","Blue Orb","Bluk Berry","Blunder Policy","Booster Energy","Bottle Cap","Bright Powder","Bug Gem","Bug Memory","Buginium Z","Burn Drive","Burnt Berry","Cameruptite","Cell Battery","Chandelurite","Charcoal","Charizardite X","Charizardite Y","Charti Berry","Cheri Berry","Cherish Ball","Chesnaughtite","Chesto Berry","Chilan Berry","Chill Drive","Chimechite","Chipped Pot","Choice Band","Choice Scarf","Choice Specs","Chople Berry","Claw Fossil","Cleanse Tag","Clear Amulet","Clefablite","Clover Sweet","Coba Berry","Colbur Berry","Cornerstone Mask","Cornn Berry","Cover Fossil","Covert Cloak","Crabominite","Cracked Pot","Crucibellite","Custap Berry","Damp Rock","Dark Gem","Dark Memory","Darkinium Z","Darkranite","Dawn Stone","Decidium Z","Deep Sea Scale","Deep Sea Tooth","Delphoxite","Destiny Knot","Diancite","Dive Ball","Dome Fossil","Douse Drive","Draco Plate","Dragalgite","Dragon Fang","Dragon Gem","Dragon Memory","Dragon Scale","Dragoninite","Dragonium Z","Drampanite","Dread Plate","Dream Ball","Dubious Disc","Durin Berry","Dusk Ball","Dusk Stone","Earth Plate","Eelektrossite","Eevium Z","Eject Button","Eject Pack","Electirizer","Electric Gem","Electric Memory","Electric Seed","Electrium Z","Emboarite","Enigma Berry","Everstone","Eviolite","Excadrite","Exp. Share","Expert Belt","Fairium Z","Fairy Feather","Fairy Gem","Fairy Memory","Falinksite","Fast Ball","Feraligite","Fighting Gem","Fighting Memory","Fightinium Z","Figy Berry","Fire Gem","Fire Memory","Fire Stone","Firium Z","Fist Plate","Flame Orb","Flame Plate","Float Stone","Floettite","Flower Sweet","Flying Gem","Flying Memory","Flyinium Z","Focus Band","Focus Sash","Fossilized Bird","Fossilized Dino","Fossilized Drake","Fossilized Fish","Friend Ball","Froslassite","Full Incense","Galarica Cuff","Galarica Wreath","Galladite","Ganlon Berry","Garchompite","Garchompite Z","Gardevoirite","Gengarite","Ghost Gem","Ghost Memory","Ghostium Z","Glalitite","Glimmoranite","Gold Berry","Gold Bottle Cap","Golisopite","Golurkite","Grass Gem","Grass Memory","Grassium Z","Grassy Seed","Great Ball","Greninjite","Grepa Berry","Grip Claw","Griseous Core","Griseous Orb","Ground Gem","Ground Memory","Groundium Z","Gyaradosite","Haban Berry","Hard Stone","Hawluchanite","Heal Ball","Hearthflame Mask","Heat Rock","Heatranite","Heavy Ball","Heavy-Duty Boots","Helix Fossil","Heracronite","Hondew Berry","Houndoominite","Hyper Aspear Berry","Hyper Babiri Berry","Hyper Charti Berry","Hyper Cheri Berry","Hyper Chesto Berry","Hyper Chilan Berry","Hyper Chople Berry","Hyper Coba Berry","Hyper Colbur Berry","Hyper Haban Berry","Hyper Kasib Berry","Hyper Kebia Berry","Hyper Lum Berry","Hyper Occa Berry","Hyper Oran Berry","Hyper Passho Berry","Hyper Payapa Berry","Hyper Pecha Berry","Hyper Persim Berry","Hyper Rawst Berry","Hyper Rindo Berry","Hyper Roseli Berry","Hyper Shuca Berry","Hyper Sitrus Berry","Hyper Tanga Berry","Hyper Wacan Berry","Hyper Yache Berry","Iapapa Berry","Ice Berry","Ice Gem","Ice Memory","Ice Stone","Icicle Plate","Icium Z","Icy Rock","Incinium Z","Insect Plate","Iron Ball","Iron Plate","Jaboca Berry","Jaw Fossil","Kangaskhanite","Kasib Berry","Kebia Berry","Kee Berry","Kelpsy Berry","King's Rock","King’s Rock","Kommonium Z","Lagging Tail","Lansat Berry","Latiasite","Latiosite","Lax Incense","Leaf Stone","Leek","Leftovers","Leppa Berry","Level Ball","Liechi Berry","Life Orb","Light Ball","Light Clay","Loaded Dice","Lopunnite","Love Ball","Love Sweet","Lucarionite","Lucarionite Z","Luck Incense","Lucky Egg","Lucky Punch","Lum Berry","Luminous Moss","Lunalium Z","Lure Ball","Lustrous Globe","Lustrous Orb","Luxury Ball","Lycanium Z","Macho Brace","Magearnite","Magmarizer","Magnet","Mago Berry","Magost Berry","Mail","Malamarite","Malicious Armor","Manectite","Maranga Berry","Marshadium Z","Master Ball","Masterpiece Teacup","Mawilite","Meadow Plate","Medichamite","Meganiumite","Mental Herb","Meowsticite","Metagrossite","Metal Alloy","Metal Coat","Metal Powder","Metronome","Mewnium Z","Mewtwonite X","Mewtwonite Y","Micle Berry","Mimikium Z","Mind Plate","Mint Berry","Miracle Berry","Miracle Seed","Mirror Herb","Misty Seed","Moon Ball","Moon Stone","Muscle Band","Mystery Berry","Mystic Water","Nanab Berry","Nest Ball","Net Ball","Never-Melt Ice","Nomel Berry","Normal Gem","Normalium Z","Occa Berry","Odd Incense","Odd Keystone","Old Amber","Oran Berry","Oval Stone","PRZ Cure Berry","PSN Cure Berry","Pamtre Berry","Park Ball","Passho Berry","Payapa Berry","Pecha Berry","Persim Berry","Petaya Berry","Pidgeotite","Pikanium Z","Pikashunium Z","Pinap Berry","Pink Bow","Pinsirite","Pixie Plate","Plume Fossil","Poison Barb","Poison Gem","Poison Memory","Poisonium Z","Poke Ball","Polkadot Bow","Pomeg Berry","Power Anklet","Power Band","Power Belt","Power Bracer","Power Herb","Power Lens","Power Weight","Premier Ball","Primarium Z","Prism Scale","Protective Pads","Protector","Psychic Gem","Psychic Memory","Psychic Seed","Psychium Z","Punching Glove","Pure Incense","Pyroarite","Qualot Berry","Quick Ball","Quick Claw","Quick Powder","Rabuta Berry","Raichunite X","Raichunite Y","Rare Bone","Rawst Berry","Razor Claw","Razor Fang","Razz Berry","Reaper Cloth","Red Card","Red Orb","Repeat Ball","Ribbon Sweet","Rindo Berry","Ring Target","Rock Gem","Rock Incense","Rock Memory","Rockium Z","Rocky Helmet","Room Service","Root Fossil","Rose Incense","Roseli Berry","Rowap Berry","Rusted Shield","Rusted Sword","Sablenite","Sachet","Safari Ball","Safety Goggles","Sail Fossil","Salac Berry","Salamencite","Sceptilite","Scizorite","Scolipite","Scope Lens","Scovillainite","Scraftinite","Sea Incense","Sharp Beak","Sharpedonite","Shed Shell","Shell Bell","Shiny Stone","Shock Drive","Shuca Berry","Silk Scarf","Silver Powder","Sitrus Berry","Skarmorite","Skull Fossil","Sky Plate","Slowbronite","Smoke Ball","Smooth Rock","Snorlium Z","Snowball","Soft Sand","Solganium Z","Soothe Bell","Soul Dew","Spell Tag","Spelon Berry","Splash Plate","Spooky Plate","Sport Ball","Star Sweet","Staraptite","Starf Berry","Starminite","Steel Gem","Steel Memory","Steelium Z","Steelixite","Sticky Barb","Stone Plate","Strange Ball","Strawberry Sweet","Sun Stone","Swampertite","Sweet Apple","Syrupy Apple","Tamato Berry","Tanga Berry","Tapunium Z","Tart Apple","Tatsugirinite","Teal Mask","Terrain Extender","Thick Club","Throat Spray","Thunder Stone","Timer Ball","Toxic Orb","Toxic Plate","Twisted Spoon","Tyranitarite","Ultra Ball","Ultranecrozium Z","Unremarkable Teacup","Up-Grade","Upgrade","Utility Umbrella","Venusaurite","Victreebelite","Vile Vial","Wacan Berry","Water Gem","Water Memory","Water Stone","Waterium Z","Watmel Berry","Wave Incense","Weakness Policy","Wellspring Mask","Wepear Berry","Whipped Dream","White Herb","Wide Lens","Wiki Berry","Wise Glasses","Yache Berry","Zap Plate","Zeraorite","Zoom Lens","Zygardite"]);
  // Electrum: user call - drop Hyper Berries (doubled-threshold berry variants) and Z-items
  // (real Z-Crystals + the "-ite Z" mega-stone variants) from search even though they're on the
  // allowlist above; Z-moves themselves are already excluded from the dex move list as unused.
  const ITEM_SEARCH_DENYLIST = nm => /^Hyper /.test(nm) || / Z$/.test(nm);

  // Item descriptions: mirror src/item.c GetItemDescIntoString()/ITEM_GENERATION()/
  // ITEM_MSG_OFFSET() exactly - 7 contiguous item-id ranges, each backed by one flat text bank
  // (same shape as the ability-desc bank 722, just split across 7 banks instead of 1). Bucket
  // boundaries + bank numbers are hardcoded from include/constants/item.h since they're part of
  // the engine's own message-file layout, not something that moves.
  const itConstForDesc = numericDefines('include/constants/item.h', 'ITEM_');
  const ITEM_DESC_BUCKETS = [
    [itConstForDesc.ITEM_ENIGMA_STONE, 830],
    [itConstForDesc.ITEM_REVEAL_GLASS, 834],
    [itConstForDesc.ITEM_EON_FLUTE, 838],
    [itConstForDesc.ITEM_UNKNOWN_1073, 842],
    [itConstForDesc.ITEM_LEGEND_PLATE, 846],
    [itConstForDesc.ITEM_CANARI_BREAD, 850],
  ];
  const ITEM_DESC_BANKS = {}; // bank number -> array of raw lines, loaded lazily
  const bank = n => (ITEM_DESC_BANKS[n] ||= textBank(n));
  const cleanItemDesc = s => (s || '').replace(/\r/g, '').replace(/\\+n/g, ' ').trim();
  function itemDescByNum(num) {
    if (num == null) return '';
    let prevBound = -1;
    for (const [bound, bankNum] of ITEM_DESC_BUCKETS) {
      if (num <= bound) return cleanItemDesc(bank(bankNum)[num - (prevBound + 1)]);
      prevBound = bound;
    }
    return cleanItemDesc(bank(221)[num - (prevBound + 1)]); // CUSTOM bank
  }

  const ITEMS_OUT = {};
  for (const [key, nm] of Object.entries(itemName)) {
    const id = toID(nm);
    if (!id || id in ITEMS_OUT) continue;
    const num = itConstForDesc[key];
    ITEMS_OUT[id] = {num: num || 0, id, name: nm, calcName: nm, desc: itemDescByNum(num), search: SHOWDOWN_ITEM_ALLOWLIST.has(nm) && !ITEM_SEARCH_DENYLIST(nm)};
  }
  // Tag each TM/HM pseudo-item with the move it teaches so the item panel shows it and
  // the move panel's "Machine:" line + species learnset TM rows resolve to a real entry.
  // TM/HM stay searchable regardless of the allowlist above (PS doesn't model them as items at
  // all, but they're clearly a "common item with a use-case" here, and already have a real name).
  {
    const moveByMachine = {};
    for (const m of Object.values(MOVES_OUT)) if (m.machine) moveByMachine[m.machine] = m.id;
    for (const [id, it] of Object.entries(ITEMS_OUT)) {
      const mm = /^tm0*(\d+)$/.exec(id) || /^hm0*(\d+)$/.exec(id);
      if (!mm) continue;
      const n = id[0] === 'h' ? -(+mm[1]) : +mm[1];
      const mv = moveByMachine[n];
      if (mv && MOVES_OUT[mv]) { it.move = mv; it.name = `${it.name} (${MOVES_OUT[mv].name})`; it.calcName = it.name; it.search = true; }
    }
  }
  writeDexGlobal('items.js', 'ITEMS', ITEMS_OUT);
  console.log(`items: ${Object.keys(ITEMS_OUT).length} total, ${Object.values(ITEMS_OUT).filter(i => i.search).length} searchable`);

  /* ---- encounter_methods.js ---- */
  writeDexGlobal('encounter_methods.js', 'ENCOUNTER_METHODS', {
    grass: {id: 'grass', name: 'Grass'}, cave: {id: 'cave', name: 'Cave'},
    surf: {id: 'surf', name: 'Surfing'}, superrod: {id: 'superrod', name: 'Super Rod'},
    oldrod: {id: 'oldrod', name: 'Old Rod'}, goodrod: {id: 'goodrod', name: 'Good Rod'},
    rocksmash: {id: 'rocksmash', name: 'Rock Smash'},
    headbutt: {id: 'headbutt', name: 'Headbutt Tree'},
    headbuttrare: {id: 'headbuttrare', name: 'Headbutt Tree (Rare)'},
    gift: {id: 'gift', name: 'Gift'}, trade: {id: 'trade', name: 'Trade'}, egg: {id: 'egg', name: 'Egg'},
    fossil: {id: 'fossil', name: 'Fossil'}, special: {id: 'special', name: 'Special'},
    swarm: {id: 'swarm', name: 'Swarm'},
  });

  /* ---- locations.js ---- */
  const resolveSpecies = tok => {
    const m = String(tok).match(/MON_WITH_FORM\(\s*(SPECIES_[A-Z0-9_]+)\s*,\s*(\d+)\s*\)/);
    if (m) {
      const fc = (FORM_BY_BASE_AND_INDEX[m[1]] || [])[+m[2] - 1];
      return (fc && SPECIES_CONST_TO_CALCKEY[fc]) || SPECIES_CONST_TO_NAME[m[1]] || null;
    }
    return SPECIES_CONST_TO_CALCKEY[tok] || SPECIES_CONST_TO_NAME[tok] || null;
  };
  // split on top-level commas only (keeps `MON_WITH_FORM(SPECIES_X, 1)` intact)
  const splitTop = s => {
    const out = []; let depth = 0, cur = '';
    for (const ch of String(s || '').replace(/\/\/[^\n]*/g, '')) {
      if (ch === '(' || ch === '{') depth++;
      else if (ch === ')' || ch === '}') depth--;
      if (ch === ',' && depth === 0) { if (cur.trim()) out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  };
  // calc name -> dex species id, remapping a deleted cosmetic form (Flabébé-Blue-Flower,
  // ...) to its base species; returns '' if nothing in the curated dex matches.
  const encSid = nm => {
    let sid = dexId(nm);   // dexId (not toID) so Nidoran ♀/♂ match the dex species keys
    if (!SPECIES_OUT[sid]) sid = dexId(String(nm).split('-')[0]);
    return SPECIES_OUT[sid] ? sid : '';
  };
  const addEnc = (arr, tok, chance, min, max, method) => {
    if (tok === 'SPECIES_NONE') return;
    const nm = resolveSpecies(tok);
    if (!nm) return;
    const sid = encSid(nm);
    if (!sid) return;
    const ex = arr.find(e => e.species === sid && e.method === method);
    if (ex) { ex.chance += chance; ex.minLevel = Math.min(ex.minLevel, min); ex.maxLevel = Math.max(ex.maxLevel, max); }
    else arr.push({species: sid, chance, minLevel: min, maxLevel: max, method});
  };
  // "{ min, max, species }" slots (surf / rock smash / rod)
  const slotMMS = inner => [...String(inner || '').matchAll(
    /\{\s*(\d+)\s*,\s*(\d+)\s*,\s*((?:MON_WITH_FORM\([^)]*\)|SPECIES_[A-Z0-9_]+))\s*\}/g)]
    .map(m => ({min: +m[1], max: +m[2], species: m[3].trim()}));
  // "{ species, min, max }" slots (headbutt)
  const slotSMM = inner => [...String(inner || '').matchAll(
    /\{\s*((?:MON_WITH_FORM\([^)]*\)|SPECIES_[A-Z0-9_]+))\s*,\s*(\d+)\s*,\s*(\d+)\s*\}/g)]
    .map(m => ({species: m[1].trim(), min: +m[2], max: +m[3]}));

  const encAreaName = sym => {
    let s = sym.replace(/^ENCDATA_/, '').replace(/^[A-Za-z]?\d+[A-Za-z]*\d*_/, '');
    s = s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
    s = s.replace(/\bB(\d+)f\b/gi, 'B$1F').replace(/\b(\d+)f\b/gi, '$1F').replace(/\bRf\b/g, 'RF');
    return LOCATION_NAME_OVERRIDES[sym] || s;
  };
  const hbFieldName = f => {
    let m = f.match(/^route(\d+)$/);
    if (m) return `Route ${m[1]}`;
    let s = f.replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/(\d)([A-Za-z])/g, '$1 $2')
      .replace(/\b\w/g, c => c.toUpperCase())
      .replace(/\bB (\d+) F\b/g, 'B$1F').replace(/\b(\d+) F\b/g, '$1F');
    return HB_LOCATION_OVERRIDES[f] || s;
  };

  const LOC_OUT = {};
  // `order` = creation sequence. data/Encounters.c is written in in-game area order, which is
  // essentially the campaign progression (New Bark -> Route 29 -> Cherrygrove -> ...), so the
  // Locations list defaults to that. Headbutt-only spots (added after the encounter loop)
  // sort to the end. A future hand-curated order list could remap this.
  let locSeq = 0;
  const getLoc = (id, name) => (LOC_OUT[id] ||= {id, name, order: locSeq++, coords: [], sublocations: [], desc: '', search: true, encounters: []});
  let tdWarn = 0;

  for (const {key, body} of entries(read('data/Encounters.c'), 'ENCDATA_')) {
    if (LOCATION_SKIP.has(key)) continue;
    const rWalk = +scalar(body, 'rateWalk') || 0, rSurf = +scalar(body, 'rateSurf') || 0;
    const rRS = +scalar(body, 'rateRockSmash') || 0, rSR = +scalar(body, 'rateSuperRod') || 0;
    if (!(rWalk || rSurf || rRS || rSR)) continue;
    const encs = [];
    if (rWalk) {
      const land = braceField(body, 'landSlots') ?? '';
      const levels = splitTop(braceField(land, 'levels')).map(Number);
      const day = splitTop(braceField(land, 'speciesDay'));
      const mor = JSON.stringify(splitTop(braceField(land, 'speciesMorning')));
      const nig = JSON.stringify(splitTop(braceField(land, 'speciesNight')));
      if (mor !== JSON.stringify(day) || nig !== JSON.stringify(day)) tdWarn++;
      for (let i = 0; i < 12; i++) if (day[i] && day[i] !== 'SPECIES_NONE')
        addEnc(encs, day[i], LAND_RATES[i], levels[i] || 0, levels[i] || 0, 'grass');
    }
    if (rSurf) slotMMS(braceField(body, 'surfSlots')).forEach((s, i) => addEnc(encs, s.species, SURF_RATES[i], s.min, s.max, 'surf'));
    if (rRS) slotMMS(braceField(body, 'rockSmashSlots')).forEach((s, i) => addEnc(encs, s.species, RS_RATES[i], s.min, s.max, 'rocksmash'));
    if (rSR) slotMMS(braceField(body, 'superRodSlots')).forEach((s, i) => addEnc(encs, s.species, ROD_RATES[i], s.min, s.max, 'superrod'));
    if (!encs.length) continue;
    const name = encAreaName(key);
    getLoc(toID(name), name).encounters.push(...encs);
  }

  // Headbutt: one `HeadbuttArchiveData __data = { .field = { ... }, ... }`.
  {
    const hb = readMaybe('data/Headbutt.c');
    const META = new Set(['everywhere', 'nothing', 'unionRoom', 'ug', 'direct2', 'direct4']);
    const di = hb.indexOf('__data =');
    if (di >= 0) {
      const open = hb.indexOf('{', di);
      let depth = 1, j = open + 1;
      for (; j < hb.length && depth; j++) { if (hb[j] === '{') depth++; else if (hb[j] === '}') depth--; }
      const dataBody = hb.slice(open + 1, j - 1);
      const re = /\.(\w+)\s*=\s*\{/g;
      let m;
      while ((m = re.exec(dataBody))) {
        const field = m[1];
        let d2 = 1, k = re.lastIndex;
        for (; k < dataBody.length && d2; k++) { if (dataBody[k] === '{') d2++; else if (dataBody[k] === '}') d2--; }
        const fb = dataBody.slice(re.lastIndex, k - 1);
        re.lastIndex = k;
        if (META.has(field)) continue;
        const normal = slotSMM(braceField(fb, 'normalSlots'));
        const special = slotSMM(braceField(fb, 'specialSlots'));
        if (!normal.some(s => s.species !== 'SPECIES_NONE') && !special.some(s => s.species !== 'SPECIES_NONE')) continue;
        const name = hbFieldName(field);
        const loc = getLoc(toID(name), name);
        // normalSlots holds 12 entries but the slot roll only returns 0-5; the 6-11 half is a
        // parallel set the (un-decompiled) overlay switches on. Use 0-5, then append any 6-11
        // species not already present so genuinely-different variants still show.
        normal.slice(0, 6).forEach((s, i) => addEnc(loc.encounters, s.species, HB_RATES[i], s.min, s.max, 'headbutt'));
        normal.slice(6, 12).forEach((s) => {
          if (s.species === 'SPECIES_NONE') return;
          const rnm = resolveSpecies(s.species);
          const sid = rnm && encSid(rnm);
          const ex = sid && loc.encounters.find(e => e.species === sid && e.method === 'headbutt');
          if (ex) { ex.minLevel = Math.min(ex.minLevel, s.min); ex.maxLevel = Math.max(ex.maxLevel, s.max); }
          else addEnc(loc.encounters, s.species, 0, s.min, s.max, 'headbutt');
        });
        special.forEach((s, i) => addEnc(loc.encounters, s.species, HB_RATES[i] || 1, s.min, s.max, 'headbuttrare'));
      }
    }
  }
  // Manual gift-only "location": the Violet City Mart counter lets the player pick one
  // of these baby/starter Pokemon (equal odds). Not a wild encounter, so it has no
  // ENCDATA_ entry. Ordered right after Ruins of Alph.
  {
    const giftMons = ['togepi', 'mimejr', 'munchlax', 'riolu', 'sprigatito',
                      'litten', 'treecko', 'piplup', 'chimchar', 'quaxly'];
    const anchor = LOC_OUT['ruinsofalph'];
    LOC_OUT['violetcitymart'] = {
      id: 'violetcitymart', name: 'Violet City Mart',
      order: (anchor ? anchor.order : 9) + 0.5,
      coords: [], sublocations: [], desc: '', search: true,
      encounters: giftMons.filter(m => SPECIES_OUT[m])
        .map(m => ({species: m, chance: 10, minLevel: 10, maxLevel: 10, method: 'gift'})),
    };
  }

  // Manual gift-only "location": the starter choice at the very beginning of the game,
  // before the player even reaches New Bark Town. Not a wild encounter, so it has no
  // ENCDATA_ entry.
  {
    const starterMons = ['chikorita', 'fennekin', 'mudkip'];
    const anchor = LOC_OUT['newbarktown'];
    LOC_OUT['starters'] = {
      id: 'starters', name: 'Starters',
      order: (anchor ? anchor.order : 0) - 1,
      coords: [], sublocations: [], desc: '', search: true,
      // No chance% shown -- picking a starter is the player's choice, not a random encounter.
      encounters: starterMons.filter(m => SPECIES_OUT[m])
        .map(m => ({species: m, chance: 0, minLevel: 5, maxLevel: 5, method: 'gift'})),
    };
  }

  // Hand-curated order for the Azalea area: after Route 33 comes Azalea Town, then Ilex Forest,
  // then the two Slowpoke Well encounter floors. The default creation sequence put Slowpoke Well
  // and Ilex Forest right after Route 33 and sorted Azalea Town (headbutt-only) to the very end.
  {
    const after33 = ['azaleatown', 'ilexforest', 'slowpokewell1f', 'slowpokewellb2f'];
    const base = LOC_OUT['route33'] ? LOC_OUT['route33'].order : 13;
    after33.forEach((id, i) => { if (LOC_OUT[id]) LOC_OUT[id].order = base + (i + 1) / 10; });
  }

  writeDexGlobal('locations.js', 'LOCATIONS', LOC_OUT);

  console.log(`dex: ${Object.keys(SPECIES_OUT).length - 1} species, ${Object.keys(MOVES_OUT).length} moves, ` +
    `${Object.keys(ABIL_OUT).length} abilities, ${Object.keys(ITEMS_OUT).length} items, ${Object.keys(LOC_OUT).length} locations` +
    (tdWarn ? `  (${tdWarn} areas have time-of-day-varying land slots; used Day)` : ''));
}

/* --------------------------------- io ---------------------------------- */

// Emit browser-global .js under src/js/data/ :  const NAME = { ...one key per line... };
function writeJsGlobals(file, globals) {
  const chunks = Object.entries(globals).map(([name, obj]) => {
    if (Array.isArray(obj)) {
      return `const ${name} = [\n` + obj.map(v => `  ${JSON.stringify(v)}`).join(',\n') + '\n];';
    }
    const keys = Object.keys(obj);
    const body = keys.map((k, i) =>
      `  ${JSON.stringify(k)}: ${JSON.stringify(obj[k])}${i < keys.length - 1 ? ',' : ''}`).join('\n');
    return `const ${name} = {\n${body}\n};`;
  });
  fs.writeFileSync(
    path.join(UI_DATA_OUT, file),
    `/* GENERATED by import/electrum/extract.mjs - do not edit by hand. */\n` + chunks.join('\n\n') + '\n'
  );
}

// Emit a generated `.ts` module: `export const <name>: <type> = { ...one line per key... };`
// (loaded as its own <script> by the browser bundle, like calc/src/data/dex/*.ts.)
function writeTs(file, name, obj, typeAnn, typeImport) {
  const keys = Object.keys(obj);
  const body = keys.map((k, i) =>
    `  ${JSON.stringify(k)}: ${JSON.stringify(obj[k])}${i < keys.length - 1 ? ',' : ''}`).join('\n');
  const header = typeImport ? `${typeImport}\n\n` : '';
  fs.writeFileSync(
    path.join(CALC_DATA_OUT, file),
    `/* GENERATED by import/electrum/extract.mjs - do not edit by hand. */\n` +
    `${header}export const ${name}: ${typeAnn} = {\n${body}\n};\n`
  );
}

/* --------------------------------- main -------------------------------- */

// Hand-made sprites that the hg-engine dump can't provide (gen 1-4 battle formes with no
// Species.c row, etc.). Mirror src/img/dex/ under import/electrum/sprite_overrides/ and
// they get copied last, winning over anything the extractor generated.
function applySpriteOverrides() {
  const root = path.resolve(HERE, 'sprite_overrides');
  if (!fs.existsSync(root)) return;
  const dst = path.resolve(HERE, '../../src/img/dex');
  let n = 0;
  const walk = rel => {
    for (const e of fs.readdirSync(path.join(root, rel), {withFileTypes: true})) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) { walk(r); continue; }
      const to = path.join(dst, r);
      fs.mkdirSync(path.dirname(to), {recursive: true});
      fs.copyFileSync(path.join(root, r), to);
      n++;
    }
  };
  walk('');
  console.log(`sprite overrides: ${n} files copied over src/img/dex/`);
}

// NARC a/0/9/0 -> src/js/data/dex/sprite_anim.js  (per-animId transform bytecode; the
// browser VM in src/js/dex-sprite-vm.js runs SPRITE_ANIM_PROGRAMS[species.animId]).
function extractSpriteAnimPrograms() {
  const candidates = [path.join(SRC, 'base', 'root', 'a', '0', '9', '0'),
    path.resolve(HERE, 'anim', 'a_0_9_0.narc')];
  const file = candidates.find(f => fs.existsSync(f));
  if (!file) { console.log('sprite anim: a/0/9/0 not found - skipped'); return; }
  const d = fs.readFileSync(file);
  if (d.toString('ascii', 0, 4) !== 'NARC' || d.toString('ascii', 0x10, 0x14) !== 'BTAF') {
    console.log('sprite anim: not a NARC - skipped'); return;
  }
  const btafSize = d.readUInt32LE(0x14), count = d.readUInt32LE(0x18);
  const fat = [];
  for (let i = 0, o = 0x1c; i < count; i++, o += 8) fat.push([d.readUInt32LE(o), d.readUInt32LE(o + 4)]);
  const btnfOff = 0x10 + btafSize, btnfSize = d.readUInt32LE(btnfOff + 4);
  const data0 = btnfOff + btnfSize + 8;   // past GMIF header
  const progs = fat.map(([s, e]) => {
    const words = [];
    for (let i = s; i + 4 <= e; i += 4) words.push(d.readUInt32LE(data0 + i));
    return words;
  });
  fs.mkdirSync(DEX_OUT, {recursive: true});
  fs.writeFileSync(path.join(DEX_OUT, 'sprite_anim.js'),
    `/* GENERATED by import/electrum/extract.mjs - do not edit by hand. */\n` +
    `const SPRITE_ANIM_PROGRAMS = ${JSON.stringify(progs)};\n`);
  console.log(`sprite anim: ${progs.length} programs -> src/js/data/dex/sprite_anim.js  (from ${path.basename(file)})`);
}

extractSpecies();
extractMoves();
extractAbilities();
extractItems();
extractTrainers();
extractSprites();
extractItemSprites();
extractSaveMaps();
extractDex();
extractSpriteAnimPrograms();
applySpriteOverrides();
console.log(`Wrote to ${CALC_DATA_OUT}  and  ${UI_DATA_OUT}`);
