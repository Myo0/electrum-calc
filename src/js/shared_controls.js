NO_CALC = true;

if (!Array.prototype.indexOf) {
	Array.prototype.indexOf = function (searchElement, fromIndex) { // eslint-disable-line no-extend-native
		var k;
		if (this == null) {
			throw new TypeError('"this" equals null or n is undefined');
		}
		var O = Object(this);
		var len = O.length >>> 0;
		if (len === 0) {
			return -1;
		}
		var n = +fromIndex || 0;
		if (Math.abs(n) === Infinity) {
			n = 0;
		}
		if (n >= len) {
			return -1;
		}
		k = Math.max(n >= 0 ? n : len - Math.abs(n), 0);
		while (k < len) {
			if (k in O && O[k] === searchElement) {
				return k;
			}
			k++;
		}
		return -1;
	};
}

function startsWith(string, target) {
	return (string || '').slice(0, target.length) === target;
}

function endsWith(string, target) {
	return (string || '').slice(-target.length) === target;
}

var LEGACY_STATS_RBY = ["hp", "at", "df", "sl", "sp"];
var LEGACY_STATS_GSC = ["hp", "at", "df", "sa", "sd", "sp"];
var LEGACY_STATS = [[], LEGACY_STATS_RBY, LEGACY_STATS_GSC, LEGACY_STATS_GSC, LEGACY_STATS_GSC, LEGACY_STATS_GSC, LEGACY_STATS_GSC, LEGACY_STATS_GSC, LEGACY_STATS_GSC, LEGACY_STATS_GSC];
var HIDDEN_POWER_REGEX = /Hidden Power (\w*)/;

var CALC_STATUS = {
	'Healthy': '',
	'Paralyzed': 'par',
	'Poisoned': 'psn',
	'Badly Poisoned': 'tox',
	'Burned': 'brn',
	'Asleep': 'slp',
	'Frozen': 'frz'
};

function legacyStatToStat(st) {
	switch (st) {
	case 'hp':
		return "hp";
	case 'at':
		return "atk";
	case 'df':
		return "def";
	case 'sa':
		return "spa";
	case 'sd':
		return "spd";
	case 'sp':
		return "spe";
	case 'sl':
		return "spc";
	}
}

// input field validation
var bounds = {
	"level": [0, 100],
	"base": [1, 255],
	"evs": [0, 252],
	"ivs": [0, 31],
	"dvs": [0, 15],
	"move-bp": [0, 65535]
};
for (var bounded in bounds) {
	attachValidation(bounded, bounds[bounded][0], bounds[bounded][1]);
}
function attachValidation(clazz, min, max) {
	$("." + clazz).keyup(function () {
		validate($(this), min, max);
	});
}
function validate(obj, min, max) {
	obj.val(Math.max(min, Math.min(max, ~~obj.val())));
}

$("input:radio[name='format']").change(function () {
	var gameType = $("input:radio[name='format']:checked").val();
	if (gameType === 'Singles') {
		$("input:checkbox[name='ruin']:checked").prop("checked", false);
	}
	$(".format-specific." + gameType.toLowerCase()).each(function () {
		if ($(this).hasClass("gen-specific") && !$(this).hasClass("g" + gen)) {
			return;
		}
		$(this).show();
	});
	$(".format-specific").not("." + gameType.toLowerCase()).hide();
});

var defaultLevel = 100;

// auto-calc stats and current HP on change
$(".level").bind("keyup change", function () {
	var poke = $(this).closest(".poke-info");
	calcHP(poke);
	calcStats(poke);
});
$(".nature").bind("keyup change", function () {
	calcStats($(this).closest(".poke-info"));
});
$(".hp .base, .hp .evs, .hp .ivs").bind("keyup change", function () {
	calcHP($(this).closest(".poke-info"));
});
$(".at .base, .at .evs, .at .ivs").bind("keyup change", function () {
	calcStat($(this).closest(".poke-info"), 'at');
});
$(".df .base, .df .evs, .df .ivs").bind("keyup change", function () {
	calcStat($(this).closest(".poke-info"), 'df');
});
$(".sa .base, .sa .evs, .sa .ivs").bind("keyup change", function () {
	calcStat($(this).closest(".poke-info"), 'sa');
});
$(".sd .base, .sd .evs, .sd .ivs").bind("keyup change", function () {
	calcStat($(this).closest(".poke-info"), 'sd');
});
$(".sp .base, .sp .evs, .sp .ivs").bind("keyup change", function () {
	calcStat($(this).closest(".poke-info"), 'sp');
});
$(".sl .base").keyup(function () {
	calcStat($(this).closest(".poke-info"), 'sl');
});
$(".at .dvs").keyup(function () {
	var poke = $(this).closest(".poke-info");
	calcStat(poke, 'at');
	poke.find(".hp .dvs").val(getHPDVs(poke));
	calcHP(poke);
});
$(".df .dvs").keyup(function () {
	var poke = $(this).closest(".poke-info");
	calcStat(poke, 'df');
	poke.find(".hp .dvs").val(getHPDVs(poke));
	calcHP(poke);
});
$(".sa .dvs").keyup(function () {
	var poke = $(this).closest(".poke-info");
	calcStat(poke, 'sa');
	poke.find(".sd .dvs").val($(this).val());
	calcStat(poke, 'sd');
	poke.find(".hp .dvs").val(getHPDVs(poke));
	calcHP(poke);
});
$(".sp .dvs").keyup(function () {
	var poke = $(this).closest(".poke-info");
	calcStat(poke, 'sp');
	poke.find(".hp .dvs").val(getHPDVs(poke));
	calcHP(poke);
});
$(".sl .dvs").keyup(function () {
	var poke = $(this).closest(".poke-info");
	calcStat(poke, 'sl');
	poke.find(".hp .dvs").val(getHPDVs(poke));
	calcHP(poke);
});

function getForcedTeraType(pokemonName) {
	if (startsWith(pokemonName, "Ogerpon-Cornerstone")) {
		return "Rock";
	} else if (startsWith(pokemonName, "Ogerpon-Hearthflame")) {
		return "Fire";
	} else if (pokemonName === "Ogerpon" || startsWith(pokemonName, "Ogerpon-Teal")) {
		return "Grass";
	} else if (startsWith(pokemonName, "Ogerpon-Wellspring")) {
		return "Water";
	} else if (startsWith(pokemonName, "Terapagos")) {
		return "Stellar";
	}
	return null;
}

function getHPDVs(poke) {
	return (~~poke.find(".at .dvs").val() % 2) * 8 +
(~~poke.find(".df .dvs").val() % 2) * 4 +
(~~poke.find(".sp .dvs").val() % 2) * 2 +
(~~poke.find(gen === 1 ? ".sl .dvs" : ".sa .dvs").val() % 2);
}

function calcStats(poke) {
	for (var i = 0; i < LEGACY_STATS[gen].length; i++) {
		calcStat(poke, LEGACY_STATS[gen][i]);
	}
}

function calcCurrentHP(poke, max, percent, skipDraw) {
	var current = Math.round(Number(percent) * Number(max) / 100);
	poke.find(".current-hp").val(current);
	if (!skipDraw) drawHealthBar(poke, max, current);
	return current;
}
function calcPercentHP(poke, max, current, skipDraw) {
	var percent = Math.round(100 * Number(current) / Number(max));
	if (percent === 0 && current > 0) {
		percent = 1;
	} else if (percent === 100 & current < max) {
		percent = 99;
	}

	poke.find(".percent-hp").val(percent);
	if (!skipDraw) drawHealthBar(poke, max, current);
	return percent;
}
function drawHealthBar(poke, max, current) {
	var fillPercent = 100 * current / max;
	var fillColor = fillPercent > 50 ? "green" : fillPercent > 20 ? "yellow" : "red";

	var healthbar = poke.find(".hpbar");
	healthbar.addClass("hp-" + fillColor);
	var unwantedColors = ["green", "yellow", "red"];
	unwantedColors.splice(unwantedColors.indexOf(fillColor), 1);
	for (var i = 0; i < unwantedColors.length; i++) {
		healthbar.removeClass("hp-" + unwantedColors[i]);
	}
	healthbar.css("background", "linear-gradient(to right, " + fillColor + " " + fillPercent + "%, white 0%");
}
// TODO: these HP inputs should really be input type=number with min=0, step=1, constrained by max=maxHP or 100
$(".current-hp").keyup(function () {
	var max = $(this).parent().children(".max-hp").text();
	validate($(this), 0, max);
	var current = $(this).val();
	calcPercentHP($(this).parent(), max, current);
});
$(".percent-hp").keyup(function () {
	var max = $(this).parent().children(".max-hp").text();
	validate($(this), 0, 100);
	var percent = $(this).val();
	calcCurrentHP($(this).parent(), max, percent);
});

$(".ability").bind("keyup change", function () {
	var ability = $(this).closest(".poke-info").find(".ability").val();

	for (var i = 1; i <= 4; i++) {
		var moveSelector = ".move" + i;
		var moveHits = 3;

		var moveName = $(this).closest(".poke-info").find(moveSelector).find(".select2-chosen").text();
		var move = moves[moveName] || moves['(No Move)'];
		if (move.multiaccuracy) {
			moveHits = move.multihit;
		} else if (ability === 'Skill Link') {
			moveHits = 5;
		} else if ($(this).closest(".poke-info").find(".item").val() === 'Loaded Dice') {
			moveHits = 4;
		}
		$(this).closest(".poke-info").find(moveSelector).find(".move-hits").val(moveHits);
	}

	var TOGGLE_ABILITIES = ['Flash Fire', 'Intimidate', 'Illuminate', 'Minus', 'Plus', 'Unburden', 'Stakeout', 'Teraform Zero'];

	if (TOGGLE_ABILITIES.indexOf(ability) >= 0) {
		$(this).closest(".poke-info").find(".abilityToggle").show();
	} else {
		$(this).closest(".poke-info").find(".abilityToggle").hide();
	}
	// Electrum: Slow Start ramps up gradually (50% -> 62.5% -> 75% -> 87.5% -> normal) instead
	// of a flat on/off penalty, so it gets its own turn-stage selector, not the plain toggle.
	if (ability === "Slow Start") {
		$(this).closest(".poke-info").find(".slowStartStage").show();
	} else {
		$(this).closest(".poke-info").find(".slowStartStage").val("0").hide();
	}
	var boostedStat = $(this).closest(".poke-info").find(".boostedStat");

	if (ability === "Protosynthesis" || ability === "Quark Drive") {
		boostedStat.show();
		autosetQP($(this).closest(".poke-info"));
	} else {
		boostedStat.val("");
		boostedStat.hide();
	}

	if (ability === "Supreme Overlord") {
		$(this).closest(".poke-info").find(".alliesFainted").show();
	} else {
		$(this).closest(".poke-info").find(".alliesFainted").val('0');
		$(this).closest(".poke-info").find(".alliesFainted").hide();

	}
});

function autosetQP(pokemon) {
	var currentWeather = $("input:radio[name='weather']:checked").val();
	var currentTerrain = $("input:checkbox[name='terrain']:checked").val() || "No terrain";

	var item = pokemon.find(".item").val();
	var ability = pokemon.find(".ability").val();
	var boostedStat = pokemon.find(".boostedStat").val();

	if (!boostedStat || boostedStat === "auto") {
		if (
			(item === "Booster Energy") ||
			(ability === "Protosynthesis" && currentWeather === "Sun") ||
			(ability === "Quark Drive" && currentTerrain === "Electric")
		) {
			pokemon.find(".boostedStat").val("auto");
		} else {
			pokemon.find(".boostedStat").val("");
		}
	}
}

$("#p1 .ability").bind("keyup change", function () {
	autosetWeather($(this).val(), 0);
	autosetTerrain($(this).val(), 0);
	autosetQP($(this).closest(".poke-info"));
});

$("input[name='weather']").change(function () {
	var allPokemon = $('.poke-info');
	allPokemon.each(function () {
		autosetQP($(this));
	});
});

