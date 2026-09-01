$("#calc").prop("checked", true);

$(".tab").on({
    click: function() {
        var tab = $(this).attr("id");
        window.location = `#/${tab}`;
    }
});

CURRENT_TAB = "calc";
function changeTab(tab) {
    if (tab == CURRENT_TAB) return;
	$(".wrapper").hide();
    if (!["calc", "box", "settings", "ai"].includes(tab)) tab = "calc";
    $(`#${tab}-wrapper`).show();
    $(".tabSelection").detach().appendTo(`#${tab}-wrapper .settings`);
    $(`#${tab}:radio[name='tab']`).prop("checked", true).change();
    CURRENT_TAB = tab;
}

LAST_HASH = "";
function navigate(hash) {
    if (hash == LAST_HASH) return;
    LAST_HASH = hash;
    hash = hash.split("#/")[1];
    var tab = hash.split("/")[0];
    if (tab != CURRENT_TAB) changeTab(tab);
}

$(window).on("ready popstate", function() {
    navigate(window.location.hash);
});
