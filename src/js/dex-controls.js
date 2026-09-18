LAST_DEX_ENTRY = "";

// Electrum: the in-calc dupe-clause tracker reads directly from the live save-resync data
// (localStorage.customsets -- the same store save-import and box-editing already use) instead
// of the old manual Settings > #dupes textarea. Dupe status is family-based: owning ANY member
// of a species' evolution family (found by climbing .prevo to the family root) counts as having
// "used up" every member of that family, everywhere it's encounterable.
function getDupeFamilyRoots() {
	var customSets = {};
	try { customSets = JSON.parse(localStorage.customsets || "{}"); } catch (e) { customSets = {}; }
	var roots = {};
	for (var pokemonName in customSets) {
		var owned = SPECIES[toID(pokemonName)];
		if (!owned) continue;
		for (var setName in customSets[pokemonName]) {
			var set = customSets[pokemonName][setName];
			// Only a real resynced mon carries a .data.id (a PID + IV fingerprint) -- a
			// manually-authored calc set has no .data.id and shouldn't count as "owned".
			if (!set || !set.data || !set.data.id) continue;
			var base = owned;
			while (base.prevo) base = SPECIES[base.prevo];
			roots[base.id] = true;
		}
	}
	return roots;
}
function getDupes() { return Object.keys(getDupeFamilyRoots()); }
function getDupedLocations(speciesId) {
	var species = SPECIES[speciesId];
	if (!species) return [];
	var base = species;
	while (base.prevo) base = SPECIES[base.prevo];
	if (!getDupeFamilyRoots()[base.id]) return [];
	return Object.values(LOCATIONS)
		.filter(function (l) { return l.encounters.some(function (e) { return e.species == species.id; }); })
		.map(function (l) { return l.id; });
}

// Nuzlocke-dupes-clause aid: find one resynced mon (doesn't matter which if several) whose
// met-location matches this location page, for the small "what you caught here" snippet.
var pendingLocationCatchAnim = null;
// A multi-floor interior (Union Cave, Sprout Tower, Slowpoke Well, ...) is several LOCATIONS
// ids but only ONE raw met-location name -- comparing two already-resolved floor ids against
// each other can never match (neither "Union Cave 1F" nor "Union Cave B1F" is a prefix of the
// other), so re-check the ORIGINAL raw name (saved at import time, see metLocationIdToLocationId
// in moveset_import.js) against whichever specific floor page is actually being viewed, using
// the same exact-or-"name "-prefix rule.
function normalizeLocationName(name) {
    // Strip a leading "The " -- the raw DSPRE table has it ("The Ruins of Alph") but LOCATIONS'
    // extracted display name doesn't ("Ruins of Alph"), so an otherwise-exact match would
    // silently fail without this.
    return (name || "").toLowerCase().replace(/^the\s+/, "");
}
// The synthetic "Starters" location (see extract.mjs) has no in-game met-location of its own --
// picking a starter from Elm actually sets the mon's met-location to "Elm's Lab", so hardcode
// that lookup instead of matching against the (nonexistent) "Starters" location name.
var LOCATION_RAW_NAME_OVERRIDES = {starters: "Elm’s Lab"};
function rawLocationMatches(rawName, locationId) {
    if (!rawName) return false;
    var loc = LOCATIONS[locationId];
    if (!loc) return false;
    var needle = normalizeLocationName(rawName);
    var override = LOCATION_RAW_NAME_OVERRIDES[locationId];
    if (override) return needle === normalizeLocationName(override);
    var locName = normalizeLocationName(loc.name);
    return locName === needle || locName.indexOf(needle + " ") === 0;
}
function findLocationCatch(locationId) {
    var customSets = {};
    try { customSets = JSON.parse(localStorage.customsets || "{}"); } catch (e) { customSets = {}; }
    for (var pokemonName in customSets) {
        var species = SPECIES[toID(pokemonName)];
        if (!species) continue;
        for (var setName in customSets[pokemonName]) {
            var set = customSets[pokemonName][setName];
            if (!set || !set.data || !set.data.id) continue;   // only real resynced mons
            if (rawLocationMatches(set.data.locationRaw, locationId)) return {species: species, set: set, nickname: setName};
        }
    }
    return null;
}

function renderLocationCatchSnippet(locationId) {
    var found = findLocationCatch(locationId);
    if (!found) { pendingLocationCatchAnim = null; return ""; }
    var species = found.species, set = found.set;
    var nickname = found.nickname == "Custom Set" ? "" : found.nickname;
    var level = set.level ?? 100;
    var ivs = set.ivs ? {hp: set.ivs.hp ?? 31, atk: set.ivs.at ?? 31, def: set.ivs.df ?? 31, spa: set.ivs.sa ?? 31, spd: set.ivs.sd ?? 31, spe: set.ivs.sp ?? 31}
        : {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31};
    var nature = NATURES[toID(set.nature ?? "hardy")];
    var boostedStat = dex_STATS[nature.boostedStat], nerfedStat = dex_STATS[nature.nerfedStat];
    var statsIV = Object.keys(ivs).map(x => `<span title="${dex_STATS[x].name}"${boostedStat == nerfedStat ? "" : x == boostedStat.id ? ' class="boosted"' : x == nerfedStat.id ? ' class="nerfed"' : ""}>${ivs[x]}</span>`).join(" / ");
    var ability = ABILITIES[toID(set.ability)] ?? {id: "", name: set.ability || "—"};
    var moves = (set.moves || []).map(function (x) {
        var d = Object.values(MOVES).find(y => y.calcName == x);
        if (d) return {id: d.id, name: d.name, type: (d.type || "").toLowerCase(), category: (d.category || "").toLowerCase(),
            basePower: d.basePower, accuracy: d.accuracy, pp: d.pp};
        var c = (calc.MOVES[gen] || {})[x];
        if (c) return {id: toID(x), name: x, type: (c.type || "").toLowerCase(), category: (c.category || "").toLowerCase(),
            basePower: c.basePower ?? c.bp, accuracy: c.accuracy, pp: c.pp};
        return null;
    }).filter(Boolean);
    // Handed off to the case "location": block after it inserts this HTML into the DOM, so it
    // can start the same sprite-animation VM the species detail panel uses (needs the element
    // to actually exist in the DOM first, which it doesn't yet at this point).
    pendingLocationCatchAnim = {animId: species.animId || 0, frames: species.frames || [], animDelay: species.animDelay || 0};
    return `
    <div class="location-catch-snippet">
        <span class="description">Your encounter:</span>
        <div class="catch-card${set.data.dead ? " dead" : ""}" data-set-name="${found.species.name} (${found.nickname})">
            <div class="sprite" style="background-image:url(/img/dex/large/species/${species.id}.png)" data-target="species/${species.id}"></div>
            <table class="catch-info">
                <tr>
                    <th>Name</th>
                    <td><span data-target="species/${species.id}">${species.name}</span>${nickname ? ` <span class="nickname">(${nickname})</span>` : ``}</td>
                </tr>
                <tr><th>Level</th><td>${level}</td></tr>
                <tr><th>IVs</th><td>${statsIV}</td></tr>
                <tr><th>Nature</th><td><span data-target="nature/${nature.id}">${nature.name}</span></td></tr>
                <tr><th>Ability</th><td><span data-target="ability/${ability.id}">${ability.name}</span></td></tr>
            </table>
            <table class="catch-moves">
                ${moves.map(m => `
                <tr data-target="move/${m.id}">
                    <td class="move-name">${m.name}</td>
                    <td class="type"><img src="/img/dex/icon/types/${m.type}.png"></td>
                    <td class="category"><img src="/img/dex/icon/other/${m.category}.png"></td>
                    <td class="basePower">${m.basePower > 1 ? m.basePower : "-"}</td>
                    <td class="accuracy">${m.accuracy > 0 ? `${m.accuracy}%` : "-"}</td>
                    <td class="powerPoints">${m.pp}<br />PP</td>
                </tr>`).join("")}
            </table>
        </div>
    </div>`;
}

const classes = "species move location item ability type category nature";

const trappingAbilities = ["shadowtag", "arenatrap", "magnetpull"];
const teleportingMoves = ["teleport"];
const roaringMoves = ["whirlwind", "roar"];
const selfKoMoves = ["selfdestruct", "explosion", "memento", "mistyexplosion"];
const recoilMoves = ["doubleedge", "hyperbeam", "takedown", "thrash", "skyattack", "outrage", "overheat", "volttackle", "blastburn", "eruption", "hydrocannon", "superpower", "waterspout", "bravebird", "flareblitz", "headsmash", "woodhammer", "dracometeor", "roaroftime", "closecombat", "gigaimpact", "wildcharge", "solidplant"];
const trappingMoves = ["wrap", "submission", "firespin", "meanlook", "twister", "whirlpool", "swallow", "sandtomb", "block"];

function getLevelLearnset(species, level) {
    var levelLearnset = [];
    var learnset = SPECIES[species].learnset.filter(x => x.method == "level")
    for (var i in learnset) {
        if (learnset[i].level > level) break;
        if (levelLearnset.includes(learnset[i].move)) continue;
        levelLearnset.push(learnset[i].move);
        if (levelLearnset.length > 4) levelLearnset.splice(0, 1);
    }
    return levelLearnset;
}

// Electrum adds alt methods (Linking Cord, level-up) to trade evolutions, so
// Evolutions.c has several rows -> the same target species. Collapse to one entry
// per target for the chain diagram; the per-method prose still lists them all.
function uniqEvos(evos) {
    var seen = {}, out = [];
    for (var i = 0; i < (evos || []).length; i++) {
        var sp = evos[i].species;
        if (seen[sp]) continue;
        seen[sp] = 1;
        out.push(evos[i]);
    }
    return out;
}

