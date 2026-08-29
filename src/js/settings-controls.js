SETTINGS = {
    gender: "Male",
    starter: "Turtwig",
    dupeTracker: true,
    showAIFlags: true,
    dupes: [],
    luaScript: "PK_Script"
};

function saveSettings() {
    localStorage.settings = JSON.stringify(SETTINGS);
}

$(document).ready(function() {
    if (!localStorage.settings) {
        saveSettings();
    }
    SETTINGS = {...SETTINGS, ...JSON.parse(localStorage.settings)};
    saveSettings();
    setRival2Gender();
    setStarters();

    $(`#${SETTINGS.gender.toLowerCase()}:radio[name='gender']`).prop("checked", true).change();
    $(`#${SETTINGS.starter.toLowerCase()}:radio[name='starter']`).prop("checked", true).change();
    $(`#${prefersDarkTheme ? "dark" : "light"}:radio[name='theme']`).prop("checked", true).change();
    $(`#dupeTracker`).prop("checked", SETTINGS.dupeTracker).change();
    $(`#showAIFlags`).prop("checked", SETTINGS.showAIFlags).change();
    $("#dupes").val(SETTINGS.dupes.join("\n")).change().prop("disabled", !SETTINGS.dupeTracker);
    $(`#${SETTINGS.luaScript.toLowerCase()}:radio[name='luaScript']`).prop("checked", true).change();

    $("input:radio[name='gender']").change(function () {
    	SETTINGS.gender = $(this).val();
    	setRival2Gender();
        saveSettings();
    });
    $("input:radio[name='starter']").change(function () {
    	SETTINGS.starter = $(this).val();
    	setStarters();
        saveSettings();
    });
    $("input:radio[name='theme']").change(function () {
        setDarkTheme($(this).val() == "Dark");
    });
    $("input#dupeTracker").change(function () {
    	SETTINGS.dupeTracker = $(this).prop("checked");
    	$("#dupes").prop("disabled", !SETTINGS.dupeTracker);
        saveSettings();
    });
    $("input#showAIFlags").change(function () {
        SETTINGS.showAIFlags = $(this).prop("checked");
        // Show or hide all existing flag boxes immediately
        if (SETTINGS.showAIFlags) {
            $(".ai-flags-box[data-has-flags='true']").removeClass("hide");
        } else {
            $(".ai-flags-box").addClass("hide");
        }
        saveSettings();
    });
    $("textarea#dupes").change(function () {
        var lines = $(this).val().split("\n");
        var dupes = [];
    	for (var i in lines) {
            var str = toID(lines[i]);
            if (SPECIES[str]) {
                var species = SPECIES[str];
                if (species.baseSpecies) species = SPECIES[species.baseSpecies];
                while (species.prevo) species = SPECIES[species.prevo];
                if (!dupes.includes(species.id)) dupes.push(species.id);
            } else if (LOCATIONS[str]) {
                var location = LOCATIONS[str];
                if (!dupes.includes(location.id)) dupes.push(location.id);
            }
        }
        SETTINGS.dupes = dupes;
        saveSettings();
    });
    $("input:radio[name='luaScript']").change(function () {
    	SETTINGS.luaScript = $(this).val();
        saveSettings();
    });

    // DEV ONLY: rebuild Electrum data from a local hg-engine working tree
    // (server.js POST /dev/refresh). Only shows when served from localhost;
    // the deployed GitHub Pages build has no server, so the fetch just 404s.
    if (/^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(location.hostname)) {
        var devBox =
            '<fieldset class="settings-container" id="dev-tools">' +
            '<legend align="center">Dev</legend>' +
            '<button id="refresh-hg-data" class="btn">Refresh data from hg-engine</button>' +
            '<div id="refresh-hg-status"></div>' +
            '</fieldset>';
        $(devBox).insertAfter("#settings-wrapper > hr");
        $("#refresh-hg-data").on("click", function () {
            var $b = $(this), $s = $("#refresh-hg-status");
            $b.prop("disabled", true);
            $s.removeClass("warn").text("Rebuilding from local hg-engine…");
            fetch("/dev/refresh", { method: "POST" })
                .then(function (r) { return r.json(); })
                .then(function (x) {
                    if (!x.ok) throw new Error("[" + x.stage + "] " + x.error);
                    $s.text("Done in " + (x.ms / 1000).toFixed(1) + "s — reloading…");
                    setTimeout(function () { location.reload(); }, 400);
                })
                .catch(function (e) {
                    $b.prop("disabled", false);
                    $s.addClass("warn").text("Refresh failed: " + e.message);
                    console.log(e);
                });
        });
    }
});