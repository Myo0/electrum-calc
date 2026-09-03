// Disassemble a/0/9/0 programs.
//   node import/electrum/anim/disasm.mjs            # all 143 + opcode coverage
//   node import/electrum/anim/disasm.mjs 2 5 7 10   # verbose for these animIds
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { OPS, ATTR, TWEEN_DEST, WAVE, COMBINE } from './opcodes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const programs = JSON.parse(fs.readFileSync(path.join(HERE, 'programs.json'), 'utf8'));
const s32 = w => w | 0;
const hx = w => '0x' + (w >>> 0).toString(16);

// returns {text, n} where n = words consumed
function readArg(w, pc, spec) {
  const v = w[pc];
  if (v === undefined) return { text: '<eof>', n: 0 };
  switch (spec) {
    case 'reg':   return { text: 'r' + (v & 7), n: 1 };
    case 'imm':   return { text: String(s32(v)), n: 1 };
    case 'attr':  return { text: ATTR[v & 0xff] || 'attr' + (v & 0xff), n: 1 };
    case 'mode':  return { text: 'm' + hx(v & 0xff), n: 1 };
    case 'modeb': return { text: hx(v & 0xff), n: 1 };
    case 'cmpb': { const c = v & 0xff; return { text: c === 0x0f ? 'if<' : c === 0x10 ? 'if>' : c === 0x11 ? 'if=' : 'cmp' + hx(c), n: 1 }; }
    case 'opnd3': {  // sub_020175EC operand: mode byte + reg, then imm (0x14) or reg (0x15)
      const m = v & 0xff;
      if (m === 0x14) return { text: `r${w[pc + 1] & 7},${s32(w[pc + 2] ?? 0)}`, n: 3 };
      return { text: `r${w[pc + 1] & 7},r${w[pc + 2] & 7}`, n: 3 };
    }
    case 'opmode': return { text: (v & 0xff) === 0x16 ? '=' : (v & 0xff) === 0x17 ? '+=' : '?' + hx(v & 0xff), n: 1 };
    case 'accsel': { const A = {8:'x1',9:'y1',0xa:'x2',0xb:'y2',0xc:'sw',0xd:'sh',0xe:'rot'}; return { text: A[v & 0xff] || 'acc?' + hx(v & 0xff), n: 1 }; }
    case 'src2': {                                   // sub_020172C8: 0x12 reg+imm, 0x13 reg,reg
      const m = v & 0xff;
      if (m === 0x12) return { text: `r${w[pc + 1] & 7},${s32(w[pc + 2] ?? 0)}`, n: 3 };
      if (m === 0x13) return { text: `r${w[pc + 1] & 7},r${w[pc + 2] & 7}`, n: 3 };
      return { text: `?src2(${hx(m)})`, n: 1 };
    }
    case 'src3': {                                   // sub_0201733C: modeA, modeB, valA, valB
      const mA = v & 0xff, mB = w[pc + 1] & 0xff;
      const a = mA === 0x12 ? String(s32(w[pc + 2] ?? 0)) : `r${w[pc + 2] & 7}`;
      const b = mB === 0x12 ? String(s32(w[pc + 3] ?? 0)) : `r${w[pc + 3] & 7}`;
      return { text: `${a},${b}`, n: 4 };
    }
    case 'src': {                                    // sub_0201733C / _173C8
      const m = v & 0xff;
      if (m === 0x14) return { text: String(s32(w[pc + 1] ?? 0)), n: 2 };
      if (m === 0x15) return { text: 'r' + (w[pc + 1] & 7), n: 2 };
      return { text: `?src(${hx(m)})`, n: 1 };
    }
    case 'sincos': {                                 // sub_020173C8: d, k, amp(src), angle-offset(src)
      let n = 2, parts = [`d=r${v & 7}`, `k=r${w[pc + 1] & 7}`];
      for (const lbl of ['amp', 'off']) {
        const m = w[pc + n] & 0xff;
        if (m === 0x14) { parts.push(`${lbl}=${s32(w[pc + n + 1] ?? 0)}`); n += 2; }
        else if (m === 0x15) { parts.push(`${lbl}=r${w[pc + n + 1] & 7}`); n += 2; }
        else { parts.push(`${lbl}?${hx(m)}`); n += 1; }
      }
      return { text: parts.join(' '), n };
    }
    case 'tw6': case 'tw4': case 'tw3': {            // sub_02017C78: combine, startDelay, N params
      const np = spec === 'tw6' ? 6 : spec === 'tw4' ? 4 : 3;
      const combine = COMBINE[w[pc] & 0xff] || hx(w[pc] & 0xff);
      const p = [];
      for (let i = 0; i < np; i++) p.push(w[pc + 2 + i]);
      const wave = WAVE[p[0] & 0xff] || hx(p[0] & 0xff);
      const dest = TWEEN_DEST[p[1] & 0xff] || TWEEN_DEST[p[0] & 0xff] || '?';
      const desc = np === 6
        ? `${combine} ${dest} = ${wave}(base+${hx(p[3])}*t)*${s32(p[2])} dur=${s32(p[5])}`
        : `${combine} [${p.map(hx).join(' ')}]`;
      return { text: desc, n: 2 + np };
    }
    default: return { text: '?', n: 1 };
  }
}