function loadDexEntry(entryID) {
    var namespace = entryID.split("/")[0];
    var id = entryID.split("/")[1];
    LAST_DEX_ENTRY = entryID;
    switch (namespace) {
        case "species":
            var species = SPECIES[id];
            if (!species) { $(".dex-info").removeClass(classes).addClass("species").html(`<div class="info"><span class="name">Unknown species</span></div>`); return; }
            var abilities = (species.abilities || []).map(x => ABILITIES[x] || {id: x, name: x});
            var heldItems = Object.keys(species.heldItems || {}).map(x => {return {item: ITEMS[x] || {id: x, name: x}, chance: species.heldItems[x]}});
            // Megas / battle formes have no evolution of their own — show the base
            // form's line instead so it still appears on the forme panel. `boldId`
            // is the node to bold (null when we've fallen back to the base line, so
            // nothing is bolded since the forme itself isn't in the chain).
            var chainOf = species;
            if (!species.prevo && !uniqEvos(species.evos).length && species.baseSpecies && SPECIES[species.baseSpecies]) {
                var eb = SPECIES[species.baseSpecies];
                if (eb.prevo || uniqEvos(eb.evos).length) chainOf = eb;
            }
            var boldId = chainOf === species ? id : null;
            var evos = "<i>No evolutionary line</i>";
            if (chainOf.prevo || uniqEvos(chainOf.evos).length) {
                var first = chainOf;
                while (first.prevo) first = SPECIES[first.prevo];
                var firstEvos = uniqEvos(first.evos);
                var firstName = first.id == boldId ? `<b>${first.name}</b>` : first.name;
                evos = `<td><span${first.id != boldId ? ` data-target="species/${first.id}"` : ``}><img src="/img/dex/icon/species/${first.id}.png">${firstName}</span></td>`;
                if (firstEvos.length == 1) {
                    var second = SPECIES[firstEvos[0].species];
                    var secondEvos = uniqEvos(second.evos);
                    var secondName = second.id == boldId ? `<b>${second.name}</b>` : second.name;
                    evos += `<td class="arrow">→</td><td><span${second.id != boldId ? ` data-target="species/${second.id}"` : ``}><img src="/img/dex/icon/species/${second.id}.png">${secondName}</span></td>`;
                    if (secondEvos.length == 1) {
                        var third = SPECIES[secondEvos[0].species];
                        var thirdName = third.id == boldId ? `<b>${third.name}</b>` : third.name;
                        evos += `<td class="arrow">→</td><td><span${third.id != boldId ? ` data-target="species/${third.id}"` : ``}><img src="/img/dex/icon/species/${third.id}.png">${thirdName}</span></td>`;
                    } else if (secondEvos.length > 1) {
                        var thirdA = SPECIES[secondEvos[0].species];
                        var thirdAName = thirdA.id == boldId ? `<b>${thirdA.name}</b>` : thirdA.name;
                        var thirdB = SPECIES[secondEvos[1].species];
                        var thirdBName = thirdB.id == boldId ? `<b>${thirdB.name}</b>` : thirdB.name;
                        evos += `<td><span class="arrow">→</span><span class="arrow">→</span></td><td><span data-target="species/${thirdA.id}"><img src="/img/dex/icon/species/${thirdA.id}.png">${thirdAName}</span><span data-target="species/${thirdB.id}"><img src="/img/dex/icon/species/${thirdB.id}.png">${thirdBName}</span></td>`;
                    }
                } else {
                    var secondArrows = "<td>";
                    var secondHTML = "<td>";
                    var thirdArrows = "<td>";
                    var thirdHTML = "<td>";
                    for (var i = 0; i < firstEvos.length; i++) {
                        var second = SPECIES[firstEvos[i].species];
                        var secondName = second.id == boldId ? `<b>${second.name}</b>` : second.name;
                        secondArrows += `<span class="arrow">→</span>`;
                        secondHTML += `<span${second.id != boldId ? ` data-target="species/${second.id}"` : ``}><img src="/img/dex/icon/species/${second.id}.png">${secondName}</span>`;
                        var secondEvos = uniqEvos(second.evos);
                        if (secondEvos.length) {
                            var third = SPECIES[secondEvos[0].species];
                            var thirdName = third.id == boldId ? `<b>${third.name}</b>` : third.name;
                            thirdArrows += `<span class="arrow">→</span>`;
                            thirdHTML += `<span${third.id != boldId ? ` data-target="species/${third.id}"` : ``}><img src="/img/dex/icon/species/${third.id}.png">${thirdName}</span>`;
                        }
                    }
                    secondArrows += "</td>";
                    secondHTML += "</td>";
                    evos += secondArrows + secondHTML;
                    thirdArrows += "</td>";
                    thirdHTML += "</td>";
                    evos += thirdArrows + thirdHTML;
                }
            }
            var evoMethod = "";
            if (species.prevo) {
                var evo_entries = SPECIES[species.prevo].evos.filter(x => x.species == species.id);
                evoMethod = "";
                for (var i in evo_entries) {
                    var evo = evo_entries[i];
                    switch (evo.method) {
                        case "Friendship":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up with 220 Friendship`
                            break;
                        case "Level":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra}`
                            break;
                        case "Trade":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span>${evo.extra && SPECIES[evo.extra] ? ` when traded for a <span data-target=\"species/${evo.extra}\">${SPECIES[evo.extra].name}</span>` : ` when traded`}`
                            break;
                        case "Trade (Item)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when traded holding a <span data-target=\"item/${evo.extra}\">${ITEMS[evo.extra] ? ITEMS[evo.extra].name : evo.extra}</span>`
                            break;
                        case "Item":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> by using a <span data-target=\"item/${evo.extra}\">${ITEMS[evo.extra] ? ITEMS[evo.extra].name : evo.extra}</span>`
                            break;
                        case "Atk > Def":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} if its Attack stat is higher than its Defense stat`
                            break;
                        case "Atk = Def":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} if its Attack stat is equal to its Defense stat`
                            break;
                        case "Atk < Def":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} if its Attack stat is lower than its Defense stat`
                            break;
                        case "Random":
                            evoMethod += `Can randomly evolve from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra}`
                            break;
                        case "Level (Party slot)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} if the player has a free party slot and at least one <span data-target=\"item/pokeball\">Poké Ball</span> in the bag`
                            break;
                        case "Beauty":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up with ${evo.extra} Beauty`
                            break;
                        case "Item (Female)":
                            evoMethod += `Evolves from female <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> by using a <span data-target=\"item/${evo.extra}\">${ITEMS[evo.extra].name}</span>`
                            break;
                        case "Item (Day)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> by using a <span data-target=\"item/${evo.extra}\">${ITEMS[evo.extra].name}</span> at day`
                            break;
                        case "Item (Night)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> by using a <span data-target=\"item/${evo.extra}\">${ITEMS[evo.extra].name}</span> at night`
                            break;
                        case "Move learned":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up after learning <span data-target=\"move/${evo.extra}\">${MOVES[evo.extra].name}</span>`
                            break;
                        case "Party Pokemon":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up with a <span data-target=\"species/${evo.extra}\">${SPECIES[evo.extra].name}</span> in the party`
                            break;
                        case "Level (Male)":
                            evoMethod += `Evolves from male <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra}`
                            break;
                        case "Level (Female)":
                            evoMethod += `Evolves from female <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra}`
                            break;
                        case "Magnetic Field":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up inside a Magnetic Field (at <span data-target=\"location/mtcoronet\">Mt. Coronet</span>)`
                            break;
                        case "Moss Rock":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up near a Moss Rock (in <span data-target=\"location/eternaforest\">Eterna Forest</span>)`
                            break;
                        case "Ice Rock":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> when leveled up near a Ice Rock (on <span data-target=\"location/route217\">Route 217</span>)`
                            break;
                        case "Level (Day)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} during the day`
                            break;
                        case "Level (Night)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} at night`
                            break;
                        case "Level (Dusk)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} between 5:00 and 5:59 PM`
                            break;
                        case "Level (Rain)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} while it is raining or in fog`
                            break;
                        case "Level (Amped)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} with an Amped-form nature`
                            break;
                        case "Level (Low Key)":
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span> at level ${evo.extra} with a Low Key-form nature`
                            break;
                        default:
                            evoMethod += `Evolves from <span data-target=\"species/${species.prevo}\">${SPECIES[species.prevo].name}</span>`
                                + (/^\d+$/.test(String(evo.extra)) ? ` at level ${evo.extra}` : "")
                                + (evo.method ? ` (${evo.method})` : "")
                            break;
                    }
                    evoMethod += "<br />";
                }
            }
            var statTable = `<table class="stat-table">`;
            var total = 0;
            for (var id in species.baseStats) {
                var stat = dex_STATS[id];
                var val = species.baseStats[id];
                total += val;
                var color = val < 50 ? "red" : val < 75 ? "orange" : val < 100 ? "yellow" : val < 150 ? "lime" : "aqua";
                statTable += `<tr><th>${stat.shortName}</th><td class="number">${val}</td><td><span class="bar" style="background-color: ${color}; width: ${val}px;"></span></td></tr>`;
            }
            statTable += `<tfoot><tr><th>BST</th><td class="number">${total}</td><td></td></tr></tfoot>`;
            statTable += `</table>`;
            var stat_changes = [];
            for (var field in species.changes) {
                if (field in dex_STATS) stat_changes.push(`${species.changes[field] > 0 ? "+" + species.changes[field] : species.changes[field]} ${dex_STATS[field].abbr}`);
            }
            var formes = "";
            var baseSpecies = (species.baseSpecies && SPECIES[species.baseSpecies]) || species;
            // extract.mjs's .formes only lists the *other* formes of a species (it's built by
            // pushing each form into its base's list, never the base into its own) -- so viewing
            // a Mega/regional/battle forme directly showed no way back to the base. Include the
            // base species itself so the list can toggle both directions.
            var formeIds = (baseSpecies.formes || []);
            if (formeIds.length) {
                if (!formeIds.includes(baseSpecies.id)) formeIds = [baseSpecies.id].concat(formeIds);
                formes = formeIds.filter(x => SPECIES[x]).map(x => `<span class="forme" data-target="species/${x}"><img src="/img/dex/icon/species/${x}.png">${x == species.id ? `<b>${SPECIES[x].name}</b>` : SPECIES[x].name}</span>`).join("");
            }
            var numToId = dexNumToId();
            var prevId = numToId[species.num - 1] || "";
            var nextId = numToId[species.num + 1] || "";
            var html = `
                ${prevId ? `<button class="dex-nav dex-nav-prev" data-target="species/${prevId}" title="#${SPECIES[prevId].num} ${SPECIES[prevId].name}">&lsaquo;</button>` : ""}
                ${nextId ? `<button class="dex-nav dex-nav-next" data-target="species/${nextId}" title="#${SPECIES[nextId].num} ${SPECIES[nextId].name}">&rsaquo;</button>` : ""}
            <div class="info">
                <div class="sprite" role="img" aria-label="${species.name}" style="background-image:url(img/dex/large/species/${species.id}.png)"></div>
                <span class="name">${species.name}</span>
                <span class="types">${species.types.map(x => `<img src="img/dex/large/types/${x}.png" data-target="type/${x}">`).join("")}</span>
                ${!species.hideFromList && !DEX_AVAILABLE[species.id] ? `<span class="note">This Pokémon cannot be obtained.</span>` : ``}
                <span class="abilities">Abilities: ${abilities.map(x => `<span class="${x.id === species.hiddenAbility ? "ha" : ""}" data-target="ability/${x.id}">${x.name}${x.id === species.hiddenAbility ? " (Hidden)" : ""}</span>`).join(", ")}</span>
                <span class="genderRatio">Gender: ${species.genderRatio}</span>
                <span class="growthRate">Experience Group: ${species.growthRate}</span>
                <span class="catchRate">Catch Rate: ${species.catchRate}<!--<br /><span class="catchRate-hint">(${Math.round(species.catchRate / 3 * 10) / 10}% with a <span data-target="item/pokeball">Poké Ball</span> at full HP)</span>--></span>
                <span class="weight">Weight: ${(species.weight * 2.20462).toFixed(1)} lbs</span>
                ${Object.keys(species.heldItems).length ? `<span class="heldItems">Held Items: ${heldItems.map(x => `<span class="heldItem"><span class="itemName" data-target="item/${x.item.id}"><img src="/img/dex/icon/items/${x.item.id}.png">${x.item.name}</span><span class="itemChance"> (${x.chance}%)</span></span>`).join("")}</span>` : ``}
                <span class="evos"><table class="evos-table"><tbody><tr>${evos}</tr></tbody></table><span class="evo-method">${evoMethod}</span></span>
                <span class="stats">
                    Base stats: ${statTable}
                    ${stat_changes.length ? `<span class="stat-changes">Changes: ${stat_changes.join(", ")}</span>` : ""}
                </span>
                ${formes ? `<span class="formes">Formes:${formes}</span>` : ""}
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab="learnset">Learnset</li>
                    <li data-tab="locations">Locations</li>
                </ul>
                <ul class="results">
                    
                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("species").html(html);
            if (window.DexSpriteVM) DexSpriteVM.start(document.querySelector(".dex-info.species .info .sprite"), {
                animId: species.animId || 0, frames: species.frames || [], animDelay: species.animDelay || 0
            });
            function listSpeciesLearnset() {
                $(".dex-info .results").empty();
                // Unobtainable Pokémon never learn moves the player will see in practice --
                // keep the underlying species.learnset data intact, just don't render it.
                if (!species.hideFromList && !DEX_AVAILABLE[species.id]) return;
                var lastMethod = "";
                for (var i in species.learnset) {
                    var learnset = species.learnset[i];
                    var move = MOVES[learnset.move];
                    if (!move) continue;
                    var data = "", method = "";
                    switch (learnset.method) {
                        case "level":
                            data = learnset.level == 0 ? "Evo" : `Lv. ${learnset.level}`;
                            method = "Level-up";
                            break;
                        case "prevo":
                            var prevo = SPECIES[learnset.prevo];
                            data = learnset.level == 0 ? "Evo" : `Lv. ${learnset.level}`;
                            method = `Level-up${prevo ? ` (${prevo.name})` : ""}`;
                            break;
                        case "tm":
                            var machine = ITEMS[move.machine > 0 ? `tm${String(move.machine).padStart(3, "0")}` : `hm${String(-move.machine).padStart(2, "0")}`];
                            data = machine ? `<img src="/img/dex/icon/items/${machine.id}.png">` : (move.machine > 0 ? `TM${move.machine}` : "HM");
                            method = "TM/HM";
                            break;
                        case "tutor":
                            data = `<img src="/img/dex/icon/other/tutor.png">`;
                            method = "Move tutor";
                            break;
                        case "egg":
                            data = "Egg";
                            method = "Egg move";
                            break;
                        default:
                            method = learnset.method || "Other";
                    }
                    if (lastMethod !== learnset.method + (learnset.prevo ?? "")) $(".dex-info .results").append(`<legend class="result-header">${method}</legend>`);
                    lastMethod = learnset.method + (learnset.prevo ?? "");
                    $(".dex-info .results").append(`
                        <li class="species-learnset" data-target="move/${move.id}">
                            <span class="data">${data}</span>
                            <span class="name">${move.shortName}</span>
                            <span class="type"><img src="/img/dex/icon/types/${move.type}.png"></span>
                            <span class="category"><img src="/img/dex/icon/other/${move.category}.png"></span>
                            <span class="basePower">${move.basePower > 1 ? move.basePower : "-"}</span>
                            <span class="accuracy">${move.accuracy > 0 ? `${move.accuracy}%` : "-"}</span>
                            <span class="powerPoints">${move.pp}<br />PP</span>
                        </li>`);
                }
            }
            function listSpeciesLocations() {
                $(".dex-info .results").empty();
                var locationList = Object.values(LOCATIONS).filter(x => x.encounters.some(x => x.species == species.id))
                    .sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9));   // campaign progression order
                if (!locationList.length) {
                    $(".dex-info .results").append("This Pokémon is not available.");
                }
                var dupes = getDupedLocations(species.id);
                var locations = {};
                for (var i in locationList) {
                    var location = locationList[i];
                    var encounters = location.encounters.filter(x => x.species == species.id);
                    for (var j in encounters) {
                        var encounter = encounters[j];
                        var chance = encounter.chance ?? 0;
                        var minLevel = encounter.minLevel;
                        var maxLevel = encounter.maxLevel;
                        if (!locations[location.id]) locations[location.id] = {};
                        var fullMethod = encounter.method + (encounter.time ? ("-" + encounter.time) : "");
                        if (!locations[location.id][fullMethod]) locations[location.id][fullMethod] = {
                            chance: chance,
                            minLevel: minLevel,
                            maxLevel: maxLevel
                        };
                        else {
                            locations[location.id][fullMethod].chance += chance;
                            if (minLevel < locations[location.id][fullMethod].minLevel) locations[location.id][fullMethod].minLevel = minLevel;
                            if (maxLevel > locations[location.id][fullMethod].maxLevel) locations[location.id][fullMethod].maxLevel = maxLevel;
                        }
                        if (encounter.trade) locations[location.id][fullMethod].trade = encounter.trade;
                    }
                }
                for (var id in locations) {
                    var encounters = locations[id];
                    var location = LOCATIONS[id];
                    if (encounters["grass-morning"] && JSON.stringify(encounters["grass-morning"]) == JSON.stringify(encounters["grass-day"]) && JSON.stringify(encounters["grass-morning"]) == JSON.stringify(encounters["grass-night"])) {
                        encounters["grass"] = encounters["grass-morning"];
                        delete encounters["grass-morning"];
                        delete encounters["grass-day"];
                        delete encounters["grass-night"];
                    } else if (encounters["grass-morning"] && JSON.stringify(encounters["grass-morning"]) == JSON.stringify(encounters["grass-day"])) {
                        encounters["grass-morning-day"] = encounters["grass-morning"];
                        delete encounters["grass-morning"];
                        delete encounters["grass-day"];
                    } else if (encounters["grass-day"] && JSON.stringify(encounters["grass-day"]) == JSON.stringify(encounters["grass-night"])) {
                        encounters["grass-day-night"] = encounters["grass-day"];
                        delete encounters["grass-day"];
                        delete encounters["grass-night"];
                    } else if (encounters["grass-morning"] && JSON.stringify(encounters["grass-morning"]) == JSON.stringify(encounters["grass-night"])) {
                        encounters["grass-morning-night"] = encounters["grass-morning"];
                        delete encounters["grass-morning"];
                        delete encounters["grass-night"];
                    }
                    for (var fullMethod in encounters) {
                        var encounter = encounters[fullMethod];
                        var dupe = dupes.includes(location.id);
                        var data = encounter.chance ? `${encounter.chance}%` : `-`;
                        var minLevel = encounter.minLevel;
                        var maxLevel = encounter.maxLevel;
                        var level;
                        if ([].includes(encounter.method)) level = "-";
                        else level = fullMethod == "trade" ? encounter.trade.nickname : minLevel == maxLevel ? `Lv. ${minLevel}` : `Lv. ${minLevel}-${maxLevel}`;
                        var method = ENCOUNTER_METHODS[fullMethod.split("-")[0]];
                        var methodLabel = method.name.replace(" Tree", "");
                        $(".dex-info .results").append(`
                            <li class="species-location${dupe ? " dupe" : ""}" data-target="location/${location.id}">
                                <span class="data">${data}</span>
                                <span class="name">${location.name}</span>
                                <span class="level">${level}</span>
                                <span class="method" title="${method.name}${fullMethod.split("-").length > 1 ? ` [${fullMethod.split("-").slice(1).join(", ")}]` : ""}">${methodLabel}</span>
                            </li>`);
                    }
                }
            }
            listSpeciesLearnset();
            $(".list-nav li").on("click", function() {
                if ($(this).is(".current")) return;
                $(".current").removeClass("current");
                $($(this)).addClass("current");
                if ($(this).attr("data-tab") == "learnset") listSpeciesLearnset();
                else listSpeciesLocations();
                $(".dex-info").find("[data-target]").on("click", function() {
                    var target = $(this).attr("data-target");
                    window.location = `#/dex/${target}`;
                });
            });
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        case "move":
            var move = MOVES[id];
            var machine = ITEMS[move.machine > 0 ? `tm${String(move.machine).padStart(3, "0")}` : `hm${String(-move.machine).padStart(2, "0")}`];
            var tutorLocation = LOCATIONS[move.tutor];
            const shards = ["redshard", "blueshard", "yellowshard", "greenshard"];
            var tutorPrice = move.price;
            var range = "";
            switch (move.target) {
                case "normal":
                    range = "Single target";
                    break;
                case "allAdjacentFoes":
                    range = "All opponents";
                    break;
                case "allySide":
                    range = "User's side";
                    break;
                case "allAdjacent":
                    range = "All Pokémon";
                    break;
                case "self":
                    range = "User";
                    break;
                case "all":
                    range = "Entire field";
                    break;
                case "randomNormal":
                    range = "Random opponent";
                    break;
                case "foeSide":
                    range = "Opponent's side";
                    break;
                case "scripted":
                    range = "Variable";
                    break;
                default:
                    range = "Not specified for some reason";
                    break;
            }
            var html = `
            <div class="info">
                <span class="name">${move.name}</span>
                <span class="type-category"><img src="img/dex/large/types/${move.type}.png" data-target="type/${move.type}"><img src="img/dex/icon/other/${move.category}.png" data-target="category/${move.category}"></span>
                ${!move.available ? `<span class="note">This move is not available to the player.</span>` : ""}
                <span class="basePower">Base Power: ${move.basePower > 1 ? move.basePower : "-"}</span>
                <span class="accuracy">Accuracy: ${move.accuracy > 0 ? `${move.accuracy}%` : "-"}</span>
                <span class="powerPoints">PP: ${move.pp}</span>
                ${move.priority ? `<span class="priority">Priority: ${move.priority > 0 ? "+" : ""}${move.priority}</span>` : ""}
                <span class="description">${move.effect}</span>
                <span class="range">Range: ${range}</span>
                ${move.machine && machine ? `<span class="machine">Machine: <span data-target="item/${machine.id}"><img src="/img/dex/icon/items/${machine.id}.png">${machine.name}</span></span>` : ""}
                ${move.tutor ? `
                    <span class="tutor-location">Tutor location: <span data-target="location/${tutorLocation.id}">${tutorLocation.name}</span></span>
                    <span class="tutor-price">Price: ${tutorPrice.map((x, i) => x ? `<span data-target="item/${shards[i]}">${x}x<img src="img/dex/icon/items/${shards[i]}.png"></span>` : "").filter(x => x).join(", ")}</span>
                ` : ""}
                <span class="flags">
                    ${move.flags.includes("Contact") ? `<span class="move-flag">This move makes contact with the target.</span>` : ""}
                    ${move.flags.includes("Protect") ? `<span class="move-flag">This move can be blocked by <span data-target="move/protect">Protect</span>.</span>` : ""}
                    ${move.flags.includes("MagicCoat") ? `<span class="move-flag">This move can be reflected by <span data-target="move/magiccoat">Magic Coat</span>.</span>` : ""}
                    ${move.flags.includes("MirrorMove") ? `<span class="move-flag">This move can be copied by <span data-target="move/mirrormove">Mirror Move</span>.</span>` : ""}
                    ${move.flags.includes("KingsRock") ? `<span class="move-flag">This move can be affected by <span data-target="item/kingsrock">King's Rock</span>.</span>` : ""}
                    ${move.flags.includes("Punch") ? `<span class="move-flag">This move is a Punching move, which is boosted by <span data-target=\"ability/ironfist\">Iron Fist</span>.</span>` : ""}
                    ${move.flags.includes("Sound") ? `<span class="move-flag">This move is a Sound-based move, which does not affect Pokémon with the ability <span data-target=\"ability/soundproof\">Soundproof</span>.</span>` : ""}
                </span>
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab="learnset">Learnset</li>
                </ul>
                <ul class="results">
                    
                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("move").html(html);
            function listMoveLearnset() {
                $(".dex-info .results").empty();
                var levelLearnset = [];
                var tmLearnset = [];
                var tutorLearnset = [];
                for (var speciesID in SPECIES) {
                    var species = SPECIES[speciesID];
                    var learnsets = species.learnset.filter(x => x.move == move.id);
                    for (var i in learnsets) {
                        var learnset = learnsets[i];
                        switch (learnset.method) {
                            case "level":
                                data = learnset.level == 0 ? "Evo" : `Lv. ${learnset.level}`;
                                method = "Level-up";
                                levelLearnset.push({level: learnset.level, html: `
                                    <li class="move-learnset" data-target="species/${species.id}">
                                        <span class="data">${data}</span>
                                        <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                                        <span class="name">${species.name}</span>
                                        <span class="method">${method}</span>
                                    </li>`});
                                break;
                            case "tm":
                                data = machine ? `<img src="/img/dex/icon/items/${machine.id}.png">` : (move.machine > 0 ? `TM${move.machine}` : "HM");
                                method = machine ? machine.name : "TM/HM";
                                tmLearnset.push({html: `
                                    <li class="move-learnset" data-target="species/${species.id}">
                                        <span class="data">${data}</span>
                                        <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                                        <span class="name">${species.name}</span>
                                        <span class="method">${method}</span>
                                    </li>`});
                                break;
                            case "tutor":
                                data = `Tutor`;
                                method = move.tutor;
                                tutorLearnset.push({html: `
                                    <li class="move-learnset" data-target="species/${species.id}">
                                        <span class="data">${data}</span>
                                        <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                                        <span class="name">${species.name}</span>
                                        <span class="method">${method}</span>
                                    </li>`});
                                break;
                        }
                    }
                }
                var learnset = levelLearnset.sort((a, b) => a.level - b.level).concat(tmLearnset).concat(tutorLearnset).map(x => x.html);
                if (!learnset.length) {
                    $(".dex-info .results").append("This move cannot be normally learned.");
                }
                for (var i in learnset) $(".dex-info .results").append(learnset[i]);
            }
            listMoveLearnset();
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        case "location":
                var location = LOCATIONS[id];
                var html = `
                <div class="info">
                    <span class="name">${location.name}</span>
                    ${location.sublocations.length ? `
                        <span class="description">Included locations:</span>
                        <ul class="sublocations">
                            ${location.sublocations.map(x => `<li><span data-target="location/${x}">${LOCATIONS[x].name}</span></li>`).join("")}
                        </ul>
                    ` : ``}
                    <span class="description">
                    ${location.desc ? `
                        ${location.desc}
                    ` : ""}
                    ${location.encounters.some(x => x.method == "trade") ? function() {
                        var encounter = location.encounters.find(x => x.method == "trade");
                        var species = SPECIES[encounter.species];
                        var tradedMon;
                        if (encounter.trade.traded == "any") tradedMon = "Any Pokémon";
                        else if (encounter.trade.traded == "nomuTrade") tradedMon = "Almost any Pokémon";
                        else tradedMon = `<span data-target="species/${encounter.trade.traded}">${SPECIES[encounter.trade.traded].name}</span>`;
                        return `
                        Trade Pokémon:<br />
                        <span class="trade-info">
                            ${tradedMon} -> <span data-target="species/${species.id}">${species.name}</span><br />
                            Nickname: ${encounter.trade.nickname}<br />
                            Nature: <span data-target="nature/${encounter.trade.nature}">${NATURES[encounter.trade.nature].name}</span><br />
                            Ability: <span data-target="ability/${encounter.trade.ability}">${ABILITIES[encounter.trade.ability].name}</span><br />
                            Level: Same as traded Pokémon
                            ${encounter.trade.traded == "nomuTrade" ?
                                "<br />Notes: Cannot trade <span data-target=\"type/fire\">Fire</span> types, <span data-target=\"type/poison\">Poison</span> types, <span data-target=\"species/voltorb\">Voltorb</span>, or <span data-target=\"species/electrode\">Electrode</span>"
                                : ""}
                        </span>`
                    }() : ``}
                    </span>
                    <span class="ctrl-hint">Ctrl-click a wild Pokémon to load it into the Calculator.</span>
                    ${renderLocationCatchSnippet(id)}
                </div>
                <div class="list">
                    <ul class="list-nav">
                        <li class="current" data-tab="pokemon">Pokémon</li>
                        <li data-tab="items">Items</li>
                    </ul>
                    <ul class="results">
                        
                    </ul>
                </div>`;
                $(".dex-info").removeClass(classes).addClass("location").html(html);
                if (window.DexSpriteVM && pendingLocationCatchAnim) {
                    var catchSpriteEl = document.querySelector(".location-catch-snippet .sprite");
                    if (catchSpriteEl) DexSpriteVM.start(catchSpriteEl, pendingLocationCatchAnim);
                }
                function listLocationPokemon() {
                    $(".dex-info .results").empty();
                    if (location.encounters.some(x => x.method == "grass")) $(".dex-info .results").append(`
                        <ul class="encounter-time-nav">
                            <li class="current-time" data-time="morning" title="Morning (4:00 AM - 10:00 AM)">🌅</li>
                            <li data-time="day" title="Day (10:00 AM - 8:00 PM)">☀️</li>
                            <li data-time="night" title="Night (8:00 PM - 4:00 AM)">🌙</li>
                        </ul>`);
                    var dupes = getDupes();
                    // Dupes-clause percentage redistribution: within each (method, time-of-day)
                    // probability pool, exclude dupe'd slots and rescale the remaining ones so
                    // they still sum to 100% -- removing a 10%-weight slot should shift the rest
                    // more than removing a 1%-weight one, not just visually cross it out.
                    var poolTotals = {};
                    var poolEntries = {};
                    for (var pi in location.encounters) {
                        var poolEnc = location.encounters[pi];
                        if (!poolEnc.chance) continue;
                        var poolSpecies = SPECIES[poolEnc.species];
                        if (!poolSpecies) continue;
                        var poolBase = poolSpecies;
                        while (poolBase.prevo) poolBase = SPECIES[poolBase.prevo];
                        if (dupes.includes(poolBase.id)) continue;
                        var poolKey = poolEnc.method + (poolEnc.time || "");
                        poolTotals[poolKey] = (poolTotals[poolKey] || 0) + poolEnc.chance;
                        (poolEntries[poolKey] = poolEntries[poolKey] || []).push(pi);
                    }
                    // Largest-remainder rounding: rounding each slot's share independently can drift
                    // the displayed total a couple points off 100% (e.g. six slots each rounding
                    // 11.76% up to 12% overshoots by itself). Floor every share, then hand out the
                    // leftover 1%-units to the slots with the biggest fractional remainder first, so
                    // the displayed percentages always sum to exactly 100%.
                    var roundedPct = {};
                    for (var poolKey in poolEntries) {
                        var idxs = poolEntries[poolKey];
                        var total = poolTotals[poolKey];
                        var exact = idxs.map(idx => (location.encounters[idx].chance / total) * 100);
                        var floors = exact.map(Math.floor);
                        var remainders = exact.map((v, k) => v - floors[k]);
                        var used = floors.reduce((a, b) => a + b, 0);
                        var remaining = Math.min(idxs.length, Math.max(0, Math.round(100 - used)));
                        var order = idxs.map((_, k) => k).sort((a, b) => remainders[b] - remainders[a]);
                        for (var k = 0; k < remaining; k++) floors[order[k]] += 1;
                        idxs.forEach((idx, k) => { roundedPct[idx] = floors[k]; });
                    }
                    var lastMethod = "";
                    for (var i in location.encounters) {
                        var encounter = location.encounters[i];
                        var methodName = ENCOUNTER_METHODS[encounter.method].name;
                        if (encounter.method == "casino") methodName = `${encounter.badge} Badges to unlock`;
                        if (lastMethod !== methodName) $(".dex-info .results").append(`<legend class="result-header">${methodName}</legend>`);
                        lastMethod = methodName;
                        var species = SPECIES[encounter.species];
                        if (!species) continue;   // stale/unresolved encounter ref — skip rather than break the panel
                        var base = species;
                        while (base.prevo) base = SPECIES[base.prevo];
                        var dupe = dupes.includes(base.id);
                        var data;
                        if (encounter.chance) {
                            if (dupe) {
                                data = `<s>${encounter.chance}%</s>`;
                            } else {
                                data = `${roundedPct[i] != null ? roundedPct[i] : Math.round(encounter.chance)}%`;
                            }
                        } else data = encounter.price ? encounter.price : `-`;
                        var minLevel = encounter.minLevel;
                        var maxLevel = encounter.maxLevel;
                        var level;
                        if ([].includes(encounter.method)) level = "-";
                        else level = encounter.method == "trade" ? encounter.trade.nickname : minLevel == maxLevel ? `Lv. ${minLevel}` : `Lv. ${minLevel}-${maxLevel}`;
                        var learnset = getLevelLearnset(species.id, minLevel);
                        if (minLevel !== maxLevel) learnset = learnset.concat(species.learnset.filter(x => x.method == "level" && x.level > minLevel && x.level <= maxLevel).map(x => x.move));
                        var danger = [];
                        for (var j in learnset) {
                            var move = MOVES[learnset[j]];
                            if (teleportingMoves.includes(move.id) && !danger.includes("teleport")) danger.push("teleport");
                            if (roaringMoves.includes(move.id) && !danger.includes("roar")) danger.push("roar");
                            if (selfKoMoves.includes(move.id) && !danger.includes("self-ko")) danger.push("self-ko");
                            if (recoilMoves.includes(move.id) && !danger.includes("recoil")) danger.push("recoil");
                            if (trappingMoves.includes(move.id) && !danger.includes("trap-move")) danger.push("trap-move");
                        }
                        for (var j in species.abilities) {
                            var ability = ABILITIES[species.abilities[j]];
                            if (trappingAbilities.includes(ability.id) && !danger.includes("trap-ability")) danger.push("trap-ability");
                        }
                        var dangerStyle = "";
                        if (danger.length) {
                            dangerStyle += "background: linear-gradient(to right";
                            var sliceSize = 100 / danger.length;
                            for (var j in danger) {
                                var start = sliceSize * j;
                                var end = sliceSize * (parseInt(j) + 1);
                                if (danger[j] == "teleport") dangerStyle += `, #cc99ff ${start}%, #cc99ff ${end}%`;
                                if (danger[j] == "roar") dangerStyle += `, #ffc000 ${start}%, #ffc000 ${end}%`;
                                if (danger[j] == "self-ko") dangerStyle += `, #ff5353 ${start}%, #ff5353 ${end}%`;
                                if (danger[j] == "recoil") dangerStyle += `, #66ffcc ${start}%, #66ffcc ${end}%`;
                                if (danger[j] == "trap-move") dangerStyle += `, #fff2cc ${start}%, #fff2cc ${end}%`;
                                if (danger[j] == "trap-ability") dangerStyle += `, #fff2cc ${start}%, #fff2cc ${end}%`;
                            }
                            dangerStyle += "); color: black;";
                        }
                        if (["gift", "egg", "trade", "casino"].includes(encounter.method)) {
                            danger = [];
                            dangerStyle = "";
                        }
                        var target = species.id !== "none" ? `species/${species.id}` : `location/${id}`;
                        $(".dex-info .results").append(`
                            <li class="location-species${dupe ? " dupe" : ""}" data-target="${target}"${encounter.time ? ` data-encounter-time="${encounter.time}"` : ``}>
                                <span class="data" style="${dangerStyle}" title="${danger.join(", ")}">${data}</span>
                                <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                                <span class="name">${species.name}</span>
                                <span class="level">${level}</span>
                            </li>`);
                            $(`[data-encounter-time="day"], [data-encounter-time="night"]`).hide();
                    }

                    if (!location.encounters.length) {
                        $(".dex-info .results").empty().append("This location does not have any wild Pokémon.");
                    }
                    
                    $(".dex-info").find("[data-target]").on("click", function(e) {
                        var target = $(this).attr("data-target");
                        if (e.ctrlKey && $(this).find(".level").length) {
                            var species = SPECIES[target.split("/")[1]];
                            var level = $(this).find(".level").html().split(" ")[1];
                            if (level > 0) {
                                var moves = getLevelLearnset(species.id, level);
                                loadSet(`${species.name} (Blank Set)`, "p2", { level: level, moves: moves });
                                window.location = `#/calc`;
                            } else if (level && level.includes("-")) {
                                level = level.split("-")[1];
                                var moves = getLevelLearnset(species.id, level);
                                loadSet(`${species.name} (Blank Set)`, "p2", { level: level, moves: moves });
                                window.location = `#/calc`;
                            } else {
                                window.location = `#/dex/${target}`;
                            }
                        } else {
                            window.location = `#/dex/${target}`;
                        }
                    });
                }
                function listLocationItems() {
                    $(".dex-info .results").empty();
                    $(".dex-info .results").append("Location data coming soon");

                    $(".dex-info").find("[data-target]").on("click", function() {
                        var target = $(this).attr("data-target");
                        window.location = `#/dex/${target}`;
                    });
                }
                listLocationPokemon();
                $(".list-nav > li").on("click", function() {
                    if ($(this).is(".current")) return;
                    $(".current").removeClass("current");
                    $($(this)).addClass("current");
                    if ($(this).attr("data-tab") == "pokemon") listLocationPokemon();
                    else listLocationItems();
                });
                $(".encounter-time-nav > li").on("click", function() {
                    if ($(this).is(".current-time")) return;
                    $(".current-time").removeClass("current-time");
                    $($(this)).addClass("current-time");
                    $(`[data-encounter-time]`).hide();
                    $(`[data-encounter-time="${$(this).attr("data-time")}"]`).show();
                });
                break;
        case "item":
            var item = ITEMS[id];
            var isMachine = item.name.startsWith("TM") || item.name.startsWith("HM");
            var machineMove = "";
            if (isMachine) {
                var machineNumber = parseInt(item.name.substring(2)) * (item.name.startsWith("HM") ? -1 : 1);
                machineMove = Object.values(MOVES).filter(x => x.machine == machineNumber)[0];
            }
            var html = `
            <div class="info">
                <img src="img/dex/icon/items/${item.id}.png" class="sprite">
                <span class="name">${item.name}</span>
                <span class="description">${item.desc}</span>
                ${machineMove ? `<span class="move">Move: <span data-target="move/${machineMove.id}">${machineMove.name}</span></span>` : ""}
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab="locations">Locations</li>
                    <li data-tab="heldby">Held By</li>
                </ul>
                <ul class="results">
                    
                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("item").html(html);
            function listItemLocations() {
                $(".dex-info .results").empty();
                $(".dex-info .results").append("Location data coming soon");
            }
            function listItemHeldBy() {
                $(".dex-info .results").empty();
                var speciesList = Object.values(SPECIES).filter(x => x.heldItems && item.id in x.heldItems);
                if (!speciesList.length) {
                    $(".dex-info .results").append("This item is not held by any wild Pokémon.");
                }
                for (var i in speciesList) {
                    var species = speciesList[i];
                    $(".dex-info .results").append(`
                        <li class="item-heldby" data-target="species/${species.id}">
                            <span class="data">${species.heldItems[item.id]}%</span>
                            <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                            <span class="name">${species.name}</span>
                            <span class="types">${species.types.map(x => `<img src="/img/dex/icon/types/${x}.png">`).join("")}</span>
                        </li>`);
                }
            }
            listItemLocations();
            $(".list-nav li").on("click", function() {
                if ($(this).is(".current")) return;
                $(".current").removeClass("current");
                $($(this)).addClass("current");
                if ($(this).attr("data-tab") == "locations") listItemLocations();
                else listItemHeldBy();
                $(".dex-info").find("[data-target]").on("click", function() {
                    var target = $(this).attr("data-target");
                    window.location = `#/dex/${target}`;
                });
            });
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        case "ability":
            var ability = ABILITIES[id];
            var boost = ability.boost;
            var boostPct = boost ? Math.round((boost.mult - 1) * 100) : 0;
            var html = `
            <div class="info">
                <span class="name">${ability.name}</span>
                <span class="battle-desc"><b>Battle effect: </b>${ability.desc.battle ? ability.desc.battle : "<i>None.</i>"}</span>
                <span class="overworld-desc"><b>Overworld effect: </b>${ability.desc.overworld ? ability.desc.overworld : "<i>None.</i>"}</span>
                ${boost ? `<span class="boost-note">The <b>Boosted moves</b> tab lists every move in the affected group with its base power before and after the ~${boostPct}% boost.${boost.note ? " " + boost.note : ""}</span>` : ""}
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab="pokemon">Pokémon</li>
                    ${boost ? `<li data-tab="boost">Boosted moves</li>` : ""}
                </ul>
                <ul class="results">

                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("ability").html(html);
            function listAbilityBoostMoves() {
                $(".dex-info .results").empty();
                $(".dex-info .results").append(`
                    <li class="boost-move boost-move-head">
                        <span class="name">Move</span>
                        <span class="type"></span>
                        <span class="category"></span>
                        <span class="basePower">BP</span>
                        <span class="arrow"></span>
                        <span class="boosted">+${boostPct}%</span>
                    </li>`);
                for (var i in boost.moves) {
                    var m = boost.moves[i];
                    $(".dex-info .results").append(`
                        <li class="boost-move" data-target="move/${m.id}">
                            <span class="name">${m.name}</span>
                            <span class="type"><img src="/img/dex/icon/types/${m.type}.png"></span>
                            <span class="category"><img src="/img/dex/icon/other/${m.category}.png"></span>
                            <span class="basePower">${m.bp}</span>
                            <span class="arrow">&rarr;</span>
                            <span class="boosted">${m.boosted}</span>
                        </li>`);
                }
            }
            function listAbilityPokemon() {
                $(".dex-info .results").empty();
                var speciesList = Object.values(SPECIES).filter(x => x.abilities.includes(ability.id));
                if (!speciesList.length) {
                    $(".dex-info .results").append("No Pokémon normally has this ability.");
                }
                for (var i in speciesList) {
                    var species = speciesList[i];
                    var slot = species.abilities.indexOf(ability.id) + 1;
                    // show "H" for the Hidden Ability slot (the trailing entry) instead of a number
                    var slotLabel = (species.hiddenAbility === ability.id && slot === species.abilities.length && slot > 1) ? "H" : slot;
                    $(".dex-info .results").append(`
                        <li class="ability-pokemon" data-target="species/${species.id}">
                            <span class="data">${slotLabel}</span>
                            <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                            <span class="name">${species.name}</span>
                            <span class="types">${species.types.map(x => `<img src="/img/dex/icon/types/${x}.png">`).join("")}</span>
                        </li>`);
                }
            }
            listAbilityPokemon();
            $(".list-nav li").on("click", function() {
                if ($(this).is(".current")) return;
                $(".current").removeClass("current");
                $(this).addClass("current");
                if ($(this).attr("data-tab") == "boost") listAbilityBoostMoves();
                else listAbilityPokemon();
                $(".dex-info").find("[data-target]").on("click", function() {
                    window.location = `#/dex/${$(this).attr("data-target")}`;
                });
            });
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        case "type":
            var type = TYPES[id];
            var html = `
            <div class="info">
                <span class="name">${type.name} Type</span>
                <span class="type-icon"><img src="/img/dex/large/types/${type.id}.png"></span>
                <span class="weak">Weaknesses: ${type.weak.map(t => `<span data-target="type/${TYPES[t].id}"><img src="/img/dex/icon/types/${TYPES[t].id}.png"></span>`).join(" ") || `<i>None</i>`}</span>
                <span class="resist">Resistances: ${type.resist.map(t => `<span data-target="type/${TYPES[t].id}"><img src="/img/dex/icon/types/${TYPES[t].id}.png"></span>`).join(" ") || `<i>None</i>`}</span>
                <span class="immune">Immunities: ${type.immune.map(t => `<span data-target="type/${TYPES[t].id}"><img src="/img/dex/icon/types/${TYPES[t].id}.png"></span>`).join(" ") || `<i>None</i>`}</span>
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab="pokemon">Pokémon</li>
                    <li data-tab="moves">Moves</li>
                </ul>
                <ul class="results">
                    
                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("type").html(html);
            function listTypePokemon() {
                $(".dex-info .results").empty();
                var speciesList = Object.values(SPECIES).filter(x => x.types && x.types.includes(type.id));
                if (!speciesList.length) {
                    $(".dex-info .results").append("There are no Pokémon with this type.");
                }
                for (var i in speciesList) {
                    var species = speciesList[i];
                    $(".dex-info .results").append(`
                        <li class="type-pokemon" data-target="species/${species.id}">
                            <span class="data">${species.types.indexOf(type.id) + 1}</span>
                            <span class="icon"><img src="/img/dex/icon/species/${species.id}.png"></span>
                            <span class="name">${species.name}</span>
                            <span class="types">${species.types.map(x => `<img src="/img/dex/icon/types/${x}.png">`).join("")}</span>
                        </li>`);
                }
            }
            function listTypeMoves() {
                $(".dex-info .results").empty();
                var moveList = Object.values(MOVES).filter(x => x.type == type.id);
                for (var i in moveList) {
                    var move = moveList[i];
                    $(".dex-info .results").append(`
                        <li class="type-move" data-target="move/${move.id}">
                            <span class="name">${move.shortName}</span>
                            <span class="type"><img src="/img/dex/icon/types/${move.type}.png"></span>
                            <span class="category"><img src="/img/dex/icon/other/${move.category}.png"></span>
                            <span class="basePower">${move.basePower > 1 ? move.basePower : "-"}</span>
                            <span class="accuracy">${move.accuracy > 0 ? `${move.accuracy}%` : "-"}</span>
                            <span class="powerPoints">${move.pp}<br />PP</span>
                        </li>`);
                }
            }
            listTypePokemon();
            $(".list-nav li").on("click", function() {
                if ($(this).is(".current")) return;
                $(".current").removeClass("current");
                $($(this)).addClass("current");
                if ($(this).attr("data-tab") == "pokemon") listTypePokemon();
                else listTypeMoves();
                $(".dex-info").find("[data-target]").on("click", function() {
                    var target = $(this).attr("data-target");
                    window.location = `#/dex/${target}`;
                });
            });
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        case "category":
            var category = CATEGORIES[id];
            var html = `
            <div class="info">
                <span class="name">${category.name} Moves</span>
                <span class="category-icon"><img src="/img/dex/icon/other/${category.id}.png"></span>
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab="moves">Moves</li>
                </ul>
                <ul class="results">
                    
                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("category").html(html);
            function listCategoryMoves() {
                $(".dex-info .results").empty();
                var moveList = Object.values(MOVES).filter(x => x.category == category.id);
                for (var i in moveList) {
                    var move = moveList[i];
                    $(".dex-info .results").append(`
                        <li class="category-move" data-target="move/${move.id}">
                            <span class="name">${move.shortName}</span>
                            <span class="type"><img src="/img/dex/icon/types/${move.type}.png"></span>
                            <span class="category"><img src="/img/dex/icon/other/${move.category}.png"></span>
                            <span class="basePower">${move.basePower > 1 ? move.basePower : "-"}</span>
                            <span class="accuracy">${move.accuracy > 0 ? `${move.accuracy}%` : "-"}</span>
                            <span class="powerPoints">${move.pp}<br />PP</span>
                        </li>`);
                }
            }
            listCategoryMoves();
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        case "nature":
            var nature = NATURES[id];
            var html = `
            <div class="info">
                <span class="name">${nature.name} Nature</span>
                ${nature.boostedStat !== nature.nerfedStat ? `
                    <span class="description">Boosted stat: ${dex_STATS[nature.boostedStat].name}</span>
                    <span class="description">Nerfed stat: ${dex_STATS[nature.nerfedStat].name}</span>` : `
                    <span class="description"><i>Neutral Nature</i></span>`}
            </div>
            <div class="list">
                <ul class="list-nav">
                    <li class="current" data-tab=""></li>
                </ul>
                <ul class="results">
                    
                </ul>
            </div>`;
            $(".dex-info").removeClass(classes).addClass("nature").html(html);
            $(".dex-info").find("[data-target]").on("click", function() {
                var target = $(this).attr("data-target");
                window.location = `#/dex/${target}`;
            });
            break;
        default:
            $(".dex-info").removeClass(classes).html(entryID);
            break;
    }
}



