const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");
const express = require("express");
// Resolve the @smogon/calc subpackage by path so this works without the
// node_modules/calc symlink that `subpkg` is supposed to create (it doesn't
// reliably, and `npm install` wipes it).
const calc = require("./calc");
const app = express();

const DIST = path.join(__dirname, "dist");
if (!fs.existsSync(path.join(DIST, "index.html"))) {
	console.warn("dist/index.html not found - run `npm run build` first.");
}

app.listen(3000, () => {
	console.log("Server running on http://localhost:3000");
});

// parse application/json
app.use(express.json())

app.get("/calculate",(req, res, next) => {
	const gen = calc.Generations.get((typeof req.body.gen === 'undefined') ? 9 : req.body.gen);
	let error = "";
	if(typeof req.body.attackingPokemon === 'undefined')
		error += "attackingPokemon must exist and have a valid pokemon name\n";
	if(typeof req.body.defendingPokemon === 'undefined')
		error += "defendingPokemon must exist and have a valid pokemon name\n";
	if(error)
		throw new Error(error)
	const result = calc.calculate(
		gen,
		new calc.Pokemon(gen, req.body.attackingPokemon, req.body.attackingPokemonOptions),
		new calc.Pokemon(gen, req.body.defendingPokemon, req.body.defendingPokemonOptions),
		new calc.Move(gen, req.body.moveName),
		new calc.Field((typeof req.body.field === 'undefined') ? undefined : req.body.field)
	);
	res.json(result);
})

// ---------------------------------------------------------------------------
// DEV ONLY: rebuild the Electrum data from a LOCAL hg-engine working tree so
// trainer/stat tweaks show up in the calc without committing them. server.js is
// never deployed (GitHub Pages is static), so this route only exists in dev.
// Point it elsewhere with HG_ENGINE_SRC=/path/to/repo.
// ---------------------------------------------------------------------------
const HG_ENGINE_SRC = process.env.HG_ENGINE_SRC ||
	path.join(__dirname, "..", "hg-engine-electrum-dev");

app.post("/dev/refresh", (req, res) => {
	if (!fs.existsSync(path.join(HG_ENGINE_SRC, "data"))) {
		return res.status(404).json({ ok: false, stage: "resolve",
			error: "hg-engine repo not found at " + HG_ENGINE_SRC + " (set HG_ENGINE_SRC)" });
	}
	const t0 = Date.now();
	const opts = { cwd: __dirname, maxBuffer: 64 * 1024 * 1024 };
	execFile("node", ["import/electrum/extract.mjs", "--src", HG_ENGINE_SRC], opts, (e1, o1, s1) => {
		if (e1) return res.status(500).json({ ok: false, stage: "extract", error: String(s1 || e1) });
		// `npm run compile` = calc tsc + `node build view` (cachebusts dist/index.html)
		execFile("npm", ["run", "compile"], { ...opts, shell: true }, (e2, o2, s2) => {
			if (e2) return res.status(500).json({ ok: false, stage: "compile", error: String(s2 || e2) });
			const tail = (o1 + "\n" + o2).trim().split("\n").slice(-14).join("\n");
			res.json({ ok: true, src: HG_ENGINE_SRC, ms: Date.now() - t0, out: tail });
		});
	});
});

app.use(express.static(DIST))
