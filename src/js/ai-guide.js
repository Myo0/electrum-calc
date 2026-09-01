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