/* ==================== list view — Pokemon Showdown "utilichart" look ==================== */

var DEX_CAT = "all";
var DEX_SORT = { col: "", dir: 1 };
var DEX_TYPEF = null;   // Set of type ids, or null = no filter
var DEX_TERM = "";
var _abilCounts = null;
var GEN_NAMES = ["", "Generation 1", "Generation 2", "Generation 3", "Generation 4", "Generation 5",
    "Generation 6", "Generation 7", "Generation 8", "Generation 9"];

// Electrum dex number (species.num - this ROM uses its own numbering, shifted +50 past national
// dex #493, not the true National Dex - see extract.mjs's genFromDexNum handling) -> the
// canonical (non-forme, listed) species id at that number. Used for the species panel's prev/
// next-dex-number nav buttons.
var _numToId = null;
function dexNumToId() {
    if (!_numToId) {
        _numToId = {};
        for (var sid in SPECIES) {
            var s = SPECIES[sid];
            if (!s || !s.baseStats || s.hideFromList || s.baseSpecies || !s.num) continue;
            if (!(s.num in _numToId)) _numToId[s.num] = s.id;
        }
    }
    return _numToId;
}

if (typeof DEX_AVAILABLE === "undefined") DEX_AVAILABLE = {};

if (typeof DEX_AVAILABLE === "undefined") DEX_AVAILABLE = {};

