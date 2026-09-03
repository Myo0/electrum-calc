$("#calc").prop("checked", true);

$(".tab").on({
    click: function() {
        var tab = $(this).attr("id");
        window.location = `#/${tab}${tab == "dex" && typeof LAST_DEX_ENTRY !== "undefined" && LAST_DEX_ENTRY ? `/${LAST_DEX_ENTRY}` : ""}`;
    }
});

CURRENT_TAB = "calc";
function changeTab(tab) {
    if (tab == CURRENT_TAB) return;
	$(".wrapper").hide();
    if (!["dex", "calc", "box", "settings", "ai"].includes(tab)) tab = "calc";
    $(`#${tab}-wrapper`).show();
    $(".tabSelection").detach().appendTo(`#${tab}-wrapper .settings`);
    $(`#${tab}:radio[name='tab']`).prop("checked", true).change();
    if (tab == "dex") $(".dex-searchbar").val("").trigger("input").select();
    else if (window.DexSpriteVM) DexSpriteVM.stop();
    CURRENT_TAB = tab;
}

LAST_HASH = "";
// Breadcrumb of dex hashes visited, so the panel "Back" button can pop one level
// (move -> species -> list) instead of always jumping to the list. Reset on leaving
// the dex tab. A single-entry trail means we deep-linked straight into a panel, so
// Back should fall back to the list rather than leaving the site.
DEX_TRAIL = [];
function navigate(hash) {
    if (hash == LAST_HASH) return;
    LAST_HASH = hash;
    if (hash.indexOf("#/dex") === 0) {
        if (DEX_TRAIL.length >= 2 && DEX_TRAIL[DEX_TRAIL.length - 2] === hash) DEX_TRAIL.pop();  // history.back()
        else if (DEX_TRAIL[DEX_TRAIL.length - 1] !== hash) DEX_TRAIL.push(hash);
    } else {
        DEX_TRAIL = [];
    }
    hash = hash.split("#/")[1];
    var tab = hash.split("/")[0];
    if (tab != CURRENT_TAB) changeTab(tab);
    if (tab == "dex") {
        var target = hash.split(/\/(.*)/s);
        if (target.length > 1 && typeof loadDexEntry === "function") loadDexEntry(target[1]);
        else if (typeof showDexList === "function") showDexList();
    }
}

$(window).on("ready popstate hashchange", function() {
    navigate(window.location.hash);
});
