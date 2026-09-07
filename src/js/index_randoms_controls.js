var PC_HANDLER = function () {
	if (NO_CALC) return;
	setTimeout(performCalculations, 0);
};
var damageResults;

$("#p2 .ability").bind("keyup change", function () {
	autosetWeather($(this).val(), 1);
	autosetTerrain($(this).val(), 1);
});

$("#p2 .item").bind("keyup change", function () {
	autosetStatus("#p2", $(this).val());
});

var resultLocations = [[], []];
for (var i = 0; i < 4; i++) {
	resultLocations[0].push({
		"move": "#resultMoveL" + (i + 1),
		"damage": "#resultDamageL" + (i + 1)
	});
	resultLocations[1].push({
		"move": "#resultMoveR" + (i + 1),
		"damage": "#resultDamageR" + (i + 1)
	});
}

// Move button label. Hidden Power shows its resolved type, e.g. "HP Fire".
function moveButtonLabel(move) {
	var label = move.originalName.replace("Hidden Power", "HP");
	if (label === "HP" && move.type) label += " " + move.type;
	return label;
}

function performCalculations() {
	var p1info = $("#p1");
	var p2info = $("#p2");
	var p1 = createPokemon(p1info);
	var p2 = createPokemon(p2info);
	var p1field = createField();
	var p2field = p1field.clone().swap();

	damageResults = calculateAllMoves(gen, p1, p1field, p2, p2field);
	p1 = damageResults[0][0].attacker;
	p2 = damageResults[1][0].attacker;
	var battling = [p1, p2];
	p1.maxDamages = [];
	p2.maxDamages = [];
	p1info.find(".sp .totalMod").text(p1.stats.spe);
	p2info.find(".sp .totalMod").text(p2.stats.spe);
	var fastestSide = p1.stats.spe > p2.stats.spe ? 0 : p1.stats.spe === p2.stats.spe ? "tie" : 1;

	$(".total").removeClass("boosted nerfed");
	for (var i = 0; i < 2; i++) {
		var nature = NATURES[toID(battling[i].nature)];
		var boostedStat = dex_STATS[nature.boostedStat];
		var nerfedStat = dex_STATS[nature.nerfedStat];
		if (boostedStat !== nerfedStat) {
			$(`#p${i + 1} .${boostedStat.shortId} .total`).addClass("boosted");
			$(`#p${i + 1} .${nerfedStat.shortId} .total`).addClass("nerfed");
		}
	}

	if (fastestSide == "tie") $(`.speed-info`).html(`<img src="/img/calc/icon/tie.svg" title="Speed Tie">`);
	else {
		$(`#p${fastestSide ? 2 : 1} .speed-info`).html(`<img src="/img/calc/icon/faster.svg" title="Faster">`);
		$(`#p${fastestSide ? 1 : 2} .speed-info`).html(`<img src="/img/calc/icon/slower.svg" title="Slower">`);
	}

	var result, maxDamage;
	var bestResult;
	var zProtectAlerted = false;
	for (var i = 0; i < 4; i++) {
		// P1
		result = damageResults[0][i];
		// range() is already the full total across all hits — don't multiply by .hits
		// again or multi-hit moves get over-ranked as the "best move".
		maxDamage = result.range()[1];
		if (!zProtectAlerted && maxDamage > 0 && p1.item.indexOf(" Z") === -1 && p1field.defenderSide.isProtected && p1.moves[i].isZ) {
			alert('Although only possible while hacking, Z-Moves fully damage through protect without a Z-Crystal');
			zProtectAlerted = true;
		}
		p1.maxDamages.push({moveOrder: i, maxDamage: maxDamage});
		p1.maxDamages.sort(function (firstMove, secondMove) {
			return secondMove.maxDamage - firstMove.maxDamage;
		});
		$(resultLocations[0][i].move + " + label").text(moveButtonLabel(p1.moves[i]));
		$(resultLocations[0][i].damage).text(result.moveDesc(notation));

		// P2
		result = damageResults[1][i];
		maxDamage = result.range()[1];
		if (!zProtectAlerted && maxDamage > 0 && p2.item.indexOf(" Z") === -1 && p2field.defenderSide.isProtected && p2.moves[i].isZ) {
			alert('Although only possible while hacking, Z-Moves fully damage through protect without a Z-Crystal');
			zProtectAlerted = true;
		}
		p2.maxDamages.push({moveOrder: i, maxDamage: maxDamage});
		p2.maxDamages.sort(function (firstMove, secondMove) {
			return secondMove.maxDamage - firstMove.maxDamage;
		});
		$(resultLocations[1][i].move + " + label").text(moveButtonLabel(p2.moves[i]));
		$(resultLocations[1][i].damage).text(result.moveDesc(notation));

		// BOTH
		var bestMove;
		if (fastestSide === "tie") {
			// Technically the order should be random in a speed tie, but this non-determinism makes manual testing more difficult.
			// battling.sort(function () { return 0.5 - Math.random(); });
			bestMove = battling[0].maxDamages[0].moveOrder;
			var chosenPokemon = battling[0] === p1 ? "0" : "1";
			bestResult = $(resultLocations[chosenPokemon][bestMove].move);
		} else {
			bestMove = battling[fastestSide].maxDamages[0].moveOrder;
			bestResult = $(resultLocations[fastestSide][bestMove].move);
		}
	}
	if ($('.locked-move').length) {
		bestResult = $('.locked-move');
	} else {
		stickyMoves.setSelectedMove(bestResult.prop("id"));
	}
	bestResult.prop("checked", true);
	bestResult.change();
	$("#resultHeaderL").text(p1.name + "'s Moves (select one to show detailed results)");
	$("#resultHeaderR").text(p2.name + "'s Moves (select one to show detailed results)");
	applyIconColors();
	calcExpDropped();
}