function typeIcon(t) {
    var T = (t || "").charAt(0).toUpperCase() + (t || "").slice(1);
    return `<img class="pixelated" src="/img/dex/types/${T}.png" alt="${T}" height="14" width="32">`;
}
function catIcon(c) {
    var C = (c || "").charAt(0).toUpperCase() + (c || "").slice(1);
    return `<img class="pixelated" src="/img/dex/icon/other/${(c || "").toLowerCase()}.png" alt="${C}" title="${C}" height="14" width="32">`;
}
function numAvail(id) {
    return `<span class="col numcol">${DEX_AVAILABLE[id] ? "✅" : "❌"}</span> `;
}

/* ---------- sort rows (PS "sortrow" markup) ---------- */
function pokeSortRow() {
    var b = ['<li class="result"><div class="sortrow">'];
    b.push(`<button class="sortcol numsortcol${!DEX_SORT.col ? " cur" : ""}">${!DEX_SORT.col ? "Sort: " : ""}</button>`);
    b.push(`<button class="sortcol pnamesortcol${DEX_SORT.col === "name" ? " cur" : ""}" data-sort="name">Name</button>`);
    b.push(`<button class="sortcol typesortcol" disabled>Types</button>`);
    b.push(`<button class="sortcol abilitysortcol" disabled>Abilities</button>`);
    [["hp", "HP"], ["atk", "Atk"], ["def", "Def"], ["spa", "SpA"], ["spd", "SpD"], ["spe", "Spe"], ["bst", "BST"]].forEach(x => {
        b.push(`<button class="sortcol statsortcol${DEX_SORT.col === x[0] ? " cur" : ""}" data-sort="${x[0]}">${x[1]}</button>`);
    });
    return b.join("") + "</div></li>";
}
function moveSortRow() {
    return '<li class="result"><div class="sortrow">' +
        `<button class="sortcol movenamesortcol${DEX_SORT.col === "name" ? " cur" : ""}" data-sort="name">Name</button>` +
        `<button class="sortcol movetypesortcol${DEX_SORT.col === "type" ? " cur" : ""}" data-sort="type">Type</button>` +
        `<button class="sortcol movetypesortcol${DEX_SORT.col === "category" ? " cur" : ""}" data-sort="category">Cat</button>` +
        `<button class="sortcol powersortcol${DEX_SORT.col === "basePower" ? " cur" : ""}" data-sort="basePower">Pwr</button>` +
        `<button class="sortcol accuracysortcol${DEX_SORT.col === "accuracy" ? " cur" : ""}" data-sort="accuracy">Acc</button>` +
        `<button class="sortcol ppsortcol${DEX_SORT.col === "pp" ? " cur" : ""}" data-sort="pp">PP</button>` +
        "</div></li>";
}