function autosetWeather(ability, i) {
	switch (ability) {
		case "Drought":
			$("#sun").prop("checked", true);
			break;
		case "Drizzle":
			$("#rain").prop("checked", true);
			break;
		case "Sand Stream":
			$("#sand").prop("checked", true);
			break;
		case "Snow Warning":
			$("#snow").prop("checked", true);
			break;
		default:
			// $("input:radio[name='weather'][value='']").prop("checked", true);
			break;
	}
}

$("input[name='terrain']").change(function () {
	var allPokemon = $('.poke-info');
	allPokemon.each(function () {
		autosetQP($(this));
	});
});

var lastManualTerrain = "";
var lastAutoTerrain = ["", ""];
function autosetTerrain(ability, i) {
	var currentTerrain = $("input:checkbox[name='terrain']:checked").val() || "No terrain";
	if (lastAutoTerrain.indexOf(currentTerrain) === -1) {
		lastManualTerrain = currentTerrain;
		lastAutoTerrain[1 - i] = "";
	}
	// terrain input uses checkbox instead of radio, need to uncheck all first
	$("input:checkbox[name='terrain']:checked").prop("checked", false);
	switch (ability) {
	case "Electric Surge":
	case "Hadron Engine":
		lastAutoTerrain[i] = "Electric";
		$("#electric").prop("checked", true);
		break;
	case "Grassy Surge":
		lastAutoTerrain[i] = "Grassy";
		$("#grassy").prop("checked", true);
		break;
	case "Misty Surge":
		lastAutoTerrain[i] = "Misty";
		$("#misty").prop("checked", true);
		break;
	case "Psychic Surge":
		lastAutoTerrain[i] = "Psychic";
		$("#psychic").prop("checked", true);
		break;
	default:
		lastAutoTerrain[i] = "";
		var newTerrain = lastAutoTerrain[1 - i] !== "" ? lastAutoTerrain[1 - i] : lastManualTerrain;
		if ("No terrain" !== newTerrain) {
			$("input:checkbox[name='terrain'][value='" + newTerrain + "']").prop("checked", true);
		}
		break;
	}
}

$("#p1 .item").bind("keyup change", function () {
	autosetStatus("#p1", $(this).val());
});

function autosetStatus(p, item) {
	if (item === "Flame Orb") {
		$(p + " .status").val("Burned");
		$(p + " .status").change();
	} else if (item === "Toxic Orb") {
		$(p + " .status").val("Badly Poisoned");
		$(p + " .status").change();
	}
}

$(".status").bind("keyup change", function () {
	if ($(this).val() === 'Badly Poisoned') {
		$(this).parent().children(".toxic-counter").show();
	} else {
		$(this).parent().children(".toxic-counter").hide();
	}
});

var lockerMove = "";
// auto-update move details on select
$(".move-selector").change(function () {
	var moveName = $(this).val();
	var move = moves[moveName] || moves['(No Move)'];
	var moveGroupObj = $(this).parent();
	moveGroupObj.children(".move-bp").val(move.bp);
	/*var m = moveName.match(HIDDEN_POWER_REGEX);
	if (m) {
		var pokeObj = $(this).closest(".poke-info");
		var pokemon = createPokemon(pokeObj);
		var actual = calc.Stats.getHiddenPower(GENERATION, pokemon.ivs);
		if (actual.type !== m[1]) {
			var hpIVs = calc.Stats.getHiddenPowerIVs(GENERATION, m[1]);
			if (hpIVs && gen < 7) {
				for (var i = 0; i < LEGACY_STATS[gen].length; i++) {
					var legacyStat = LEGACY_STATS[gen][i];
					var stat = legacyStatToStat(legacyStat);
					pokeObj.find("." + legacyStat + " .ivs").val(hpIVs[stat] !== undefined ? hpIVs[stat] : 31);
					pokeObj.find("." + legacyStat + " .dvs").val(hpIVs[stat] !== undefined ? calc.Stats.IVToDV(hpIVs[stat]) : 15);
				}
				if (gen < 3) {
					var hpDV = calc.Stats.getHPDV({
						atk: pokeObj.find(".at .ivs").val(),
						def: pokeObj.find(".df .ivs").val(),
						spe: pokeObj.find(".sp .ivs").val(),
						spc: pokeObj.find(".sa .ivs").val()
					});
					pokeObj.find(".hp .ivs").val(calc.Stats.DVToIV(hpDV));
					pokeObj.find(".hp .dvs").val(hpDV);
				}
				pokeObj.change();
				moveGroupObj.children(".move-bp").val(gen >= 6 ? 60 : 70);
			}
		} else {
			moveGroupObj.children(".move-bp").val(actual.power);
		}
	}*/
	$(this).attr('data-prev', moveName);
	moveGroupObj.children(".move-type").val(move.type);
	moveGroupObj.children(".move-cat").val(move.category);
	moveGroupObj.children(".move-crit").prop("checked", move.willCrit === true);

	var stat = move.category === 'Special' ? 'spa' : 'atk';
	var dropsStats =
		move.self && move.self.boosts && move.self.boosts[stat] && move.self.boosts[stat] < 0;
	if (Array.isArray(move.multihit) || (!isNaN(move.multihit) && move.multiaccuracy)) {
		moveGroupObj.children(".stat-drops").hide();
		moveGroupObj.children(".move-hits").empty();
		if (!isNaN(move.multihit)) {
			for (var i = 1; i <= move.multihit; i++) {
				moveGroupObj.children(".move-hits").append("<option value=" + i + ">" + i + " hits</option>");
			}
		} else {
			for (var i = 1; i <= move.multihit[1]; i++) {
				moveGroupObj.children(".move-hits").append("<option value=" + i + ">" + i + " hits</option>");
			}
		}
		moveGroupObj.children(".move-hits").show();
		var pokemon = $(this).closest(".poke-info");

		var moveHits = 3;
		if (move.multiaccuracy) {
			moveHits = move.multihit;
		} else if (pokemon.find('.ability').val() === 'Skill Link') {
			moveHits = 5;
		} else if (pokemon.find(".item").val() === 'Loaded Dice') {
			moveHits = 4;
		}

		moveGroupObj.children(".move-hits").val(moveHits);
	} else if (dropsStats) {
		moveGroupObj.children(".move-hits").hide();
		moveGroupObj.children(".stat-drops").show();
	} else {
		moveGroupObj.children(".move-hits").hide();
		moveGroupObj.children(".stat-drops").hide();
	}
	if (moveName == "Magnitude") {
		moveGroupObj.children(".present-bp, .transform").hide();
		moveGroupObj.children(".magnitude-bp").show().val(70).change();
		moveGroupObj.children(".move-bp").prop("disabled", true);
	} else if (moveName == "Present") {
		moveGroupObj.children(".magnitude-bp, .transform").hide();
		moveGroupObj.children(".present-bp").show().val(40).change();
		moveGroupObj.children(".move-bp").prop("disabled", true);
	// } else if (moveName == "Transform") {
	// 	moveGroupObj.children(".magnitude-bp, .present-bp").hide();
	// 	moveGroupObj.children(".transform").show();
	// 	moveGroupObj.children(".move-bp").prop("disabled", false);
	} else {
		moveGroupObj.children(".magnitude-bp, .present-bp, .transform").hide();
		moveGroupObj.children(".move-bp").prop("disabled", false);
	}
	if ($.map($("select.move-selector"), x => x.value).includes("Nature Power")) $(".nature-power").show();
	else $(".nature-power").hide();
	
	if (moveName == "Hidden Power") {
		var pokemon = createPokemon($(this).closest(".poke-info"));
		var hiddenPower = calc.Stats.getHiddenPower(GENERATION, pokemon.ivs);
		moveGroupObj.children(".move-type").val(hiddenPower.type).change();
		moveGroupObj.children(".move-bp").val(hiddenPower.power).change();
	}
});

$(".magnitude-bp, .present-bp").on("change", function() {
	$(this).siblings(".move-bp").val($(this).val());
});

$(".transform").on("click", function() {
	var transformer = $(this).closest(".poke-info");
	var target = $(transformer.attr("id") === "p1" ? "#p2" : "#p1");
	transformer.siblings().find(".forme").parent().replaceWith(target.siblings().find(".forme").parent());
	transformer.find(".type1").val(target.find(".type1").val());
	transformer.find(".type2").val(target.find(".type2").val());
	for (i = 0; i < LEGACY_STATS[gen].length; i++) {
		var stat = LEGACY_STATS[gen][i];
		if (stat === "hp") continue;
		transformer.find("." + stat + " .evs").val(target.find("." + stat + " .evs").val());
	}
	calcStats(transformer);
	for (i = 0; i < 4; i++) {
		var move = target.find(".move" + (i + 1) + " select.move-selector").val();
		if (move.startsWith("Hidden Power")) {
			var pokemon = createPokemon(transformer);
			var ivs = {};
			for (var j = 0; j <= LEGACY_STATS[9].length; j++) {
				var s = LEGACY_STATS[9][j];
				ivs[legacyStatToStat(s)] = (pokemon.ivs && pokemon.ivs[s]) || 31;
			}
			
			var expectedType = calc.Stats.getHiddenPower(GENERATION, ivs).type;
			move = "Hidden Power " + expectedType;
		}
		setSelectValueIfValid(transformer.find(".move" + (i + 1) + " select.move-selector"), move, "(No Move)");
		transformer.find(".move" + (i + 1) + " select.move-selector").change();
	}
	transformer.find(".ability").val(target.find(".ability").val());
	transformer.find(".ability").change();
	transformer.find(".gender").parent().replaceWith(target.find(".gender").parent().clone());
	transformer.find(".gender").val(target.find(".gender").val());
});

$(".item").change(function () {
	var itemName = $(this).val();
	var pokeInfo = $(this).closest(".poke-info");
	// Electrum: Heat/Damp/Icy Rock switch Castform's form the same way weather does (see the
	// Forecast rework) -- auto-select the matching forme so the displayed type/base stats match
	// what the calc will actually use, without requiring a manual forme switch too.
	var rockForme = itemName === "Heat Rock" ? "Castform-Sunny"
		: itemName === "Damp Rock" ? "Castform-Rainy"
		: itemName === "Icy Rock" ? "Castform-Snowy" : null;
	if (rockForme) {
		var formeSelect = pokeInfo.find(".forme");
		if (pokeInfo.find(".ability").val() === "Forecast" && formeSelect.val() !== rockForme
			&& formeSelect.children("option[value='" + rockForme + "']").length) {
			formeSelect.val(rockForme).change();
		}
	}
	var $metronomeControl = $(this).closest('.poke-info').find('.metronome');
	if (itemName === "Metronome") {
		$metronomeControl.val("0");
		$metronomeControl.show();
	} else {
		$metronomeControl.hide();
	}

	for (var i = 1; i <= 4; i++) {
		var moveSelector = ".move" + i;
		var moveHits = 3;

		var moveName = $(this).closest(".poke-info").find(moveSelector).find(".select2-chosen").text();
		var move = moves[moveName] || moves['(No Move)'];
		if (move.multiaccuracy) {
			moveHits = move.multihit;
		} else if ($(this).closest(".poke-info").find(".ability").val() === 'Skill Link') {
			moveHits = 5;
		} else if ($(this).closest(".poke-info").find(".item").val() === 'Loaded Dice') {
			moveHits = 4;
		}
		$(this).closest(".poke-info").find(moveSelector).find(".move-hits").val(moveHits);
	}

	autosetQP($(this).closest(".poke-info"));
});

