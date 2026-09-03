// Extract NARC a/0/9/0 (the per-animId sprite-transform bytecode programs) into JSON.
//
//   node import/electrum/anim/extract_a090.mjs [path-to-a_0_9_0]
//
// Source of truth: hg-engine base/root/a/0/9/0. A copy is vendored next to this file.
// Each of the 143 members is a flat little-endian u32 stream consumed by the VM in
// asm/unk_02016EDC.s (dispatch sub_020170FC, routine table _020F61F8).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = process.argv[2] || path.join(HERE, 'a_0_9_0.narc');
const buf = fs.readFileSync(src);

function readNarc(d) {
  if (d.toString('ascii', 0, 4) !== 'NARC') throw new Error('not a NARC');
  if (d.toString('ascii', 0x10, 0x14) !== 'BTAF') throw new Error('no BTAF');
  const btafSize = d.readUInt32LE(0x14);
  const count = d.readUInt32LE(0x18);
  const fat = [];
  for (let i = 0, o = 0x1c; i < count; i++, o += 8) fat.push([d.readUInt32LE(o), d.readUInt32LE(o + 4)]);
  const btnfOff = 0x10 + btafSize;
  if (d.toString('ascii', btnfOff, btnfOff + 4) !== 'BTNF') throw new Error('no BTNF');
  const btnfSize = d.readUInt32LE(btnfOff + 4);
  const gmifOff = btnfOff + btnfSize;
  if (d.toString('ascii', gmifOff, gmifOff + 4) !== 'GMIF') throw new Error('no GMIF');
  const data0 = gmifOff + 8;
  return fat.map(([s, e]) => d.subarray(data0 + s, data0 + e));
}

const members = readNarc(buf);
const programs = members.map((m, id) => {
  const words = [];
  for (let i = 0; i + 4 <= m.length; i += 4) words.push(m.readUInt32LE(i));
  return { id, bytes: m.length, words };
});

const out = path.join(HERE, 'programs.json');
fs.writeFileSync(out, JSON.stringify(programs));
console.log(`wrote ${programs.length} programs -> ${out}`);
console.log('sizes:', programs.map(p => p.bytes).join(' '));