/* ---------- rows ---------- */
function pokeRow(s) {
    var reg = (s.abilities || []).filter(a => a !== s.hiddenAbility).map(a => (ABILITIES[a] ? ABILITIES[a].name : a));
    var haNm = s.hiddenAbility ? (ABILITIES[s.hiddenAbility] ? ABILITIES[s.hiddenAbility].name : s.hiddenAbility) : "";
    var abil = reg.length > 1
        ? `<span class="col twoabilitycol">${reg[0]}<br />${reg[1]}</span>`
        : `<span class="col abilitycol">${reg[0] || ""}</span>`;
    abil += haNm
        ? `<span class="col abilitycol hacol">${haNm}</span>`
        : `<span class="col abilitycol"></span>`;
    var st = s.baseStats;
    return `<li class="result"><a href="#/dex/species/${s.id}" data-target="push">` +
        numAvail(s.id) +
        `<span class="col iconcol"><img loading="lazy" src="/img/dex/icon/species/${s.id}.png" alt="" onerror="this.style.visibility='hidden'"></span> ` +
        `<span class="col pokemonnamecol">${s.name}</span> ` +
        `<span class="col typecol">${(s.types || []).map(typeIcon).join("")}</span> ` +
        abil +
        `<span class="col statcol"><em>HP</em><br />${st.hp}</span> ` +
        `<span class="col statcol"><em>Atk</em><br />${st.atk}</span> ` +
        `<span class="col statcol"><em>Def</em><br />${st.def}</span> ` +
        `<span class="col statcol"><em>SpA</em><br />${st.spa}</span> ` +
        `<span class="col statcol"><em>SpD</em><br />${st.spd}</span> ` +
        `<span class="col statcol"><em>Spe</em><br />${st.spe}</span> ` +
        `<span class="col bstcol"><em>BST<br />${s.bst}</em></span> ` +
        `</a></li>`;
}
function moveRow(m) {
    return `<li class="result"><a href="#/dex/move/${m.id}" data-target="push">` +
        `<span class="col movenamecol">${m.name}</span> ` +
        `<span class="col typecol">${typeIcon(m.type)}${catIcon(m.category)}</span> ` +
        `<span class="col labelcol">${m.category !== "status" ? "<em>Power</em><br />" + (m.basePower > 1 ? m.basePower : "&mdash;") : ""}</span> ` +
        `<span class="col widelabelcol"><em>Accuracy</em><br />${m.accuracy > 0 ? m.accuracy + "%" : "&mdash;"}</span> ` +
        `<span class="col pplabelcol"><em>PP</em><br />${m.pp}</span> ` +
        `<span class="col movedesccol">${(m.effect || "").replace(/</g, "&lt;")}</span> ` +
        `</a></li>`;
}

