# Trainer splits — battle-order data

Versioned backup of the Electrum trainer battle-order design data, and the
source for the damage calculator's trainer set-dropdown ordering and grouping.

- **Origin:** exported from the *Electrum Trainer Battles* Google Sheet, one CSV
  per gym-leader split.
- **Authority:** this data defines **order, grouping, and identity only**. The
  actual battle sets (IVs, EVs, exact move order, ability slot, ball) come from
  `data/Trainers.c` in the hg-engine repo. The importer matches the two and
  reports any disagreement.
- **Refresh:** re-download each split tab (`File → Download → CSV`), or publish
  the tabs to the web as CSV and point the importer at those URLs.

## Manifest

`splits.txt` lists the splits in game-progression order. Global battle order =
manifest line order, then row order within each CSV. See that file for the
`unordered` / `absent` flags (used for open-world Kanto and not-yet-exported
splits).

## CSV format

Each file is a **transposed** layout: one trainer is a vertical block, not a row.
Column A carries the row label; columns B–G are up to six Pokémon, positionally
aligned across every row of the block. (The sheet's 7th column is the trainer
class sprite and drops out of the export.)

```
,Route 30,,,,,                     ← area header
Name,Youngster Joey,,,,,           ← trainer — col B is the display string
Pokémon,,,,,,
,Rattata,Wooloo,Fletchling,,,      ← species (row after "Pokémon")
Level,5 ,6 ,6 ,,,                  ← one value per mon (note trailing spaces)
Held Item,,,,,,
Ability,Guts,Fluffy,Big Pecks,,,
Nature,Quirky,Bashful,Serious,,,
Status,,Asleep,,,,                 ← pre-set status, per mon (often blank)
Moves,Tackle,Tackle,Ember,,,       ← move 1
,Quick Attack,Double Kick,Wing Attack,,,   ← move 2
,Bite,Defense Curl,Quick Attack,,,          ← move 3
```

### Row rules

| Column A | Meaning |
| --- | --- |
| `Name` | starts a new trainer; column B is the display string |
| `Pokémon` | the **next** row (column A empty) holds the species names |
| `Level`, `Held Item`, `Ability`, `Nature`, `Status` | one value per mon, columns B… |
| `Moves` | move 1 per mon; up to 3 following rows (column A empty) are moves 2–4 |
| empty / `*`, with column B a place name, followed by a `Name` row | **area header** — applies to every trainer below it until the next area header |
| all cells empty | separator — ignore |

- **Trainer boundary is the next `Name` row.** Blank separator rows appear
  inconsistently between trainers (present in some splits, absent in others) —
  do not rely on them.
- **Split comes from the filename** (`… - Falkner Split.csv` → `falkner`), not
  from the CSV body.

### Name-string tags

The trainer display string may carry annotations; strip them for matching and
keep them as metadata:

| Tag | Meaning |
| --- | --- |
| `[BOSS]` | gym leader / sage elder / notable fight |
| `[CHOSE FENNEKIN\|MUDKIP\|CHIKORITA]` | rival variant — maps to a distinct `Trainers.c` entry per player starter |
| `(Double)` / `(Double Battle)` | battle format is doubles |

The leading class is part of the string too: `Youngster Joey` → class
`Youngster`, name `Joey`.

## Normalization the importer must do

- Trim whitespace on every cell (`"5 "`, `"6 "` …).
- Names are matched case-insensitively with hyphens and spaces treated as
  equivalent: `Sand-Attack` ≡ `Sand Attack`, `Double-Edge`, `U-turn` ≡ `U-Turn`.
- **Regional forms** as prefixes: `Alolan X`, `Galarian X`, `Hisuian X`,
  `Paldean X` → base species + form.
- **Other forms**: `Mega X`, `Mega X Z`, hyphenated suffixes (`Deoxys-Speed`,
  `Urshifu Rapid-Strike`) → a form-alias table.
- `HP <Type>` in a move slot = Hidden Power, with that type recorded.
- New-gen species appear by plain name (`Wooloo`, `Great Tusk`, `Scream Tail`,
  `Iron Moth` …) — match against `Species.c` `.name`.

## How the importer consumes this

1. Parse each CSV in `splits.txt` order into trainer records
   (display string, area, team: species/level/ability/nature/item/moves/status).
2. Match each record to a `data/Trainers.c` entry — first on class + name, then
   disambiguate on **team fingerprint** (species + levels), which is unique even
   where class + name repeats (route filler, Sages, Bird Keepers).
3. Emit the calc set from `Trainers.c` (authoritative). Use the CSV only for the
   global order, the split/area grouping, the display label, and a drift check.
4. Report: CSV trainers with no ROM match, ROM trainers in no CSV, and any
   stat/move disagreement between sheet and ROM.

Native `<select>` / `<optgroup>` nests one level — group by split and prefix each
entry with its area (`Route 30 · Youngster Joey`), unless the calc UI has a
richer dropdown.