function disasm(prog) {
  const w = prog.words, out = [];
  let pc = 0, g = 0;
  while (pc < w.length && g++ < 400) {
    const op = w[pc];
    const spec = OPS[op];
    if (!spec) { out.push(`  ${String(pc).padStart(3)}: .word ${hx(op)}`); pc++; continue; }
    let cur = pc + 1, parts = [];
    for (const a of spec.args) { const r = readArg(w, cur, a); parts.push(r.text); cur += r.n; }
    out.push(`  ${String(pc).padStart(3)}: ${spec.name}${spec.todo ? '*' : ''} ${parts.join(', ')}`.trimEnd());
    if (op === 0) break;
    pc = cur;
  }
  return out.join('\n');
}

const pick = process.argv.slice(2).map(Number);
if (pick.length) {
  for (const id of pick) {
    const p = programs[id];
    console.log(`\n=== animId ${id}  (${p.bytes} bytes) ===`);
    console.log('  raw ' + p.words.map(hx).join(' '));
    console.log(disasm(p));
  }
} else {
  const seen = {}, todo = {};
  for (const p of programs) {
    let pc = 0, g = 0;
    while (pc < p.words.length && g++ < 400) {
      const op = p.words[pc], spec = OPS[op];
      if (!spec) { pc++; continue; }
      seen[op] = (seen[op] || 0) + 1;
      if (spec.todo) todo[op] = 1;
      let cur = pc + 1;
      for (const a of spec.args) cur += readArg(p.words, cur, a).n;
      if (op === 0) break;
      pc = cur;
    }
  }
  let clean = 0, dirty = 0;
  for (const p of programs) {
    let pc = 0, g = 0, ok = true;
    while (pc < p.words.length && g++ < 400) {
      const op = p.words[pc], spec = OPS[op];
      if (!spec) { ok = false; break; }
      let cur = pc + 1;
      for (const a of spec.args) cur += readArg(p.words, cur, a).n;
      if (op === 0) break;
      pc = cur;
    }
    ok ? clean++ : dirty++;
  }
  console.log('opcode usage (idx: count  name):');
  for (const k of Object.keys(seen).map(Number).sort((a, b) => a - b))
    console.log(`  ${String(k).padStart(2)}: ${String(seen[k]).padStart(4)}  ${OPS[k].name}${OPS[k].todo ? '  *TODO' : ''}`);
  console.log(`\nprograms decoding cleanly to an end op: ${clean}/143   (garbled: ${dirty})`);
  console.log('TODO opcodes seen:', Object.keys(todo).map(Number).sort((a, b) => a - b).join(', ') || '(none)');
}