/* ---------- list builders ---------- */
function speciesRows(term) {
    var list = Object.keys(SPECIES).slice(1).map(id => SPECIES[id]).filter(s => s && s.baseStats && s.gen >= 1 && s.gen <= 9 && !s.hideFromList);
    if (term) list = list.filter(s => toID(s.name).indexOf(term) >= 0 || s.id.indexOf(term) >= 0 || String(s.num) === term);
    if (DEX_TYPEF && DEX_TYPEF.size) list = list.filter(s => (s.types || []).some(t => DEX_TYPEF.has(t)));
    var sc = DEX_SORT.col, dir = DEX_SORT.dir || 1, grouped = !sc;
    if (sc === "name") list.sort((a, b) => dir * a.name.localeCompare(b.name));
    else if (sc) list.sort((a, b) => (dir * (sc === "bst" ? b.bst - a.bst : b.baseStats[sc] - a.baseStats[sc])) || (a.num - b.num));
    else list.sort((a, b) => (a.num - b.num) || a.name.localeCompare(b.name));
    var out = ['<ul class="utilichart pokemon">', pokeSortRow()];
    var lastGen = -99;
    list.forEach(s => {
        if (grouped && s.gen !== lastGen) { lastGen = s.gen; out.push(`<li class="result"><h3>${GEN_NAMES[s.gen]}</h3></li>`); }
        out.push(pokeRow(s));
    });
    out.push("</ul>");
    return out.join("") + `<div class="dex-count">${list.length} Pokémon</div>`;
}
function moveRows(term) {
    var list = Object.keys(MOVES).map(id => MOVES[id]);
    if (term) list = list.filter(m => toID(m.name).indexOf(term) >= 0 || m.id.indexOf(term) >= 0);
    if (DEX_TYPEF && DEX_TYPEF.size) list = list.filter(m => DEX_TYPEF.has(m.type));
    var sc = DEX_SORT.col, dir = DEX_SORT.dir || 1;
    if (!sc || sc === "name") list.sort((a, b) => (sc ? dir : 1) * a.name.localeCompare(b.name));
    else if (sc === "type" || sc === "category") list.sort((a, b) => (dir * String(a[sc]).localeCompare(String(b[sc]))) || a.name.localeCompare(b.name));
    else list.sort((a, b) => (dir * ((b[sc] || 0) - (a[sc] || 0))) || a.name.localeCompare(b.name));
    var out = ['<ul class="utilichart moves">', moveSortRow()];
    list.forEach(m => out.push(moveRow(m)));
    out.push("</ul>");
    return out.join("") + `<div class="dex-count">${list.length} moves</div>`;
}
function abilityRows(term) {
    if (!_abilCounts) {
        _abilCounts = {};
        for (var sid in SPECIES) (SPECIES[sid].abilities || []).forEach(a => { _abilCounts[a] = (_abilCounts[a] || 0) + 1; });
    }
    var list = Object.keys(ABILITIES).map(id => ABILITIES[id]);
    if (term) list = list.filter(a => toID(a.name).indexOf(term) >= 0 || a.id.indexOf(term) >= 0);
    var sc = DEX_SORT.col, dir = DEX_SORT.dir || 1;
    if (sc === "count") list.sort((a, b) => (dir * ((_abilCounts[b.id] || 0) - (_abilCounts[a.id] || 0))) || a.name.localeCompare(b.name));
    else if (sc === "name") list.sort((a, b) => dir * a.name.localeCompare(b.name));
    else list.sort((a, b) => a.name.localeCompare(b.name));
    var out = ['<ul class="utilichart abilities">',
        '<li class="result"><div class="sortrow">' +
        `<button class="sortcol movenamesortcol${sc === "name" ? " cur" : ""}" data-sort="name">Name</button>` +
        `<button class="sortcol abilitydescsortcol" disabled>Description</button>` +
        `<button class="sortcol powersortcol${sc === "count" ? " cur" : ""}" data-sort="count">#</button>` +
        "</div></li>"];
    list.forEach(a => out.push(
        `<li class="result"><a href="#/dex/ability/${a.id}" data-target="push">` +
        `<span class="col namecol">${a.name}</span> ` +
        `<span class="col abilitydesccol">${((a.desc && a.desc.battle) || "").replace(/</g, "&lt;")}</span> ` +
        `<span class="col labelcol">${_abilCounts[a.id] || 0}</span> ` +
        `</a></li>`));
    out.push("</ul>");
    return out.join("") + `<div class="dex-count">${list.length} abilities</div>`;
}
function itemRows(term) {
    // .search is the Showdown-canonical-item allowlist stamped by extract.mjs (extractDex,
    // "items.js" section) - drops key items / mail / medicine / apricorns / quest items, keeps
    // held/battle items, berries, mega stones, evolution items, Poke Balls, and TM/HM.
    var list = Object.keys(ITEMS).filter(x => ITEMS[x].search).map(id => ITEMS[id]);
    if (term) list = list.filter(i => toID(i.name).indexOf(term) >= 0 || i.id.indexOf(term) >= 0);
    var sc = DEX_SORT.col, dir = DEX_SORT.dir || 1;
    list.sort((a, b) => dir * a.name.localeCompare(b.name));
    var out = ['<ul class="utilichart items">',
        '<li class="result"><div class="sortrow">' +
        `<button class="sortcol movenamesortcol${sc === "name" ? " cur" : ""}" data-sort="name">Name</button>` +
        `<button class="sortcol abilitydescsortcol" disabled>Description</button>` +
        "</div></li>"];
    list.forEach(i => out.push(
        `<li class="result"><a href="#/dex/item/${i.id}" data-target="push">` +
        `<span class="col iconcol"><img src="/img/dex/icon/items/${i.id}.png" alt="" onerror="this.style.visibility='hidden'"></span> ` +
        `<span class="col namecol">${i.name}</span> ` +
        `<span class="col abilitydesccol">${(i.desc || "").replace(/</g, "&lt;")}</span> ` +
        `</a></li>`));
    out.push("</ul>");
    return out.join("") + `<div class="dex-count">${list.length} items</div>`;
}
function locationRows(term) {
    var list = Object.keys(LOCATIONS).filter(x => LOCATIONS[x].search).map(id => LOCATIONS[id]);
    if (term) list = list.filter(l => l.id.indexOf(term) >= 0 || l.name.toLowerCase().indexOf(term) >= 0);
    var sc = DEX_SORT.col, dir = DEX_SORT.dir || 1;
    var nsp = l => new Set(l.encounters.map(e => e.species)).size;
    var byOrder = (a, b) => (a.order ?? 1e9) - (b.order ?? 1e9);
    if (sc === "count") list.sort((a, b) => (dir * (nsp(b) - nsp(a))) || byOrder(a, b));
    else if (sc === "locname") list.sort((a, b) => dir * a.name.localeCompare(b.name));
    else list.sort(byOrder);   // default: campaign progression order (data/Encounters.c order)
    var methodsOf = l => Array.from(new Set(l.encounters.map(e => e.method))).map(mm => (ENCOUNTER_METHODS[mm] ? ENCOUNTER_METHODS[mm].name : mm));
    var out = ['<ul class="utilichart encounters">',
        '<li class="result"><div class="sortrow">' +
        `<button class="sortcol movenamesortcol${sc === "locname" ? " cur" : ""}" data-sort="locname">Location</button>` +
        `<button class="sortcol abilitydescsortcol" disabled>Methods</button>` +
        `<button class="sortcol powersortcol${sc === "count" ? " cur" : ""}" data-sort="count">Species</button>` +
        "</div></li>"];
    list.forEach(l => out.push(
        `<li class="result"><a href="#/dex/location/${l.id}" data-target="push">` +
        `<span class="col namecol">${l.name}</span> ` +
        `<span class="col abilitydesccol">${methodsOf(l).join(", ")}</span> ` +
        `<span class="col labelcol">${nsp(l)}</span> ` +
        `</a></li>`));
    out.push("</ul>");
    return out.join("") + `<div class="dex-count">${list.length} locations</div>`;
}
function searchList(term) {
    if (!term) return `<div class="dex-hint">Type to search Pok&eacute;mon, moves, abilities, items, locations and natures.</div>`;
    var pool = [].concat(
        // same restriction speciesRows() applies to the Pokemon tab: drop hidden battle
        // forms / gen-4 injected slot-forms and anything outside the gen 1-9 range.
        Object.keys(SPECIES).slice(1).map(x => SPECIES[x]).filter(s => s && s.baseStats && s.gen >= 1 && s.gen <= 9 && !s.hideFromList).map(s => "species/" + s.id),
        Object.keys(MOVES).map(x => "move/" + x),
        Object.keys(ABILITIES).map(x => "ability/" + x),
        Object.keys(ITEMS).filter(x => ITEMS[x].search).map(x => "item/" + x),
        // same restriction locationRows() applies to the Locations tab: skip areas with no real encounters.
        Object.keys(LOCATIONS).filter(x => LOCATIONS[x].search).map(x => "location/" + x),
        Object.keys(NATURES).map(x => "nature/" + x)
    );
    function renderHit(t) {
        var ns = t.split("/")[0], id = t.split("/")[1], s;
        if (ns === "species") { s = SPECIES[id]; return `<li class="result"><a href="#/dex/${t}" data-target="push">${numAvail(id)}<span class="col iconcol"><img src="/img/dex/icon/species/${id}.png" alt="" onerror="this.style.visibility='hidden'"></span> <span class="col pokemonnamecol">${s.name}</span> <span class="col typecol">${(s.types || []).map(typeIcon).join("")}</span></a></li>`; }
        if (ns === "move") { s = MOVES[id]; return `<li class="result"><a href="#/dex/${t}" data-target="push"><span class="col movenamecol">${s.name}</span> <span class="col typecol">${typeIcon(s.type)}${catIcon(s.category)}</span> <span class="col movedesccol">${s.basePower > 1 ? s.basePower + " BP" : "Status"}</span></a></li>`; }
        if (ns === "ability") return `<li class="result"><a href="#/dex/${t}" data-target="push"><span class="col namecol">${ABILITIES[id].name}</span> <span class="col abilitydesccol">Ability</span></a></li>`;
        if (ns === "item") return `<li class="result"><a href="#/dex/${t}" data-target="push"><span class="col namecol">${ITEMS[id].name}</span> <span class="col abilitydesccol">Item</span></a></li>`;
        if (ns === "location") return `<li class="result"><a href="#/dex/${t}" data-target="push"><span class="col namecol">${LOCATIONS[id].name}</span> <span class="col abilitydesccol">Location</span></a></li>`;
        if (ns === "nature") { s = NATURES[id]; return `<li class="result"><a href="#/dex/${t}" data-target="push"><span class="col namecol">${s.name}</span> <span class="col abilitydesccol">${s.boostedStat !== s.nerfedStat ? `+${dex_STATS[s.boostedStat].name} / -${dex_STATS[s.nerfedStat].name}` : "Neutral Nature"}</span></a></li>`; }
    }
    // Grouped by category (own alphabetical block per group), not interleaved -
    // order mirrors the sub-nav tabs (Pokemon/Moves/Abilities/Locations), Items/Natures last since they have no tab of their own.
    var GROUPS = [["species", "Pokémon"], ["move", "Moves"], ["ability", "Abilities"], ["item", "Items"], ["location", "Locations"], ["nature", "Natures"]];
    // Undocumented shortcut: typing "all natures" (toID'd to "allnatures") lists every nature,
    // since no ordinary substring search term can surface all 25 at once.
    var matched = term === "allnatures"
        ? Object.keys(NATURES).sort((a, b) => NATURES[a].name.localeCompare(NATURES[b].name)).map(x => "nature/" + x)
        : pool.filter(t => t.split("/")[1].indexOf(term) >= 0);
    var out = ['<ul class="utilichart">'], total = 0;
    GROUPS.forEach(([ns, label]) => {
        var group = matched.filter(t => t.split("/")[0] === ns)
            .sort((a, b) => a.split("/")[1].localeCompare(b.split("/")[1]))
            .sort((a, b) => (b.split("/")[1].indexOf(term) === 0 ? 1 : 0) - (a.split("/")[1].indexOf(term) === 0 ? 1 : 0))
            .slice(0, 100);
        if (!group.length) return;
        out.push(`<li class="result"><h3>${label}</h3></li>`);
        group.forEach(t => { out.push(renderHit(t)); total++; });
    });
    out.push("</ul>");
    return out.join("") + `<div class="dex-count">${total} results</div>`;
}