$(".result-move").change(function () {
	if (damageResults) {
		var result = findDamageResult($(this));
		if (result) {
			var desc = result.fullDesc(notation, false);
			if (desc.indexOf('--') === -1) desc += ' -- possibly the worst move ever';
			$("#mainResult").text(desc);
			$("#damageValues").text("Possible damage amounts: (" + displayDamageHits(result.damage) + ")");
			if (result.move.recoil && !result.attacker.hasAbility("Rock Head") && (result.damage > 0 || result.damage[0] > 0)) {
				$("#recoilValues").show().text("Possible recoil amounts: (" + displayRecoilHits(result.damage, result.move.recoil, result.defender.rawStats.hp) + ")");
			} else {
				$("#recoilValues").hide();
			}
			if (result.move.drain && (result.damage > 0 || result.damage[0] > 0)) {
				if (result.defender.hasAbility("Liquid Ooze") && !result.move.named("Dream Eater")) {
					$("#drainValues").show().text("Possible recoil amounts: (" + displayRecoilHits(result.damage, result.move.drain, result.defender.rawStats.hp) + ")");
				} else {
					$("#drainValues").show().text("Possible drain amounts: (" + displayRecoilHits(result.damage, result.move.drain, result.defender.rawStats.hp) + ")");
				}
			} else {
				$("#drainValues").hide();
			}
		}
	}
});

function displayDamageHits(damage) {
	// Fixed Damage
	if (typeof damage === 'number') return damage;
	// Standard Damage
	if (damage.length > 2) return damage.join(', ');
	// Fixed Parental Bond Damage
	if (typeof damage[0] === 'number' && typeof damage[1] === 'number') {
		return '1st Hit: ' + damage[0] + '; 2nd Hit: ' + damage[1];
	}
	// Parental Bond Damage
	return '1st Hit: ' + damage[0].join(', ') + '; 2nd Hit: ' + damage[1].join(', ');
}

function displayRecoilHits(damage, recoil, cap) {
	// Fixed Damage
	if (typeof damage === 'number') return Math.max(Math.floor(Math.min(damage, cap) * recoil[0] / recoil[1]), 1);
	// Standard Damage
	if (damage.length > 2) return damage.map(x => Math.max(Math.floor(Math.min(x, cap) * recoil[0] / recoil[1]), 1)).join(', ');
}

function findDamageResult(resultMoveObj) {
	var selector = "#" + resultMoveObj.attr("id");
	for (var i = 0; i < resultLocations.length; i++) {
		for (var j = 0; j < resultLocations[i].length; j++) {
			if (resultLocations[i][j].move === selector) {
				return damageResults[i][j];
			}
		}
	}
}

function checkStatBoost(p1, p2) {
	if ($('#StatBoostL').prop("checked")) {
		for (var stat in p1.boosts) {
			if (stat === 'hp') continue;
			p1.boosts[stat] = Math.min(6, p1.boosts[stat] + 1);
		}
	}
	if ($('#StatBoostR').prop("checked")) {
		for (var stat in p2.boosts) {
			if (stat === 'hp') continue;
			p2.boosts[stat] = Math.min(6, p2.boosts[stat] + 1);
		}
	}
}

function calculateAllMoves(gen, p1, p1field, p2, p2field) {
	checkStatBoost(p1, p2);
	var results = [[], []];
	for (var i = 0; i < 4; i++) {
		results[0][i] = calc.calculate(gen, p1, p2, p1.moves[i], p1field);
		results[1][i] = calc.calculate(gen, p2, p1, p2.moves[i], p2field);
	}
	return results;
}

$(document).ready(function () {
	var params = new URLSearchParams(window.location.search);
	var importParam = params.get('import');
	if (importParam) {
		try {
			var decodedImport = atob(importParam); // Decode base64
			$('.import-team-text').val(decodedImport); // Set value to text area
		} catch (e) {
			console.error('Failed to decode Import parameter:', e);
		}
	}

	$(".calc-trigger").bind("change keyup", PC_HANDLER);
	performCalculations();
});

/* Click-to-copy function */
$("#mainResult").click(function () {
	navigator.clipboard.writeText($("#mainResult").text()).then(function () {
		document.getElementById('tooltipText').style.visibility = 'visible';
		setTimeout(function () {
			document.getElementById('tooltipText').style.visibility = 'hidden';
		}, 1500);
	});
});
