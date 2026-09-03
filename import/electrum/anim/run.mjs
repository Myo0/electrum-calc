// Run one animId program through the VM and print the per-tick transform.
//   node import/electrum/anim/run.mjs <animId> [ticks]
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { AnimVM } from './anim_vm.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const programs = JSON.parse(fs.readFileSync(path.join(HERE, 'programs.json'), 'utf8'));

const id = Number(process.argv[2] ?? 2);
const ticks = Number(process.argv[3] ?? 90);
const vm = new AnimVM(programs[id], {
  onOp: (pc, name) => process.env.TRACE && console.log(`      op @${String(pc).padStart(3)}  ${name}`),
});

console.log(`animId ${id}  (${programs[id].bytes} bytes)\n`);
console.log('  t   dx     dy     rot(deg)  scaleX   scaleY');
console.log('  ' + '-'.repeat(48));
const rows = vm.run(ticks);
let lastKey = '';
for (const r of rows) {
  const key = `${r.dx}|${r.dy}|${r.rot.toFixed(4)}|${r.sx.toFixed(4)}|${r.sy.toFixed(4)}`;
  if (key === lastKey && r.t > 2 && r.t < ticks - 1) continue;   // collapse static runs
  lastKey = key;
  console.log(`  ${String(r.t).padStart(2)}  ${String(r.dx).padStart(5)}  ${String(r.dy).padStart(5)}  ` +
    `${(r.rot * 180 / Math.PI).toFixed(2).padStart(8)}  ${r.sx.toFixed(4)}  ${r.sy.toFixed(4)}`);
}
if (vm.warns.size) console.log('\n  warnings:', [...vm.warns].join('; '));