function dexTypeFilterBar() {
    var $b = $(".dex-typefilter").empty();
    if (DEX_CAT !== "species" && DEX_CAT !== "moves") { $b.hide(); return; }
    $b.show();
    ["normal", "fire", "water", "electric", "grass", "ice", "fighting", "poison", "ground",
     "flying", "psychic", "bug", "rock", "ghost", "dragon", "dark", "steel", "fairy"].forEach(t => {
        var on = DEX_TYPEF && DEX_TYPEF.has(t);
        $b.append(`<span class="tf${on ? " on" : ""}" data-type="${t}">${typeIcon(t)}</span>`);
    });
    $b.find(".tf").on("click", function () {
        var t = $(this).attr("data-type");
        if (!DEX_TYPEF) DEX_TYPEF = new Set();
        if (DEX_TYPEF.has(t)) DEX_TYPEF.delete(t); else DEX_TYPEF.add(t);
        // dexRender() only redraws .dex-list-body - it never touches the filter chips
        // themselves, so the "on" (bright/outlined) state has to be applied here directly
        // or a click never visibly does anything even though the list is filtering correctly.
        $(this).toggleClass("on", DEX_TYPEF.has(t));
        dexRender();
    });
}

function dexRender() {
    var term = DEX_TERM, html;
    if (DEX_CAT === "species") html = speciesRows(term);
    else if (DEX_CAT === "moves") html = moveRows(term);
    else if (DEX_CAT === "abilities") html = abilityRows(term);
    else if (DEX_CAT === "items") html = itemRows(term);
    else if (DEX_CAT === "locations") html = locationRows(term);
    else html = searchList(term);
    var $body = $(".dex-list-body").html(html);
    $body.find(".sortcol.cur[data-sort]").attr("data-dir", DEX_SORT.dir === -1 ? "asc" : "desc");
    $body.find("button.sortcol[data-sort]").on("click", function () {
        var k = $(this).attr("data-sort");
        // 3-state cycle per column: 1st click = primary dir (numbers high→low, text A→Z),
        // 2nd click = reversed, 3rd click = clear (back to the list's default order).
        if (DEX_SORT.col !== k) { DEX_SORT.col = k; DEX_SORT.dir = 1; }
        else if (DEX_SORT.dir === 1) { DEX_SORT.dir = -1; }
        else { DEX_SORT.col = ""; DEX_SORT.dir = 1; }
        dexRender();
    });
    $body.find("li.result > a").on("click", function (e) {
        e.preventDefault();
        window.location = $(this).attr("href");
    });
}

