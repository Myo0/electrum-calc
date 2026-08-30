SETTINGS = {};

function saveSettings() {
    localStorage.settings = JSON.stringify(SETTINGS);
}

$(document).ready(function() {
    if (!localStorage.settings) {
        saveSettings();
    }
    SETTINGS = {...SETTINGS, ...JSON.parse(localStorage.settings)};
    saveSettings();

    $(`#${prefersDarkTheme ? "dark" : "light"}:radio[name='theme']`).prop("checked", true).change();

    $("input:radio[name='theme']").change(function () {
        setDarkTheme($(this).val() == "Dark");
    });

    // Damage notation (% of HP vs raw HP) — persisted, drives the `notation` global
    // that the result renderers pass to moveDesc()/fullDesc().
    var savedNotation = localStorage.notation === "HP" ? "HP" : "%";
    notation = savedNotation;
    $("input:radio[name='notation'][value='" + savedNotation + "']").prop("checked", true);
    $("input:radio[name='notation']").change(function () {
        notation = $(this).val();
        try { localStorage.notation = notation; } catch (e) {}
        if (typeof performCalculations === "function") performCalculations();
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