// auto-update set details on select
$(".set-selector").change(function () {
	NO_CALC = true;
	var fullSetName = $(this).val();
	var pokemonName = fullSetName.substring(0, fullSetName.indexOf(" ("));
	var setName = fullSetName.substring(fullSetName.indexOf("(") + 1, fullSetName.lastIndexOf(")"));
	if ($(this).closest("#p2").length) {
		var previousTrainer = CURRENT_TRAINER;
		// setName is already the trainer key. Electrum keys contain parentheses
		// ("Team Rocket HQ (B2F) · ...") so the old `.split(" (")[0]` truncated them.
		// Only strip a trailing " N" duplicate-slot index when the raw key isn't real.
		CURRENT_TRAINER = (setName in partyOrder) ? setName : setName.replace(/ \d+$/, "");
		if (CURRENT_TRAINER !== previousTrainer) {
			if (CURRENT_TRAINER in partyOrder) localStorage.lastTrainer = CURRENT_TRAINER;
			$("#trainer-select").val(CURRENT_TRAINER in partyOrder ? CURRENT_TRAINER : "");
			// Auto-apply the overworld field condition for this trainer's area.
			// Electrum ships WEATHER_TRAINERS_ELECTRUM ({rain/snow/fog/gravity: [keys]});
			// fall back to the Plat-Kaizo flags.weather map otherwise.
			var _wmap = typeof WEATHER_TRAINERS_ELECTRUM !== "undefined" ? WEATHER_TRAINERS_ELECTRUM : flags.weather;
			var weather = "clear", gravity = false;
			for (var newWeather in _wmap) {
				if (_wmap[newWeather].indexOf(CURRENT_TRAINER) !== -1) {
					if (newWeather === "gravity") gravity = true;
					else weather = newWeather;
				}
			}
			$("#gravity").prop("checked", gravity);
			$("#" + weather).prop("checked", true).change();
			var enemyContainer = $("#enemy");
			var enemyHtml = ""
			var enemyTagContainer = $("#enemy-tag");
			var enemyTagHtml = ""
			var tagContainer = $("#tag-partner");
			var tagHtml = "";
			var switchAIContainer = $(".switch-ai-container");
			var switchAIHtml = "";
			$(".enemy-tag, .tag-partner").hide();
			if (getTagBattle(CURRENT_TRAINER)) {
				$("#doubles-format").prop("checked", true);
				$(".enemy-tag, .tag-partner").show();
				var tagBattle = getTagBattle(CURRENT_TRAINER);
				var enemyParty = getTrainerPokemon(tagBattle.enemy1);
				for (var i in enemyParty) {
					var mon = enemyParty[i].substring(0, enemyParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					enemyHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${enemyParty[i]}" data-side="p2" title="${enemyParty[i]}">`;
				}
				var enemyTagParty = getTrainerPokemon(tagBattle.enemy2);
				for (var i in enemyTagParty) {
					var mon = enemyTagParty[i].substring(0, enemyTagParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					enemyTagHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${enemyTagParty[i]}" data-side="p2" title="${enemyTagParty[i]}">`;
				}
				var tagParty = getTrainerPokemon(tagBattle.partner);
				for (var i in tagParty) {
					var mon = tagParty[i].substring(0, tagParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					tagHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${tagParty[i]}" data-side="p1" title="${tagParty[i]}">`;
				}
			} else if (getDoubleBattle(CURRENT_TRAINER)) {
				$("#doubles-format").prop("checked", true);
				$(".enemy-tag").show();
				var doubleBattle = getDoubleBattle(CURRENT_TRAINER);
				var enemyParty = getTrainerPokemon(doubleBattle.enemy1);
				for (var i in enemyParty) {
					var mon = enemyParty[i].substring(0, enemyParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					enemyHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${enemyParty[i]}" data-side="p2" title="${enemyParty[i]}">`;
				}
				var enemyTagParty = getTrainerPokemon(doubleBattle.enemy2);
				for (var i in enemyTagParty) {
					var mon = enemyTagParty[i].substring(0, enemyTagParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					enemyTagHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${enemyTagParty[i]}" data-side="p2" title="${enemyTagParty[i]}">`;
				}
			} else if ((CURRENT_TRAINER in flags.battleType.trueDouble) ||
				(typeof DOUBLE_FORMAT_ELECTRUM !== "undefined" && DOUBLE_FORMAT_ELECTRUM.indexOf(CURRENT_TRAINER) !== -1)) {
				$("#doubles-format").prop("checked", true);
				var enemyParty = getTrainerPokemon(CURRENT_TRAINER);
				for (var i in enemyParty) {
					var mon = enemyParty[i].substring(0, enemyParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					enemyHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${enemyParty[i]}" data-side="p2" title="${enemyParty[i]}">`;
				}
			} else {
				$("#singles-format").prop("checked", true);
				var enemyParty = getTrainerPokemon(CURRENT_TRAINER);
				for (var i in enemyParty) {
					var mon = enemyParty[i].substring(0, enemyParty[i].indexOf(" ("));
					var species = SPECIES[toID(mon)];
					enemyHtml += `<img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" data-set="${enemyParty[i]}" data-side="p2" title="${enemyParty[i]}">`;
				}
			}
			enemyContainer.html(enemyHtml);
			enemyTagContainer.html(enemyTagHtml);
			tagContainer.html(tagHtml);
			var currentTrainerParty = getTrainerPokemon(CURRENT_TRAINER);
			for (var i in currentTrainerParty) {
				var mon = currentTrainerParty[i].substring(0, currentTrainerParty[i].indexOf(" ("));
				var species = SPECIES[toID(mon)];
				switchAIHtml += `<span class="switching-from" data-set="${currentTrainerParty[i]}"><img class="pokemon-icon" src="/img/dex/icon/species/${species.id}.png" title="${currentTrainerParty[i]}"><span class="baiting"></span><span class="xp"></span></span>`;
			}
			switchAIContainer.html(switchAIHtml);
			$("#enemy .pokemon-icon, #enemy-tag .pokemon-icon, #tag-partner .pokemon-icon").on({
				click: function() {
					loadSet($(this).attr("data-set"), $(this).attr("data-side"));
				},
				drag: pickup,
				drop: setDrop
			});
			$(".switch-ai .pokemon-icon").on({
				click: function() {
					// if ($(this).closest(".switching-from").hasClass("dead")) $(this).closest(".switching-from").removeClass("dead");
					// else $(this).closest(".switching-from").addClass("dead");
					// Temp, until switch AI is in
					if ($(this).closest(".switching-from").hasClass("dead")) $(this).closest(".switching-from").removeClass("dead");
					else $(this).closest(".switching-from").addClass("dead");
				},
				dragstart: function(e) {
					e.preventDefault();
				}
			});
			$("#previous-trainer, #next-trainer").prop("disabled", true);
			if (getTrainerNavList().includes(CURRENT_TRAINER)) {
				if (getTrainerNavList().indexOf(CURRENT_TRAINER) > 0) $("#previous-trainer").prop("disabled", false);
				if (getTrainerNavList().indexOf(CURRENT_TRAINER) < getTrainerNavList().length - 1) $("#next-trainer").prop("disabled", false);
			}
		}
	}
	var pokemon = pokedex[pokemonName];
	if (pokemon) {
		var pokeObj = $(this).closest(".poke-info");
		if (stickyMoves.getSelectedSide() === pokeObj.prop("id")) {
			stickyMoves.clearStickyMove();
		}
		pokeObj.find(".boostedStat").val("");
		pokeObj.find(".slowStartStage").val("0");
		pokeObj.find(".type1").val(pokemon.types[0]);
		pokeObj.find(".type2").val(pokemon.types[1]);
		pokeObj.find(".hp .base").val(pokemon.bs.hp);
		var i;
		for (i = 0; i < LEGACY_STATS[gen].length; i++) {
			pokeObj.find("." + LEGACY_STATS[gen][i] + " .base").val(pokemon.bs[LEGACY_STATS[gen][i]]);
		}
		pokeObj.find(".boost").val(0);
		pokeObj.find(".percent-hp").val(100);
		pokeObj.find(".status").val("Healthy");
		$(".status").change();
		var moveObj;
		var abilityObj = pokeObj.find(".ability");
		var itemObj = pokeObj.find(".item");
		var regSets = pokemonName in setdex && setName in setdex[pokemonName];

		if (regSets) {
			// We don't want to correct Hidden Power, as PK adds its own custom Hidden Power moves that can be used with any IV combination
			// var set = correctHiddenPower(setdex[pokemonName][setName]);
			var set = setdex[pokemonName][setName];
			// Trainer mons that start the battle pre-statused (e.g. Policeman Keith's burned Linoone).
			if (set.status && CALC_STATUS[set.status] !== undefined) {
				pokeObj.find(".status").val(set.status);
				pokeObj.find(".status").change();
			}
			pokeObj.find(".gender").val(set.gender === undefined ? "" : set.gender);
			pokeObj.find(".level").val(set.level === undefined ? 100 : set.level);
			for (i = 0; i < LEGACY_STATS[gen].length; i++) {
				pokeObj.find("." + LEGACY_STATS[gen][i] + " .ivs").val(
					(set.ivs && set.ivs[LEGACY_STATS[gen][i]] !== undefined) ? set.ivs[LEGACY_STATS[gen][i]] : 31);
				pokeObj.find("." + LEGACY_STATS[gen][i] + " .evs").val(
					(set.evs && set.evs[LEGACY_STATS[gen][i]] !== undefined) ? set.evs[LEGACY_STATS[gen][i]] : 0);
			}
			setSelectValueIfValid(pokeObj.find(".nature"), set.nature, "Hardy");
			var abilityFallback = (typeof pokemon.abilities !== "undefined") ? pokemon.abilities[0] : "";
			setSelectValueIfValid(abilityObj, set.ability, abilityFallback);
			setSelectValueIfValid(itemObj, set.item, "");
			for (i = 0; i < 4; i++) {
				moveObj = pokeObj.find(".move" + (i + 1) + " select.move-selector");
				moveObj.attr('data-prev', moveObj.val());
				setSelectValueIfValid(moveObj, set.moves[i], "(No Move)");
				moveObj.change();
			}
		} else {
			pokeObj.find(".level").val(defaultLevel);
			pokeObj.find(".hp .ivs").val(31);
			for (i = 0; i < LEGACY_STATS[gen].length; i++) {
				pokeObj.find("." + LEGACY_STATS[gen][i] + " .ivs").val(31);
			}
			pokeObj.find(".nature").val("Hardy");
			setSelectValueIfValid(abilityObj, pokemon.abilities[0], "");
			itemObj.val("");
			for (i = 0; i < 4; i++) {
				moveObj = pokeObj.find(".move" + (i + 1) + " select.move-selector");
				moveObj.attr('data-prev', moveObj.val());
				moveObj.val("(No Move)");
				moveObj.change();
			}
		}
		// showFormes() below fires the .forme change handler synchronously, which can't
		// reliably re-derive which set/ability we just loaded (its .set-selector.val() lookup
		// isn't always resolved yet at this nesting depth -- e.g. a form-of-a-form like a
		// regional variant goes through showFormes()'s baseForme branch). Stash the ability we
		// just actually set so that handler can just use it directly instead of guessing.
		pokeObj.data('pendingAbility', abilityObj.val());
		var formeObj = $(this).siblings().find(".forme").parent();
		itemObj.prop("disabled", false);
		var baseForme;
		if (pokemon.baseSpecies && pokemon.baseSpecies !== pokemon.name) {
			baseForme = pokedex[pokemon.baseSpecies];
		}
		if (pokemon.otherFormes) {
			showFormes(formeObj, pokemonName, pokemon, pokemonName);
		} else if (baseForme && baseForme.otherFormes) {
			showFormes(formeObj, pokemonName, baseForme, pokemon.baseSpecies);
		} else {
			formeObj.hide();
		}
		calcHP(pokeObj);
		calcStats(pokeObj);
		abilityObj.change();
		itemObj.change();
		if (pokemon.gender === "N") {
			pokeObj.find(".gender").parent().hide();
			pokeObj.find(".gender").val("");
		} else pokeObj.find(".gender").parent().show();
	}
	NO_CALC = false;
});

function formatMovePool(moves) {
	var formatted = [];
	for (var i = 0; i < moves.length; i++) {
		formatted.push(isKnownDamagingMove(moves[i]) ? moves[i] : '<i>' + moves[i] + '</i>');
	}
	return formatted.join(', ');
}

function isKnownDamagingMove(move) {
	var m = GENERATION.moves.get(calc.toID(move));
	return m && m.basePower;
}

function selectMovesFromRandomOptions(moves) {
	var selected = [];

	var nonDamaging = [];
	for (var i = 0; i < moves.length; i++) {
		if (isKnownDamagingMove(moves[i])) {
			selected.push(moves[i]);
			if (selected.length >= 4) break;
		} else {
			nonDamaging.push(moves[i]);
		}
	}

	while (selected.length < 4 && nonDamaging.length) {
		selected.push(nonDamaging.pop());
	}

	return selected;
}

function showFormes(formeObj, pokemonName, pokemon, baseFormeName) {
	var formes = pokemon.otherFormes.slice();
	formes.unshift(baseFormeName);

	var defaultForme = formes.indexOf(pokemonName);
	if (defaultForme < 0) defaultForme = 0;

	var formeOptions = getSelectOptions(formes, false, defaultForme);
	formeObj.children("select").find("option").remove().end().append(formeOptions).change();
	formeObj.show();
}

function setSelectValueIfValid(select, value, fallback) {
	select.val(!value ? fallback : select.children("option[value='" + value + "']").length ? value : fallback);
}

$(".forme").change(function () {
	var altForme = pokedex[$(this).val()],
		container = $(this).closest(".info-group").siblings(),
		// Prefer the .set-selector's actual value: loadSet() sets it before firing change()
		// and only updates the visible .select2-chosen label afterward, so when this handler
		// runs via showFormes() during a set load, .select2-chosen still holds the PREVIOUS
		// mon's name -> wrong pokemonName -> isAltForme misfires and wipes the set's ability.
		fullSetName = (container.find(".set-selector").val()
			|| container.find(".select2-chosen").first().text()),
		pokemonName = fullSetName.substring(0, fullSetName.indexOf(" (")),
		setName = fullSetName.substring(fullSetName.indexOf("(") + 1, fullSetName.lastIndexOf(")"));

	$(this).parent().siblings().find(".type1").val(altForme.types[0]);
	$(this).parent().siblings().find(".type2").val(altForme.types[1] ? altForme.types[1] : "");
	for (var i = 0; i < LEGACY_STATS[9].length; i++) {
		var baseStat = container.find("." + LEGACY_STATS[9][i]).find(".base");
		baseStat.val(altForme.bs[LEGACY_STATS[9][i]]);
		baseStat.keyup();
	}
	if (
		(startsWith($(this).val(), "Ogerpon") && endsWith($(this).val(), "Tera")) || $(this).val() === "Terapagos-Stellar"
	) {
		$(this).parent().siblings().find(".teraToggle").prop("checked", true);
	}
	var pokemonSets = setdex[pokemonName];
	var chosenSet = pokemonSets && pokemonSets[setName];
	var greninjaSet = $(this).val().indexOf("Greninja") !== -1;
	var isAltForme = $(this).val() !== pokemonName;
	// Highest priority: the ability the outer loadSet()/select-pokemon flow just actually set,
	// stashed because this handler's own pokemonName/setName re-derivation (above) isn't always
	// resolved yet at this nesting depth -- e.g. showFormes()'s baseForme branch, used for a
	// form-of-a-form like a regional variant, which loses the thread entirely and leaves
	// chosenSet undefined. Falls through to the pre-existing chosenSet/isAltForme logic for
	// ordinary manual forme switches, which never set this.
	var pokeInfo = $(this).closest(".poke-info");
	var pendingAbility = pokeInfo.data("pendingAbility");
	if (pendingAbility !== undefined) {
		container.find(".ability").val(pendingAbility);
		pokeInfo.removeData("pendingAbility");
	} else if (chosenSet && chosenSet.ability) {
		container.find(".ability").val(chosenSet.ability);
	} else if (greninjaSet) {
		$(this).parent().find(".ability");
	} else if (isAltForme && abilities.indexOf(altForme.abilities[0]) !== -1) {
		container.find(".ability").val(altForme.abilities[0]);
	}
	var forcedTeraType = getForcedTeraType($(this).val());
	if (forcedTeraType) {
		$(this).parent().siblings().find(".teraType").val(forcedTeraType);
	}
	container.find(".ability").keyup();
	if (startsWith($(this).val(), "Ogerpon-") && !startsWith($(this).val(), "Ogerpon-Teal")) {
		container.find(".item").val($(this).val().split("-")[1] + " Mask").keyup();
	} else {
		container.find(".item").prop("disabled", false);
	}
});

function correctHiddenPower(pokemon) {
	// After Gen 7 bottlecaps means you can have a HP without perfect IVs
	// Level 100 is elided from sets so if its undefined its level 100
	if (gen >= 7 && (!pokemon.level || pokemon.level >= 100)) return pokemon;

	// Convert the legacy stats table to a useful one, and also figure out if all are maxed
	var ivs = {};
	var maxed = true;
	for (var i = 0; i <= LEGACY_STATS[9].length; i++) {
		var s = LEGACY_STATS[9][i];
		var iv = ivs[legacyStatToStat(s)] = (pokemon.ivs && pokemon.ivs[s]) || 31;
		if (iv !== 31) maxed = false;
	}

	var expected = calc.Stats.getHiddenPower(GENERATION, ivs);
	for (var i = 0; i < pokemon.moves.length; i++) {
		var m = pokemon.moves[i].match(HIDDEN_POWER_REGEX);
		if (!m) continue;
		// The Pokemon has Hidden Power and is not maxed but the types don't match we don't
		// want to attempt to reconcile the user's IVs so instead just correct the HP type
		if (!maxed && expected.type !== m[1]) {
			pokemon.moves[i] = "Hidden Power " + expected.type;
		} else {
			// Otherwise, use the default preset hidden power IVs that PS would use
			var hpIVs = calc.Stats.getHiddenPowerIVs(GENERATION, m[1]);
			if (!hpIVs) continue; // some impossible type was specified, ignore
			pokemon.ivs = pokemon.ivs || {hp: 31, at: 31, df: 31, sa: 31, sd: 31, sp: 31};
			pokemon.dvs = pokemon.dvs || {hp: 15, at: 15, df: 15, sa: 15, sd: 15, sp: 15};
			for (var stat in hpIVs) {
				pokemon.ivs[calc.Stats.shortForm(stat)] = hpIVs[stat];
				pokemon.dvs[calc.Stats.shortForm(stat)] = calc.Stats.IVToDV(hpIVs[stat]);
			}
			if (gen < 3) {
				pokemon.dvs.hp = calc.Stats.getHPDV({
					atk: pokemon.ivs.at || 31,
					def: pokemon.ivs.df || 31,
					spe: pokemon.ivs.sp || 31,
					spc: pokemon.ivs.sa || 31
				});
				pokemon.ivs.hp = calc.Stats.DVToIV(pokemon.dvs.hp);
			}
		}
	}
	return pokemon;
}

function createPokemon(pokeInfo) {
	if (typeof pokeInfo === "string") { // in this case, pokeInfo is the id of an individual setOptions value whose moveset's tier matches the selected tier(s)
		var name = pokeInfo.substring(0, pokeInfo.indexOf(" ("));
		var setName = pokeInfo.substring(pokeInfo.indexOf("(") + 1, pokeInfo.lastIndexOf(")"));
		var set = setdex[name][setName];

		var ivs = {};
		var evs = {};
		for (var i = 0; i < LEGACY_STATS[gen].length; i++) {
			var legacyStat = LEGACY_STATS[gen][i];
			var stat = legacyStatToStat(legacyStat);

			ivs[stat] = (gen >= 3 && set.ivs && typeof set.ivs[legacyStat] !== "undefined") ? set.ivs[legacyStat] : 31;
			evs[stat] = (set.evs && typeof set.evs[legacyStat] !== "undefined") ? set.evs[legacyStat] : 0;
		}
		var moveNames = set.moves;

		var pokemonMoves = [];
		for (var i = 0; i < 4; i++) {
			var moveName = moveNames[i];
			pokemonMoves.push(new calc.Move(gen, moves[moveName] ? moveName : "(No Move)", {ability: ability, item: item}));
		}

		return new calc.Pokemon(gen, name, {
			level: set.level,
			gender: set.gender ? getGender(set.gender) : "N",
			ability: set.ability,
			abilityOn: true,
			slowStartStage: 1,   // preset/opponent preview: assume worst-case turn 1 (50%), matches old flat abilityOn:true behavior
			item: set.item && typeof set.item !== "undefined" && (set.item === "Eviolite" || set.item.indexOf("ite") < 0) ? set.item : "",
			nature: set.nature,
			ivs: ivs,
			evs: evs,
			moves: pokemonMoves
		});
	} else {
		var setName = pokeInfo.find("input.set-selector").val();
		var name;
		if (setName.indexOf("(") === -1) {
			name = setName;
		} else {
			var pokemonName = setName.substring(0, setName.indexOf(" ("));
			var species = pokedex[pokemonName];
			name = (species.otherFormes || (species.baseSpecies && species.baseSpecies !== pokemonName)) ? pokeInfo.find(".forme").val() : pokemonName;
		}

		var baseStats = {};
		var ivs = {};
		var evs = {};
		var boosts = {};
		for (var i = 0; i < LEGACY_STATS[gen].length; i++) {
			var stat = legacyStatToStat(LEGACY_STATS[gen][i]);
			baseStats[stat === 'spc' ? 'spa' : stat] = ~~pokeInfo.find("." + LEGACY_STATS[gen][i] + " .base").val();
			ivs[stat] = gen > 2 ? ~~pokeInfo.find("." + LEGACY_STATS[gen][i] + " .ivs").val() : ~~pokeInfo.find("." + LEGACY_STATS[gen][i] + " .dvs").val() * 2 + 1;
			evs[stat] = ~~pokeInfo.find("." + LEGACY_STATS[gen][i] + " .evs").val();
			boosts[stat] = ~~pokeInfo.find("." + LEGACY_STATS[gen][i] + " .boost").val();
		}
		if (gen === 1) baseStats.spd = baseStats.spa;

		var ability = pokeInfo.find(".ability").val();
		var item = pokeInfo.find(".item").val();
		var isDynamaxed = pokeInfo.find(".max").prop("checked");
		var teraType = pokeInfo.find(".teraToggle").is(":checked") ? pokeInfo.find(".teraType").val() : undefined;
		var opts = {
			ability: ability,
			item: item,
			isDynamaxed: isDynamaxed,
			teraType: teraType,
			species: name,
		};
		pokeInfo.isDynamaxed = isDynamaxed;
		calcHP(pokeInfo);
		var curHP = ~~pokeInfo.find(".current-hp").val();
		// FIXME the Pokemon constructor expects non-dynamaxed HP
		if (isDynamaxed) curHP = Math.floor(curHP / 2);
		var types = [pokeInfo.find(".type1").val(), pokeInfo.find(".type2").val()];
		// Field-panel per-side toggles (Salt Cure / Nightmare / Power Trick) — L = p1, R = p2.
		var side = pokeInfo.attr("id") === "p2" ? "R" : "L";
		var pkmn = new calc.Pokemon(gen, name, {
			level: ~~pokeInfo.find(".level").val(),
			ability: ability,
			abilityOn: pokeInfo.find(".abilityToggle").is(":checked"),
			slowStartStage: parseInt(pokeInfo.find(".slowStartStage").val()) || 0,
			item: item,
			gender: pokeInfo.find(".gender").is(":visible") ? getGender(pokeInfo.find(".gender").val()) : "N",
			nature: pokeInfo.find(".nature").val(),
			ivs: ivs,
			evs: evs,
			isDynamaxed: isDynamaxed,
			isSaltCure: pokeInfo.find(".saltcure").is(":checked") || $("#saltCure" + side).prop("checked"),
			isNightmare: $("#nightmare" + side).prop("checked"),
			alliesFainted: parseInt(pokeInfo.find(".alliesFainted").val()),
			boostedStat: pokeInfo.find(".boostedStat").val() || undefined,
			teraType: teraType,
			boosts: boosts,
			curHP: curHP,
			status: CALC_STATUS[pokeInfo.find(".status").val()],
			toxicCounter: pokeInfo.find(".status").val() === 'Badly Poisoned' ? ~~pokeInfo.find(".toxic-counter").val() : 0,
			moves: [
				getMoveDetails(pokeInfo.find(".move1"), opts),
				getMoveDetails(pokeInfo.find(".move2"), opts),
				getMoveDetails(pokeInfo.find(".move3"), opts),
				getMoveDetails(pokeInfo.find(".move4"), opts),
			],
			overrides: {
				baseStats: baseStats,
				types: types
			}
		});
		// Power Trick — swap Atk and Def of the acting Pokémon.
		if ($("#powerTrick" + side).prop("checked")) {
			var t = pkmn.rawStats.atk; pkmn.rawStats.atk = pkmn.rawStats.def; pkmn.rawStats.def = t;
			t = pkmn.stats.atk; pkmn.stats.atk = pkmn.stats.def; pkmn.stats.def = t;
		}
		return pkmn;
	}
}

function getGender(gender) {
	if (!gender || gender === 'genderless' || gender === 'N') return 'N';
	if (gender.toLowerCase() === 'male' || gender === 'M') return 'M';
	return 'F';
}

function getMoveDetails(moveInfo, opts) {
	var moveName = moveInfo.find("select.move-selector").val();
	var isZMove = gen > 6 && moveInfo.find("input.move-z").prop("checked");
	var isCrit = moveInfo.find(".move-crit").prop("checked");
	var isStellarFirstUse = moveInfo.find(".move-stellar").prop("checked");
	var hits = +moveInfo.find(".move-hits").val();
	var timesUsed = +moveInfo.find(".stat-drops").val();
	var timesUsedWithMetronome = moveInfo.find(".metronome").is(':visible') ? +moveInfo.find(".metronome").val() : 1;
	var overrides = {
		basePower: +moveInfo.find(".move-bp").val(),
		type: moveInfo.find(".move-type").val()
	};
	if (moveName === 'Tera Blast') {
		// custom logic for stellar type tera blast
		var isStellar = opts.teraType === 'Stellar';
		var statDrops = moveInfo.find('.stat-drops');
		var dropsStats = statDrops.is(':visible');
		if (isStellar !== dropsStats) {
			// update stat drop dropdown here
			if (isStellar) statDrops.show(); else statDrops.hide();
		}
		if (isStellar) overrides.self = {boosts: {atk: -1, spa: -1}};
	}
	if (gen >= 4) overrides.category = moveInfo.find(".move-cat").val();
	return new calc.Move(gen, moveName, {
		ability: opts.ability, item: opts.item, useZ: isZMove, species: opts.species, isCrit: isCrit, hits: hits,
		isStellarFirstUse: isStellarFirstUse, timesUsed: timesUsed, timesUsedWithMetronome: timesUsedWithMetronome,
		overrides: overrides, useMax: opts.isDynamaxed
	});
}

function createField() {
	var gameType = $("input:radio[name='format']:checked").val();
	var isBeadsOfRuin = $("#beads").prop("checked");
	var isTabletsOfRuin = $("#tablets").prop("checked");
	var isSwordOfRuin = $("#sword").prop("checked");
	var isVesselOfRuin = $("#vessel").prop("checked");
	var isMagicRoom = $("#magicroom").prop("checked");
	var isWonderRoom = $("#wonderroom").prop("checked");
	var isGravity = $("#gravity").prop("checked");
	var naturePowerTarget = $("#naturePowerTarget").val();
	var isSR = [$("#srL").prop("checked"), $("#srR").prop("checked")];
	var weather;
	var spikes;
	if (gen === 2) {
		spikes = [$("#gscSpikesL").prop("checked") ? 1 : 0, $("#gscSpikesR").prop("checked") ? 1 : 0];
		weather = $("input:radio[name='gscWeather']:checked").val();
	} else {
		weather = $("input:radio[name='weather']:checked").val();
		spikes = [~~$("input:radio[name='spikesL']:checked").val(), ~~$("input:radio[name='spikesR']:checked").val()];
	}
	var steelsurge = [$("#steelsurgeL").prop("checked"), $("#steelsurgeR").prop("checked")];
	var vinelash = [$("#vinelashL").prop("checked"), $("#vinelashR").prop("checked")];
	var wildfire = [$("#wildfireL").prop("checked"), $("#wildfireR").prop("checked")];
	var cannonade = [$("#cannonadeL").prop("checked"), $("#cannonadeR").prop("checked")];
	var volcalith = [$("#volcalithL").prop("checked"), $("#volcalithR").prop("checked")];
	var terrain = ($("input:checkbox[name='terrain']:checked").val()) ? $("input:checkbox[name='terrain']:checked").val() : "";
	var isReflect = [$("#reflectL").prop("checked"), $("#reflectR").prop("checked")];
	var isLightScreen = [$("#lightScreenL").prop("checked"), $("#lightScreenR").prop("checked")];
	var isProtected = [$("#protectL").prop("checked"), $("#protectR").prop("checked")];
	var isSeeded = [$("#leechSeedL").prop("checked"), $("#leechSeedR").prop("checked")];
	var isForesight = [$("#foresightL").prop("checked"), $("#foresightR").prop("checked")];
	var isHelpingHand = [$("#helpingHandL").prop("checked"), $("#helpingHandR").prop("checked")];
	var isTailwind = [$("#tailwindL").prop("checked"), $("#tailwindR").prop("checked")];
	var isFlowerGift = [$("#flowerGiftL").prop("checked"), $("#flowerGiftR").prop("checked")];
	var isFriendGuard = [$("#friendGuardL").prop("checked"), $("#friendGuardR").prop("checked")];
	var isAuroraVeil = [$("#auroraVeilL").prop("checked"), $("#auroraVeilR").prop("checked")];
	var isBattery = [$("#batteryL").prop("checked"), $("#batteryR").prop("checked")];
	var isPowerSpot = [$("#powerSpotL").prop("checked"), $("#powerSpotR").prop("checked")];
	var isSteelySpirit = [$("#steelySpiritL").prop("checked"), $("#steelySpiritR").prop("checked")];
	var isCharge = [$("#chargeL").prop("checked"), $("#chargeR").prop("checked")];
	// TODO: support switching in as well!
	var isSwitchingOut = [$("#switchingL").prop("checked"), $("#switchingR").prop("checked")];

	var createSide = function (i) {
		return new calc.Side({
			spikes: spikes[i],
			isSR: isSR[i],
			steelsurge: steelsurge[i],
			vinelash: vinelash[i],
			wildfire: wildfire[i],
			cannonade: cannonade[i],
			volcalith: volcalith[i],
			isReflect: isReflect[i],
			isLightScreen: isLightScreen[i],
			isProtected: isProtected[i],
			isSeeded: isSeeded[i],
			isForesight: isForesight[i],
			isTailwind: isTailwind[i],
			isHelpingHand: isHelpingHand[i],
			isFlowerGift: isFlowerGift[i],
			isFriendGuard: isFriendGuard[i],
			isAuroraVeil: isAuroraVeil[i],
			isBattery: isBattery[i],
			isPowerSpot: isPowerSpot[i],
			isSteelySpirit: isSteelySpirit[i],
			isCharge: isCharge[i],
			isSwitching: isSwitchingOut[i] ? 'out' : undefined
		});
	};
	return new calc.Field({
		gameType: gameType,
		terrain: terrain,
		isBeadsOfRuin: isBeadsOfRuin,
		isTabletsOfRuin: isTabletsOfRuin,
		isSwordOfRuin: isSwordOfRuin,
		isVesselOfRuin: isVesselOfRuin,
		weather: weather,
		isMagicRoom: isMagicRoom,
		isWonderRoom: isWonderRoom,
		isGravity: isGravity,
		naturePowerTarget: naturePowerTarget,
		attackerSide: createSide(0),
		defenderSide: createSide(1)
	});
}

function calcHP(poke) {
	var total = calcStat(poke, "hp");
	var $maxHP = poke.find(".max-hp");

	var prevMaxHP = Number($maxHP.attr('data-prev')) || total;
	var $currentHP = poke.find(".current-hp");
	var prevCurrentHP = $currentHP.attr('data-set') ? Math.min(Number($currentHP.val()), prevMaxHP) : prevMaxHP;
	// NOTE: poke.find(".percent-hp").val() is a rounded value!
	var prevPercentHP = 100 * prevCurrentHP / prevMaxHP;

	$maxHP.text(total);
	$maxHP.attr('data-prev', total);

	var newCurrentHP = calcCurrentHP(poke, total, prevPercentHP);
	calcPercentHP(poke, total, newCurrentHP);

	$currentHP.attr('data-set', true);
}

function calcStat(poke, StatID) {
	var stat = poke.find("." + StatID);
	var base = ~~stat.find(".base").val();
	var level = ~~poke.find(".level").val();
	var nature, ivs, evs;
	if (gen < 3) {
		ivs = ~~stat.find(".dvs").val() * 2;
		evs = 252;
	} else {
		ivs = ~~stat.find(".ivs").val();
		evs = ~~stat.find(".evs").val();
		if (StatID !== "hp") nature = poke.find(".nature").val();
	}
	// Shedinja still has 1 max HP during the effect even if its Dynamax Level is maxed (DaWoblefet)
	var total = calc.calcStat(gen, legacyStatToStat(StatID), base, ivs, evs, level, nature);
	if (gen > 7 && StatID === "hp" && poke.isDynamaxed && total !== 1) {
		total *= 2;
	}
	stat.find(".total").text(total);
	return total;
}

var GENERATION = {
	'1': 1, 'rb': 1, 'rby': 1,
	'2': 2, 'gs': 2, 'gsc': 2,
	'3': 3, 'rs': 3, 'rse': 3, 'frlg': 3, 'adv': 3,
	'4': 4, 'dp': 4, 'dpp': 4, 'hgss': 4,
	'5': 5, 'bw': 5, 'bw2': 5, 'b2w2': 5,
	'6': 6, 'xy': 6, 'oras': 6,
	'7': 7, 'sm': 7, 'usm': 7, 'usum': 7,
	'8': 8, 'ss': 8,
	'9': 9, 'sv': 9
};

var SETDEX = [
	{},
	{},
	{},
	{},
	typeof SETDEX_PK === 'undefined' ? {} : SETDEX_PK,
	{},
	{},
	{},
	{},
	typeof SETDEX_ELECTRUM === 'undefined' ? {} : SETDEX_ELECTRUM,
];
var gen, genWasChanged, notation, pokedex, setdex, partyOrder, flags, typeChart, moves, abilities, items, calcHP, calcStat, GENERATION;

$(".gen").change(function () {
	/*eslint-disable */
	gen = ~~$(this).val() || 4;
	GENERATION = calc.Generations.get(gen);
	genWasChanged = true;
	/* eslint-enable */
	// declaring these variables with var here makes z moves not work; TODO
	pokedex = calc.SPECIES[gen];
	// Electrum: the stripped Dex data file (src/js/data/dex/species.js) only carries
	// Plat-Kaizo-era species. Back-fill the id-keyed SPECIES map from the calc's own
	// dex so trainer / enemy-party code (SPECIES[toID(mon)].id, ...) resolves every
	// species instead of throwing on post-PK mons.
	try {
		var _cdx = calc.SPECIES[gen];
		for (var _nm in _cdx) {
			var _id = toID(_nm);
			if (SPECIES[_id]) continue;
			var _d = _cdx[_nm];
			SPECIES[_id] = {
				num: 0, id: _id, name: _nm,
				baseStats: _d.bs ? {hp: _d.bs.hp, atk: _d.bs.at, def: _d.bs.df, spa: _d.bs.sa, spd: _d.bs.sd, spe: _d.bs.sp} : undefined,
				types: (_d.types || []).map(toID),
				abilities: _d.abilities ? [_d.abilities[0]] : [],
				// SPECIES is id-keyed and callers do SPECIES[x.baseSpecies]; the calc dex
				// stores these as display names, so normalise to ids or the lookup misses.
				baseSpecies: _d.baseSpecies ? toID(_d.baseSpecies) : undefined,
				otherFormes: _d.otherFormes ? _d.otherFormes.map(toID) : undefined,
				learnset: [], available: true
			};
		}
	} catch (_e) { /* dex file absent / calc not ready */ }
	setdex = SETDEX[gen];
	partyOrder = typeof PARTY_ORDER_ELECTRUM === 'undefined' ? PARTY_ORDER_PK : PARTY_ORDER_ELECTRUM;
	flags = FLAGS_PK;
	typeChart = calc.TYPE_CHART[gen];
	moves = calc.MOVES[gen];
	items = calc.ITEMS[gen];
	abilities = calc.ABILITIES[gen];
	clearField();
	$("#importedSets").prop("checked", false);
	loadDefaultLists();
	$(".gen-specific.g" + gen).show();
	$(".gen-specific").not(".g" + gen).hide();
	var typeOptions = getSelectOptions(Object.keys(typeChart));
	$("select.type1, select.move-type").find("option").remove().end().append(typeOptions);
	$("select.teraType").find("option").remove().end().append(getSelectOptions(Object.keys(typeChart).slice(1)));
	$("select.type2").find("option").remove().end().append("<option value=\"\">(none)</option>" + typeOptions);
	var moveOptions = getSelectOptions(Object.keys(moves), true);
	$("select.move-selector").find("option").remove().end().append(moveOptions);
	var naturePowerMoveOptions = getSelectOptions(["Tri-Attack", "Earthquake", "Rock Slide", "Seed Bomb", "Hydro Pump", "Blizzard", "Ice Beam", "Mud Bomb"], false);
	$(".np-move-selector").find("option").remove().end().append(naturePowerMoveOptions);
	var abilityOptions = getSelectOptions(abilities, true);
	$("select.ability").find("option").remove().end().append("<option value=\"\">(other)</option>" + abilityOptions);
	var itemOptions = getSelectOptions(items, true);
	$("select.item").find("option").remove().end().append("<option value=\"\">(none)</option>" + itemOptions);

	// $(".set-selector").val(getFirstValidSetOption().id);
	// $(".set-selector").change();
});

function getFirstValidSetOption() {
	var sets = getSetOptions();
	// NB: The first set is never valid, so we start searching after it.
	for (var i = 1; i < sets.length; i++) {
		if (sets[i].id && sets[i].id.indexOf('(Blank Set)') === -1) return sets[i];
	}
	return undefined;
}

$(".notation").change(function () {
	notation = $(this).val();
});

function clearField() {
	$("#singles-format").prop("checked", true);
	$("#clear").prop("checked", true);
	$("#gravity").prop("checked", false);
	$("#srL").prop("checked", false);
	$("#srR").prop("checked", false);
	$("#spikesL0").prop("checked", true);
	$("#spikesR0").prop("checked", true);
	$("#reflectL").prop("checked", false);
	$("#reflectR").prop("checked", false);
	$("#lightScreenL").prop("checked", false);
	$("#lightScreenR").prop("checked", false);
	$("#protectL").prop("checked", false);
	$("#protectR").prop("checked", false);
	$("#leechSeedL").prop("checked", false);
	$("#leechSeedR").prop("checked", false);
	$("#foresightL").prop("checked", false);
	$("#foresightR").prop("checked", false);
	$("#helpingHandL").prop("checked", false);
	$("#helpingHandR").prop("checked", false);
	$("#tailwindL").prop("checked", false);
	$("#tailwindR").prop("checked", false);
	$("#flowerGiftL").prop("checked", false);
	$("#flowerGiftR").prop("checked", false);
	$("#switchingL").prop("checked", false);
	$("#switchingR").prop("checked", false);
	$("input:checkbox[name='terrain']").prop("checked", false);
	$("#magicroom, #wonderroom").prop("checked", false);
	["auroraVeil", "friendGuard", "battery", "powerSpot", "steelySpirit", "charge",
	 "powerTrick", "saltCure", "nightmare"].forEach(function (b) {
		$("#" + b + "L, #" + b + "R").prop("checked", false);
	});
}

function getSetOptions(sets) {
	var setsHolder = sets;
	if (setsHolder === undefined) {
		setsHolder = pokedex;
	}
	var pokeNames = Object.keys(setsHolder);
	pokeNames.sort();
	var setOptions = [];
	for (var i = 0; i < pokeNames.length; i++) {
		var pokeName = pokeNames[i];
		setOptions.push({
			pokemon: pokeName,
			text: pokeName
		});
		if (pokeName in setdex) {
			var _poKeys = Object.keys(partyOrder);
			var _trKey = s => _poKeys.indexOf(s in partyOrder ? s : s.replace(/ \d+$/, ""));
			var setNames = Object.keys(setdex[pokeName]).sort((a, b) => _trKey(a) - _trKey(b));
			for (var j = 0; j < setNames.length; j++) {
				var setName = setNames[j];
				setOptions.push({
					pokemon: pokeName,
					set: setName,
					text: pokeName + " (" + setName + ")",
					id: pokeName + " (" + setName + ")",
					isCustom: setdex[pokeName][setName].isCustomSet,
					nickname: setdex[pokeName][setName].nickname || ""
				});
			}
		}
		setOptions.push({
			pokemon: pokeName,
			set: "Blank Set",
			text: pokeName + " (Blank Set)",
			id: pokeName + " (Blank Set)"
		});
	}
	return setOptions;
}

function getSelectOptions(arr, sort, defaultOption) {
	if (sort) {
		arr.sort();
	}
	var r = '';
	for (var i = 0; i < arr.length; i++) {
		r += '<option value="' + arr[i] + '" ' + (defaultOption === i ? 'selected' : '') + '>' + arr[i] + '</option>';
	}
	return r;
}
var stickyMoves = (function () {
	var lastClicked = 'resultMoveL1';
	$(".result-move").click(function () {
		if (this.id === lastClicked) {
			$(this).toggleClass("locked-move");
		} else {
			$('.locked-move').removeClass('locked-move');
		}
		lastClicked = this.id;
	});

	return {
		clearStickyMove: function () {
			lastClicked = null;
			$('.locked-move').removeClass('locked-move');
		},
		setSelectedMove: function (slot) {
			lastClicked = slot;
		},
		getSelectedSide: function () {
			if (lastClicked) {
				if (lastClicked.indexOf('resultMoveL') !== -1) {
					return 'p1';
				} else if (lastClicked.indexOf('resultMoveR') !== -1) {
					return 'p2';
				}
			}
			return null;
		}
	};
})();

function isPokeInfoGrounded(pokeInfo) {
	var teraType = pokeInfo.find(".teraToggle").is(":checked") ? pokeInfo.find(".teraType").val() : undefined;
	return $("#gravity").prop("checked") || (
		  teraType ? teraType !== "Flying" : pokeInfo.find(".type1").val() !== "Flying" &&
        teraType ? teraType !== "Flying" : pokeInfo.find(".type2").val() !== "Flying" &&
        pokeInfo.find(".ability").val() !== "Levitate" &&
        pokeInfo.find(".item").val() !== "Air Balloon"
	);
}

function getTerrainEffects() {
	var className = $(this).prop("className");
	className = className.substring(0, className.indexOf(" "));
	switch (className) {
	case "type1":
	case "type2":
	case "teraType":
	case "teraToggle":
	case "item":
		var id = $(this).closest(".poke-info").prop("id");
		var terrainValue = $("input:checkbox[name='terrain']:checked").val();
		if (terrainValue === "Electric") {
			$("#" + id).find("[value='Asleep']").prop("disabled", isPokeInfoGrounded($("#" + id)));
		} else if (terrainValue === "Misty") {
			$("#" + id).find(".status").prop("disabled", isPokeInfoGrounded($("#" + id)));
		}
		break;
	case "ability":
		// with autoset, ability change may cause terrain change, need to consider both sides
		var terrainValue = $("input:checkbox[name='terrain']:checked").val();
		if (terrainValue === "Electric") {
			$("#p1").find(".status").prop("disabled", false);
			$("#p2").find(".status").prop("disabled", false);
			$("#p1").find("[value='Asleep']").prop("disabled", isPokeInfoGrounded($("#p1")));
			$("#p2").find("[value='Asleep']").prop("disabled", isPokeInfoGrounded($("#p2")));
		} else if (terrainValue === "Misty") {
			$("#p1").find(".status").prop("disabled", isPokeInfoGrounded($("#p1")));
			$("#p2").find(".status").prop("disabled", isPokeInfoGrounded($("#p2")));
		} else {
			$("#p1").find("[value='Asleep']").prop("disabled", false);
			$("#p1").find(".status").prop("disabled", false);
			$("#p2").find("[value='Asleep']").prop("disabled", false);
			$("#p2").find(".status").prop("disabled", false);
		}
		break;
	default:
		$("input:checkbox[name='terrain']").not(this).prop("checked", false);
		if ($(this).prop("checked") && $(this).val() === "Electric") {
			// need to enable status because it may be disabled by Misty Terrain before.
			$("#p1").find(".status").prop("disabled", false);
			$("#p2").find(".status").prop("disabled", false);
			$("#p1").find("[value='Asleep']").prop("disabled", isPokeInfoGrounded($("#p1")));
			$("#p2").find("[value='Asleep']").prop("disabled", isPokeInfoGrounded($("#p2")));
		} else if ($(this).prop("checked") && $(this).val() === "Misty") {
			$("#p1").find(".status").prop("disabled", isPokeInfoGrounded($("#p1")));
			$("#p2").find(".status").prop("disabled", isPokeInfoGrounded($("#p2")));
		} else {
			$("#p1").find("[value='Asleep']").prop("disabled", false);
			$("#p1").find(".status").prop("disabled", false);
			$("#p2").find("[value='Asleep']").prop("disabled", false);
			$("#p2").find(".status").prop("disabled", false);
		}
		break;
	}
}

function loadDefaultLists() {
	$(".set-selector").select2({
		formatResult: function (object) {
			return object.set ? ("&nbsp;&nbsp;&nbsp;" + object.set) : ("<b>" + object.text + "</b>");
		},
		query: function (query) {
			var pageSize = 30;
			var results = [];
			var options = getSetOptions();
			var group;
			for (var i = 0; i < options.length; i++) {
				var option = options[i];
				var pokeName = option.pokemon.toUpperCase();
				if (!option.set) group = option;
				var setName = option.set ? option.set.toUpperCase().split(" [")[0] : "";
				if (!query.term || query.term.toUpperCase().split(" ").every(function (term) {
					return pokeName.indexOf(term) === 0 || pokeName.indexOf("-" + term) >= 0 || pokeName.indexOf(" " + term) >= 0 || setName.includes(term);
				})) {
					if (!results.includes(group) && option !== group) results.push(group);
					results.push(option);
				}
			}
			query.callback({
				results: results.slice((query.page - 1) * pageSize, query.page * pageSize),
				more: results.length >= query.page * pageSize
			});
		},
		initSelection: function (element, callback) {
			if (element.is("#p2 .set-selector")) {
				if (localStorage.lastTrainer in partyOrder) {
					var firstMon = partyOrder[localStorage.lastTrainer][0];
					callback(getSetOptions().find(x => x.set == localStorage.lastTrainer && x.pokemon == firstMon));
					return;
				}
			}
			callback(getFirstValidSetOption());
		}
	});
}

function allPokemon(selector) {
	var allSelector = "";
	for (var i = 0; i < $(".poke-info").length; i++) {
		if (i > 0) {
			allSelector += ", ";
		}
		allSelector += "#p" + (i + 1) + " " + selector;
	}
	return allSelector;
}

function loadCustomList(id) {
	$("#" + id + " .set-selector").select2({
		formatResult: function (set) {
			return (set.nickname ? set.pokemon + " (" + set.nickname + ")" : set.id);
		},
		query: function (query) {
			var pageSize = 30;
			var results = [];
			var options = getSetOptions();
			for (var i = 0; i < options.length; i++) {
				var option = options[i];
				var pokeName = option.pokemon.toUpperCase();
				var setName = option.set ? option.set.toUpperCase() : option.set;
				if (option.isCustom && option.set && (!query.term || query.term.toUpperCase().split(" ").every(function (term) {
					return pokeName.indexOf(term) === 0 || pokeName.indexOf("-" + term) >= 0 || pokeName.indexOf(" " + term) >= 0 || setName.indexOf(term) === 0 || setName.indexOf("-" + term) >= 0 || setName.indexOf(" " + term) >= 0;
				}))) {
					results.push(option);
				}
			}
			query.callback({
				results: results.slice((query.page - 1) * pageSize, query.page * pageSize),
				more: results.length >= query.page * pageSize
			});
		},
		initSelection: function (element, callback) {
			var data = "";
			callback(data);
		}
	});
}

function getTrainerPokemon(trainerName, ignoreTrainerName) {
	trainerName = sanitizeTrainerName(trainerName);
	if (trainerName in partyOrder) {
		var party = partyOrder[trainerName].slice();
		var dupes = [...new Set(party.filter((x, i) => party.indexOf(x) != i))]
		for (var i in dupes) {
			var dupe = dupes[i];
			var count = party.filter(x => x == dupe).length;
			for (var j = 0; j < count; j++) {
				party[party.indexOf(dupe)] = `${dupe} (${j + 1})`;
			}
		}
		if (ignoreTrainerName) return party;
		party = party.map(x => x.includes("(") ? `${x.substring(0, x.indexOf(" ("))} (${trainerName} ${x.substring(x.indexOf(" (") + 1, x.lastIndexOf(")"))}))` : `${x} (${trainerName})`);
		return party;
	}
}

function sanitizeTrainerName(trainerName) {
	const pattern = /\{(.*?)\}/g;
	var results = [...trainerName.matchAll(pattern)];
	for (var i in results) {
		var result = results[i];
		trainerName = trainerName.replace(result[0], window[result[1]]);
	}
	return trainerName;
}

function getTrainerNavList() {
	return Object.keys(partyOrder).filter(x => !flags["hidden"].includes(x) && !x.startsWith("[")).map(x => sanitizeTrainerName(x));
}

var dragging = undefined;
var iconDropzones = "#team, #box1, #box2, #trash";
var setDropzones = ".poke-info, .import-team-text";
var searchActive = false;
function pickup(e) {
	dragging = $(e.target);
}
function iconDrop(e) {
	e.preventDefault();
	var target = $(e.target);
	var container = $(e.target).closest(".mon-container");
	container.removeClass("over");
	if (searchActive) return;
	if (target.is("img")) {
		if (target.siblings().is(dragging)) {
			var draggingPrev = dragging.prev();
			var targetPrev = target.prev();
			if (draggingPrev.length) draggingPrev.after(target);
			else container.prepend(target);
			if (targetPrev.length) targetPrev.after(dragging);
			else container.prepend(dragging);
		} else {
			target.before(dragging);
		}
	}
	else container.append(dragging);
	dragging = undefined;
	if (container.is("#trash")) $("#clearTrash").prop("disabled", false);
	else if (!$("#trash .pokemon-icon").length) $("#clearTrash").prop("disabled", true);
	if (container.is("#team")) $("#clearTeam").prop("disabled", false);
	else if (!$("#team .pokemon-icon").length) $("#clearTeam").prop("disabled", true);
	saveTeamMembers();
}

// Persist which mons are in the Team pane (by data-set, in order) so a reload
// keeps the team instead of dumping every icon back into Box 1.
function saveTeamMembers() {
	try {
		var ids = $("#team .pokemon-icon").map(function () { return $(this).attr("data-set"); }).get();
		localStorage.teamMembers = JSON.stringify(ids);
	} catch (e) {}
}
function restoreTeamMembers() {
	var ids;
	try { ids = JSON.parse(localStorage.teamMembers || "[]"); } catch (e) { return; }
	if (!ids || !ids.length) return;
	ids.forEach(function (id) {
		var $icon = $("#box1 .pokemon-icon, #box2 .pokemon-icon").filter(function () {
			return $(this).attr("data-set") === id;
		});
		if ($icon.length) $("#team").append($icon);
	});
	if ($("#team .pokemon-icon").length) $("#clearTeam").prop("disabled", false);
}
function setDrop(e) {
	e.preventDefault();
	var target = $(e.target);
	if (target.hasClass("import-team-text")) {
		console.log(dragging.attr("data-set"))
		$(".import-team-text").val(ExportPokemon(dragging.attr("data-set")));
	} else {
		var side = target.closest(".poke-info").attr("id");
		loadSet(dragging.attr("data-set"), side);
	}
	dragging = undefined;
}
function over(e) {
	if ($(e.target).closest(iconDropzones).length && (!dragging.parent().is(iconDropzones) || searchActive)) return;
	e.preventDefault();
	$(this).addClass("over");
}
function leave(e) {
	e.preventDefault();
	$(this).removeClass("over");
}

function loadSet(set, side, overrides) {
	$(`#${side} .set-selector`).val(set).change();
	$(`#${side} .set-selector .select2-chosen`).text(set);
	if (overrides) {
		if (overrides.level) $(`#${side} .level`).val(overrides.level).change();
		if (overrides.moves) for (var i in overrides.moves) {
			var move = MOVES[overrides.moves[i]];
			$(`#${side} .move${parseInt(i) + 1} .move-selector`).val(move.calcName).change();
		}
	}
}

function setSwitchInGuide() {
	$(".switch-ai").hide();
}

$(".stat-changer").on("click", function() {
	var boostElement = $(this).parent().prev().children();
	var boostModifier = parseInt($(this).text() + "1");
	var futureBoost = parseInt(boostElement.val()) + boostModifier;
	if (futureBoost > -7) boostElement.val(futureBoost).change();
});

const TYPE_MATCHUPS = {
    "Normal-Rock": 0.5,
    "Normal-Steel": 0.5,
    "Fire-Fire": 0.5,
    "Fire-Water": 0.5,
    "Fire-Grass": 2.0,
    "Fire-Ice": 2.0,
    "Fire-Bug": 2.0,
    "Fire-Rock": 0.5,
    "Fire-Dragon": 0.5,
    "Fire-Steel": 2.0,
    "Water-Fire": 2.0,
    "Water-Water": 0.5,
    "Water-Grass": 0.5,
    "Water-Ground": 2.0,
    "Water-Rock": 2.0,
    "Water-Dragon": 0.5,
    "Electric-Water": 2.0,
    "Electric-Electric": 0.5,
    "Electric-Grass": 0.5,
    "Electric-Ground": 0.0,
    "Electric-Flying": 2.0,
    "Electric-Dragon": 0.5,
    "Grass-Fire": 0.5,
    "Grass-Water": 2.0,
    "Grass-Grass": 0.5,
    "Grass-Poison": 0.5,
    "Grass-Ground": 2.0,
    "Grass-Flying": 0.5,
    "Grass-Bug": 0.5,
    "Grass-Rock": 2.0,
    "Grass-Dragon": 0.5,
    "Grass-Steel": 0.5,
    "Ice-Water": 0.5,
    "Ice-Grass": 2.0,
    "Ice-Ice": 0.5,
    "Ice-Ground": 2.0,
    "Ice-Flying": 2.0,
    "Ice-Dragon": 2.0,
    "Ice-Steel": 0.5,
    "Ice-Fire": 0.5,
    "Fighting-Normal": 2.0,
    "Fighting-Ice": 2.0,
    "Fighting-Poison": 0.5,
    "Fighting-Flying": 0.5,
    "Fighting-Psychic": 0.5,
    "Fighting-Bug": 0.5,
    "Fighting-Rock": 2.0,
    "Fighting-Dark": 2.0,
    "Fighting-Steel": 2.0,
    "Poison-Grass": 2.0,
    "Poison-Poison": 0.5,
    "Poison-Ground": 0.5,
    "Poison-Rock": 0.5,
    "Poison-Ghost": 0.5,
    "Poison-Steel": 0.0,
    "Ground-Fire": 2.0,
    "Ground-Electric": 2.0,
    "Ground-Grass": 0.5,
    "Ground-Poison": 2.0,
    "Ground-Flying": 0.0,
    "Ground-Bug": 0.5,
    "Ground-Rock": 2.0,
    "Ground-Steel": 2.0,
    "Flying-Electric": 0.5,
    "Flying-Grass": 2.0,
    "Flying-Fighting": 2.0,
    "Flying-Bug": 2.0,
    "Flying-Rock": 0.5,
    "Flying-Steel": 0.5,
    "Psychic-Fighting": 2.0,
    "Psychic-Poison": 2.0,
    "Psychic-Psychic": 0.5,
    "Psychic-Dark": 0.0,
    "Psychic-Steel": 0.5,
    "Bug-Fire": 0.5,
    "Bug-Grass": 2.0,
    "Bug-Fighting": 0.5,
    "Bug-Poison": 0.5,
    "Bug-Flying": 0.5,
    "Bug-Psychic": 2.0,
    "Bug-Ghost": 0.5,
    "Bug-Dark": 2.0,
    "Bug-Steel": 0.5,
    "Rock-Fire": 2.0,
    "Rock-Ice": 2.0,
    "Rock-Fighting": 0.5,
    "Rock-Ground": 0.5,
    "Rock-Flying": 2.0,
    "Rock-Bug": 2.0,
    "Rock-Steel": 0.5,
    "Ghost-Normal": 0.0,
    "Ghost-Psychic": 2.0,
    "Ghost-Dark": 0.5,
    "Ghost-Steel": 0.5,
    "Ghost-Ghost": 2.0,
    "Dragon-Dragon": 2.0,
    "Dragon-Steel": 0.5,
    "Dark-Fighting": 0.5,
    "Dark-Psychic": 2.0,
    "Dark-Ghost": 2.0,
    "Dark-Dark": 0.5,
    "Dark-Steel": 0.5,
    "Steel-Fire": 0.5,
    "Steel-Water": 0.5,
    "Steel-Electric": 0.5,
    "Steel-Ice": 2.0,
    "Steel-Rock": 2.0,
    "Steel-Steel": 0.5,
    "Normal-Ghost": 0.0,
    "Fighting-Ghost": 0.0
};
// Electrum experience formula (EXPERIENCE_FORMULA_GEN = 6): vanilla HGSS flat rate.
//   b = base exp yield of the fainted species (modern BaseExperienceTable.c values)
//   L = level of the fainted mon
// floor(b * L / 7), then x1.5 (rounded down) when the fainted mon belongs to a
// Trainer. Level-independent. 1 participant; Lucky Egg / traded x1.5 not modelled.
function vanillaExpGain(b, L, trainer) {
	var te = Math.floor(b * L / 7);
	if (trainer) te = Math.floor(te * 3 / 2);
	return te < 1 ? 1 : te;
}

// Fill the "Experience" panel under the enemy team. Rows always come from an enemy
// Trainer's party, so the Trainer 1.5x always applies here.
function calcExpDropped() {
	var $box = $(".switch-ai");
	var $rows = $(".switch-ai-container .switching-from");
	if (!$box.length || !$rows.length || typeof ELECTRUM_BASEEXP === "undefined") { $box.hide(); return; }

	var shown = 0;
	$rows.each(function () {
		var setName = $(this).attr("data-set") || "";
		var species = setName.substring(0, setName.indexOf(" ("));
		var key = setName.substring(setName.indexOf("(") + 1, setName.lastIndexOf(")"));
		var setObj = (setdex[species] || {})[key];
		var b = ELECTRUM_BASEEXP[species];
		var $xp = $(this).find(".xp");
		if (!setObj || !b) { $xp.text(""); return; }
		var exp = vanillaExpGain(b, setObj.level || 1, true);
		$xp.text("+" + exp.toLocaleString())
		   .attr("title", "EXP this Pokémon gives (gen-4 formula floor(baseExp * level / 7), Trainer x1.5; 1 participant, no Lucky Egg / trade bonus).");
		shown++;
	});
	if (shown) $box.show(); else $box.hide();
}

function applyIconColors() {
	$(".team-box .pokemon-icon").removeClass("speed-faster speed-slower speed-tie dmg dmg-l-hardcounter dmg-l-walls dmg-l-alwaysko dmg-l-mayko dmg-r-alwaysdied dmg-r-maydie");
	var speedBorders = $("#speedBorders").prop("checked");
	var damageColors = $("#damageColors").prop("checked");
	if (!(speedBorders || damageColors)) return;
	var enemyTemplate = createPokemon($("#p2"));
	var baseField = createField();
	$(".team-box .pokemon-icon").each(function() {
		var set = $(this).attr("data-set");
		var mon = createPokemon(set);
		// Fresh enemy + field for every icon. calculateAllMoves() runs checkStatBoost(), which
		// mutates the Pokemon it is handed (Intimidate, Download, Intrepid Sword, etc.), so a
		// shared enemy accumulates stat changes across icons and the colours flicker with
		// team/box ordering. Cloning per icon keeps every row independent.
		var enemy = enemyTemplate.clone();
		var field = baseField.clone();
		var enemyField = field.clone().swap();
		var calculation = calculateAllMoves(gen, mon, field, enemy, enemyField);
		mon = calculation[0][0].attacker;
		enemy = calculation[1][0].attacker;
		if (speedBorders) {
			if (mon.stats.spe > enemy.stats.spe) $(this).addClass("speed-faster");
			else if (mon.stats.spe < enemy.stats.spe) $(this).addClass("speed-slower");
			else $(this).addClass("speed-tie");
		}
		if (damageColors) {
			var p1HighestCalc = calculation[0].filter(x => !x.move.named("Explosion", "Self-Destruct", "Memento")).map(x => x.damage).sort((a, b) => ((typeof b == "number" ? b : b[b.length - 1]) - (typeof a == "number" ? a : a[a.length - 1])))[0];
			var p2HighestCalc = calculation[1].map(x => x.damage).sort((a, b) => ((typeof b == "number" ? b : b[b.length - 1]) - (typeof a == "number" ? a : a[a.length - 1])))[0];
			var roll = function (calc, hi) {
				if (calc == null) return 0;
				if (typeof calc == "number") return calc;
				return hi ? calc[calc.length - 1] : calc[0];
			};
			var p1MinRoll = roll(p1HighestCalc, false), p1MaxRoll = roll(p1HighestCalc, true);
			var p2MinRoll = roll(p2HighestCalc, false), p2MaxRoll = roll(p2HighestCalc, true);

			var dmgClasses = [];
			// Left half — player -> enemy. If the enemy's strongest hit (max roll) can't
			// break 25% of the player's max HP, this is a favourable wall matchup: cyan if
			// the player can still roll a KO, blue otherwise. Else it's a plain offence read.
			if (p2MaxRoll < mon.stats.hp * 0.25) {
				dmgClasses.push(p1MaxRoll >= enemy.stats.hp ? "dmg-l-hardcounter" : "dmg-l-walls");
			} else if (p1MinRoll >= enemy.stats.hp) {
				dmgClasses.push("dmg-l-alwaysko");
			} else if (p1MaxRoll >= enemy.stats.hp) {
				dmgClasses.push("dmg-l-mayko");
			}
			// Right half — enemy -> player.
			if (p2MinRoll >= mon.stats.hp) {
				dmgClasses.push("dmg-r-alwaysdied");
			} else if (p2MaxRoll >= mon.stats.hp) {
				dmgClasses.push("dmg-r-maydie");
			}
			if (dmgClasses.length) $(this).addClass("dmg " + dmgClasses.join(" "));
		}
	});
}
$("#speedBorders, #damageColors").on("change", function() {
	try { localStorage[this.id] = $(this).prop("checked") ? "1" : ""; } catch (e) {}
	applyIconColors();
});
// Restore the persisted icon-overlay toggles on load.
$(function () {
	["speedBorders", "damageColors"].forEach(function (id) {
		try { if (localStorage[id] === "1") $("#" + id).prop("checked", true); } catch (e) {}
	});
});

// ---- Remember last battle state: the Field fieldset (weather / terrain / screens /
// hazards / gravity / format). The enemy trainer is already persisted via
// localStorage.lastTrainer. ----
var _fieldRestoring = false;
function saveFieldState() {
	if (_fieldRestoring) return;
	var st = {};
	// `format` (singles/doubles) is left out — it's driven by the selected trainer.
	$(".field-info input[type=radio]:checked").each(function () {
		if (this.name !== "format") st["r:" + this.name] = this.value;
	});
	$(".field-info input[type=checkbox]").each(function () { st["c:" + this.id] = this.checked; });
	try { localStorage.fieldState = JSON.stringify(st); } catch (e) {}
}
function restoreFieldState() {
	var st;
	try { st = JSON.parse(localStorage.fieldState || "null"); } catch (e) { return; }
	if (!st) return;
	_fieldRestoring = true;
	for (var k in st) {
		if (k.slice(0, 2) === "r:") {
			$(".field-info input[type=radio][name='" + k.slice(2) + "'][value='" + st[k] + "']")
				.prop("checked", true).change();
		} else if (k.slice(0, 2) === "c:") {
			var $c = $("#" + k.slice(2));
			if ($c.length && $c.prop("checked") !== st[k]) $c.prop("checked", st[k]).change();
		}
	}
	_fieldRestoring = false;
	saveFieldState();
}
$(".field-info").on("change", "input", saveFieldState);

function removeSet(set) {
	var mon = set.substring(0, set.indexOf(" ("));
	var setName = set.substring(set.indexOf("(") + 1, set.lastIndexOf(")"));
	var customSets = JSON.parse(localStorage.customsets);
	delete customSets[mon][setName];
	delete setdex[mon][setName];
	if (!Object.keys(customSets[mon]).length) delete customSets[mon];
	updateDex(customSets);
	$(`.pokemon-icon[data-set="${set}"]`).remove();
	saveTeamMembers();
}

function deadSet(set, dead) {
	var mon = set.substring(0, set.indexOf(" ("));
	var setName = set.substring(set.indexOf("(") + 1, set.lastIndexOf(")"));
	var customSets = JSON.parse(localStorage.customsets);
	customSets[mon][setName].data.dead = dead;
	updateDex(customSets);
}

$("#clearTrash").on("click", function() {
	if (!confirm("This will delete all sets in the trash. Are you sure?")) return;
	$("#trash .pokemon-icon").each(function() {
		removeSet($(this).attr("data-set"));
	});
	$("#clearTrash").prop("disabled", true);
	if (!$(".team-box .mon-container .pokemon-icon").length) {
		$("#clearAllBoxes, #exportBox").prop("disabled", true);
	}
});

// Move every icon out of the Team and back into Box 1. Non-destructive (no sets
// deleted), so no confirm; re-run the box search if one is active so the new
// arrivals get filtered.
$("#clearTeam").on("click", function() {
	var $icons = $("#team .pokemon-icon");
	if (!$icons.length) return;
	$("#box1").append($icons);
	$("#clearTeam").prop("disabled", true);
	saveTeamMembers();
	if (searchActive) $(".teambox-searchbar").trigger("input");
});

function removeAllSets() {
	localStorage.removeItem("customsets");
	for (var species in setdex) {
		for (var set in setdex[species]) {
			if (setdex[species][set].isCustomSet) delete setdex[species][set];
		}
	}
	$(iconDropzones).find(".pokemon-icon").remove();
	$(allPokemon("#importedSetsOptions")).hide();
	$("#clearTrash, #clearAllBoxes, #exportBox, #clearTeam").prop("disabled", true);
	try { localStorage.removeItem("teamMembers"); } catch (e) {}
	reloadEncounters();
}

$("#clearAllBoxes").on("click", function() {
	if (!confirm("This will delete all imported sets. Are you sure?")) return;
	removeAllSets();
});

var updateChecker;
function checkForUpdate() {
	fetch("/status.json", {cache: "reload"}).then(x => x.json()).then(function (x) {
		if (x.version !== VERSION) {
			$(".update-text").show();
			clearInterval(updateChecker);
		}
	}).catch(() => {
		clearInterval(updateChecker);
	});
}

$(document).ready(function () {
	var g = 9; // Electrum data lives in the gen-9 slot
	CURRENT_TRAINER = "";
	$("#gen" + g).change();
	// $("#gen" + g).prop("checked", true);
	// $("#gen" + g).change();
	$("#singles-format").prop("checked", true);
	$("#singles-format").change();
	// loadDefaultLists();
	$(".move-selector, .np-move-selector").select2({
		dropdownAutoWidth: true,
		matcher: function (term, text) {
			// 2nd condition is for Hidden Power
			return text.toUpperCase().indexOf(term.toUpperCase()) === 0 || text.toUpperCase().indexOf(" " + term.toUpperCase()) >= 0;
		}
	});
	var firstValidSet = getFirstValidSetOption();
	if (firstValidSet) $(".set-selector").val(firstValidSet.id);
	if (localStorage.lastTrainer in partyOrder) {
		var firstMon = partyOrder[localStorage.lastTrainer][0];
		$("#p2 .set-selector").val(`${firstMon} (${localStorage.lastTrainer})`);
	}
	$(".set-selector").change();
	// Re-apply the Field fieldset from the previous session (after the trainer
	// restore above, so any manual overrides win over the trainer's auto-weather).
	restoreFieldState();
	$(".terrain-trigger").bind("change keyup", getTerrainEffects);

	// Electrum: split-grouped "jump to a trainer" picker in the Enemy panel.
	if (typeof TRAINER_GROUPS_ELECTRUM !== "undefined") {
		var tsHtml = '<option value=""></option>';
		for (var gi = 0; gi < TRAINER_GROUPS_ELECTRUM.length; gi++) {
			var grp = TRAINER_GROUPS_ELECTRUM[gi];
			tsHtml += '<optgroup label="' + grp.label + '">';
			for (var ti = 0; ti < grp.trainers.length; ti++) {
				var tn = grp.trainers[ti];
				tsHtml += '<option value="' + tn.replace(/"/g, "&quot;") + '">' + tn + '</option>';
			}
			tsHtml += '</optgroup>';
		}
		$("#trainer-select").html(tsHtml).on("change", function() {
			var tn = $(this).val();
			if (tn && tn in partyOrder) loadSet(getTrainerPokemon(tn)[0], "p2");
		});
	} else {
		$("#trainer-select").hide();
	}

	$("#previous-trainer").on("click", function() {
		var index = getTrainerNavList().indexOf(CURRENT_TRAINER) - 1;
		loadSet(getTrainerPokemon(getTrainerNavList()[index])[0], "p2");
	});
	$("#next-trainer").on("click", function() {
		var index = getTrainerNavList().indexOf(CURRENT_TRAINER) + 1;
		loadSet(getTrainerPokemon(getTrainerNavList()[index])[0], "p2");
	});
	$("#reset-trainer").on("click", function() {
		loadSet(getTrainerPokemon(getTrainerNavList()[0])[0], "p2");
	});
	$(".openDexEntry").on("click", function() {
		// match extract.mjs dexId(): keep the ♀/♂ split (Nidoran) instead of collapsing to "nidoran"
		var name = ($(this).closest(".poke-info").find(".set-selector:last").val() || "").split(" (")[0];
		var id = toID(name.replace(/♀/g, " f").replace(/♂/g, " m"));
		if (id) window.location = `#/dex/species/${id}`;
	});
	$(iconDropzones).on({
		dragover: over,
		dragleave: leave,
		drop: iconDrop
	});
	$(setDropzones).on({
		dragover: over,
		dragleave: leave,
		drop: setDrop
	});
	$(".teambox-searchbar").on("input", function() {
		var term = $(this).val().toLowerCase();
		if (term) {
			$("#box1 .pokemon-icon, #box2 .pokemon-icon").each(function() {
				if ($(this).attr("data-set").toLowerCase().includes(term)) $(this).show();
				else $(this).hide();
			});
			searchActive = true;
		} else {
			$("#box1 .pokemon-icon, #box2 .pokemon-icon").show();
			searchActive = false;
		}
	}).val("");

	var version = localStorage.version;
	if (version != VERSION) {
		alert(`Changelog (${VERSION}):\n` + CHANGELOG);
		localStorage.version = VERSION;
	}

	setInterval(checkForUpdate, 60000);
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