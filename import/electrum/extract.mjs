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

// data/Evolutions.c -> Set of SPECIES_* consts that still have a real evolution.
// The calc keys Eviolite off species.nfe, so without this every mon reads as fully evolved.
function nfeSpeciesSet() {
  const set = new Set();
  const text = readMaybe('data/Evolutions.c');
  if (!text) return set;
  const evo = /\{\s*(EVO_[A-Z0-9_]+)\s*,\s*[^,{}]*,\s*(SPECIES_[A-Z0-9_]+)\s*\}/g;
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
    const name = scalar(braceField(body, 'textData') ?? '', 'name');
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
    if (a === 'Status')    { continue; }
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
          return s;
        });
        const isDoublesFmt = /\(doubles?\b/i.test(t.rawLabel);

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
  let copied = 0, keyed = 0, fronts = 0, frontsKeyed = 0, frontsFemale = 0;
  const unmapped = [];
  for (const folder of fs.readdirSync(dir)) {
    const src = path.join(dir, folder, 'icon.png');
    if (!fs.existsSync(src)) continue;
    const key = SPECIES_CONST_TO_CALCKEY['SPECIES_' + folder.toUpperCase()];
    if (!key) { unmapped.push(folder); continue; }
    const dest = path.join(ICON_OUT, `${toID(key)}.png`);
    fs.copyFileSync(src, dest);
    if (pngKeyIndex0Transparent(dest)) keyed++;
    copied++;

    const front = path.join(dir, folder, 'male', 'front.png');
    if (fs.existsSync(front)) {
      const fdest = path.join(LARGE_OUT, `${toID(key)}.png`);
      fs.copyFileSync(front, fdest);
      if (pngKeyIndex0Transparent(fdest)) frontsKeyed++;
      fronts++;

      // Gender-dimorphic species: hg-engine ships female/front.png in every folder,
      // but it's a byte copy of the male one for the ~1100 non-dimorphic mons (and a
      // 0-byte stub for a handful, e.g. Meowstic). Only emit <id>-f.png when it's a
      // real, distinct file; box-controls falls back to <id>.png otherwise.
      const frontF = path.join(dir, folder, 'female', 'front.png');
      if (fs.existsSync(frontF)) {
        const fBuf = fs.readFileSync(frontF);
        if (fBuf.length > 100 && !fBuf.equals(fs.readFileSync(front))) {
          fs.writeFileSync(path.join(LARGE_OUT, `${toID(key)}-f.png`), fBuf);
          frontsFemale++;
        }
      }
    }
  }
  console.log(`sprites: ${copied} party icons -> src/img/dex/icon/species/  (${keyed} keyed transparent)`);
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
  const spConst = numericDefines('include/constants/species.h', 'SPECIES_'); // {SPECIES_X: id}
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

extractSpecies();
extractMoves();
extractAbilities();
extractItems();
extractTrainers();
extractSprites();
extractItemSprites();
extractSaveMaps();
console.log(`Wrote to ${CALC_DATA_OUT}  and  ${UI_DATA_OUT}`);