function showDexList() {
    if (window.DexSpriteVM) DexSpriteVM.stop();
    $(".dex-info, .dex-back").addClass("hide");
    $(".dex-list-view").removeClass("hide");
    LAST_DEX_ENTRY = "";   // back on the list -> re-entering the dex tab shows the list, not the last panel
}
function showDexDetail() {
    $(".dex-list-view").addClass("hide");
    $(".dex-info, .dex-back").removeClass("hide");
}

// opening a detail entry swaps the list view out for the PKCalc-style panel
(function () {
    var orig = loadDexEntry;
    loadDexEntry = function (entryID) {
        if (window.DexSpriteVM) DexSpriteVM.stop();   // species case restarts it; other namespaces leave it off
        try { orig(entryID); } catch (e) { console.error("dex entry render error:", e); }
        showDexDetail();
    };
})();

$(document).ready(function () {
    $("input[name=filter]").on("change", function () {
        DEX_CAT = $(this).val() || "all";
        DEX_SORT = { col: "", dir: 1 };
        DEX_TYPEF = null;
        dexTypeFilterBar();
        dexRender();
    });
    $(".dex-searchbar").attr("placeholder", "Search Pokémon, moves, abilities, items, encounters, natures…").on("input", function () {
        DEX_TERM = toID($(this).val());
        dexRender();
    });
    $(".dex-back").on("click", function () {
        // Pop one level of history (move -> species -> list) when there's a trail to
        // walk back through; navigate() handles the view swap on the resulting hashchange.
        if (typeof DEX_TRAIL !== "undefined" && DEX_TRAIL.length >= 2) { history.back(); return; }
        // Deep-linked straight into a panel (no trail) -> just show the list.
        showDexList();
        if (location.hash.indexOf("#/dex") === 0) { try { history.replaceState(null, "", "#/dex"); } catch (e) {} }
        // replaceState doesn't fire hashchange, so navigate()'s LAST_HASH still points at the
        // entry we just closed -> re-clicking the same row would be deduped away. Reset it.
        if (typeof LAST_HASH !== "undefined") LAST_HASH = "#/dex";
        if (typeof DEX_TRAIL !== "undefined") DEX_TRAIL = [];
        LAST_DEX_ENTRY = "";
    });
    $("#all").prop("checked", true);
    DEX_CAT = "all";
    dexTypeFilterBar();
    dexRender();
});
