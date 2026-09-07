// Collapsible sections. Each h2.ai-section plus the run of elements up to the next h2.ai-section
// becomes one toggle group; collapsed state is remembered in localStorage. Runs before the
// Section D filter below so that filter still sees its rows as ordinary siblings.
$(function () {
    var $wrap = $("#ai-wrapper");
    if (!$wrap.length) return;

    var STORE_KEY = "aiGuideCollapsed";
    var collapsed = {};
    try {
        collapsed = JSON.parse(localStorage.getItem(STORE_KEY)) || {};
    } catch (e) {
        collapsed = {};
    }

    function persist() {
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify(collapsed));
        } catch (e) { /* storage unavailable (private mode etc.) */ }
    }

    $wrap.find("h2.ai-section").each(function () {
        var $h = $(this);
        // Stable key: the "0" / "A" / "B" ... prefix before the middot, so renaming a section
        // heading doesn't lose the saved state.
        var key = ($h.text().split("·")[0].trim()) || $h.text().trim();

        var $sibs = $h.nextUntil("h2.ai-section");
        if ($sibs.length) $sibs.wrapAll('<div class="ai-section-body"></div>');

        $h.attr({ tabindex: 0, role: "button", title: "Click to collapse / expand" });

        function setState(isCollapsed, save) {
            $h.toggleClass("collapsed", isCollapsed);
            $h.attr("aria-expanded", String(!isCollapsed));
            if (save) {
                if (isCollapsed) collapsed[key] = 1; else delete collapsed[key];
                persist();
            }
        }

        setState(!!collapsed[key], false);

        $h.on("click", function () {
            setState(!$h.hasClass("collapsed"), true);
        });
        $h.on("keydown", function (e) {
            if (e.key === "Enter" || e.key === " " || e.keyCode === 13 || e.keyCode === 32) {
                e.preventDefault();
                setState(!$h.hasClass("collapsed"), true);
            }
        });
    });
});

// Section D live filter: hides .rule rows (and empties .ai-group headers) that don't match.
$(function () {
    var $input = $("#ai-d-filter");
    if (!$input.length) return;

    // Everything after the filter box, inside #ai-wrapper.
    var $filterable = $input.nextAll("p.rule, p.ai-group, p:not(.ai-note)");

    function apply() {
        var q = $input.val().trim().toLowerCase();
        if (!q) {
            $filterable.show();
            $("p.ai-group", "#ai-wrapper").show();
            return;
        }
        var $groups = $filterable.filter("p.ai-group");
        $groups.each(function () {
            var $g = $(this);
            var visibleInGroup = 0;
            var $rows = $g.nextUntil("p.ai-group", "p.rule");
            $rows.each(function () {
                var hit = $(this).text().toLowerCase().indexOf(q) !== -1
                    || $(this).find("[data-tip]").filter(function () {
                        return this.getAttribute("data-tip").toLowerCase().indexOf(q) !== -1;
                    }).length > 0;
                $(this).toggle(hit);
                if (hit) visibleInGroup++;
            });
            // also match on the group name itself
            if ($g.text().toLowerCase().indexOf(q) !== -1) {
                $rows.show();
                visibleInGroup = $rows.length;
            }
            $g.toggle(visibleInGroup > 0);
        });
        // stray non-group paragraphs between the filter and the first group
        $filterable.filter("p:not(.rule):not(.ai-group)").each(function () {
            $(this).toggle($(this).text().toLowerCase().indexOf(q) !== -1);
        });
    }

    $input.on("input", apply);
});
