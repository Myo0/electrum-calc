// Interpreter for the a/0/9/0 sprite-transform bytecode (per-species "extra" battle
// animation that plays alongside the drawn sprite frames).
//
// Faithful to pret/pokeheartgold asm/unk_02016EDC.s:
//   sub_020170FC   per-tick executor (run tweens -> if flag1CD & tween active: commit+wait
//                  -> else walk program until a yield / end)
//   _020F61F8      34-entry opcode table            (see opcodes.mjs)
//   sub_02017C78   tween allocator (4 slots)        easing types 0..4 = _020F61BC
//   sub_020179D4   commit_pos   X = homeX +/- (x1+x2),  Y = homeY + (y1+y2)
//   sub_02017A1C   commit_scale AFFINEW = 0x100+sw, AFFINEH = 0x100+sh, ZROT = rot
//   flag_1cd (op 24) = "commit every tick and stall the program until all tweens finish"
//
// UNMODELLED: op 3 (conditional write, 12 programs use it), op 32/33 (palette fade).
// Everything else is implemented. affine unit 0x100 = 1.0 (8.8 fixed); rotation is a
// u16 angle (0x10000 = full turn); FX_SinCosTable_ has 0x1000 entries / turn, s16 4.12.
import { OPS, TWEEN_PARAMS, TWEEN_TARGET_SEL } from './opcodes.mjs';

const S32 = n => n | 0;
const U16 = n => n & 0xffff;
const TWEEN_DEST_ACC = { 0x23: 'x2', 0x24: 'y2', 0x25: 'sw', 0x26: 'sh', 0x27: 'rot' };
const ACC_BY_SEL = { 0x08: 'x1', 0x09: 'y1', 0x0a: 'x2', 0x0b: 'y2', 0x0c: 'sw', 0x0d: 'sh', 0x0e: 'rot' };

function fxSin(i) { return Math.round(Math.sin((i & 0xfff) / 0x1000 * 2 * Math.PI) * 0x1000); }
function fxCos(i) { return Math.round(Math.cos((i & 0xfff) / 0x1000 * 2 * Math.PI) * 0x1000); }
function waveform(sel, phase16) {
  const i = (phase16 >> 4) & 0xfff;
  if (sel === 0x1e) return fxSin(i);
  if (sel === 0x1f) return fxCos(i);
  if (sel === 0x20) return -fxSin(i);
  if (sel === 0x21) return -fxCos(i);
  return 0;
}
const idiv = (a, b) => (b === 0 ? 0 : Math.trunc(a / b));

export class AnimVM {
  constructor(program, opts = {}) {
    this.words = program.words || program;
    this.animId = program.id ?? -1;
    this.flip = !!opts.flip;
    this.onOp = opts.onOp || null;   // (pc, name, extra) trace hook
    this.reset();
  }

  reset() {
    this.pc = 0;
    this.reg = new Int32Array(8);
    this.acc = { x1: 0, y1: 0, x2: 0, y2: 0, sw: 0, sh: 0, rot: 0 };
    this.tweens = [];                 // active tween slots (cap 4)
    this.loop = null;                 // {startPC, count, idx}
    this.delay = 0;
    this.flag1cd = false;
    this.finished = false;
    this.tick_n = 0;
    // committed output transform (what the renderer consumes)
    this.out = { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1 };
    this.warns = new Set();
  }

  // ---- operand readers: each advances PC by one word, low byte = tag/index -------
  w() { return this.words[this.pc] ?? 0; }
  next() { this.pc++; return this.words[this.pc] ?? 0; }        // sub_02017214/_1726C
  nextByte() { return this.next() & 0xff; }                      // sub_02017280/_294

  readSrc() {  // mode 0x14 -> imm word ; 0x15 -> reg[idx]
    const m = this.nextByte();
    if (m === 0x14) return S32(this.next());
    if (m === 0x15) return this.reg[this.nextByte() & 7];
    this.warns.add(`src mode ${m.toString(16)}`);
    return 0;
  }
  readSrc2() {  // add/mul: sub_020172C8 -> submode 0x12: reg + imm ; 0x13: reg, reg
    const m = this.nextByte();
    if (m === 0x12) return [this.reg[this.nextByte() & 7], S32(this.next())];
    if (m === 0x13) return [this.reg[this.nextByte() & 7], this.reg[this.nextByte() & 7]];
    this.warns.add(`src2 mode ${m.toString(16)}`);
    return [0, 0];
  }
  readSrc3() {  // sub/div/mod: sub_0201733C -> modeA, modeB, valA, valB  (0x12 imm, 0x13 reg)
    const mA = this.nextByte(), mB = this.nextByte();
    const a = mA === 0x12 ? S32(this.next()) : this.reg[this.nextByte() & 7];
    const b = mB === 0x12 ? S32(this.next()) : this.reg[this.nextByte() & 7];
    return [a, b];
  }

  // ---- tween slot ----------------------------------------------------------------
  startTween(type) {
    const combine = this.nextByte();       // slot[0x2c]  (0x18 set / 0x19 add / 0x1a ...)
    const startDelay = this.nextByte();     // slot[0x2d]
    const np = TWEEN_PARAMS[type];
    const p = [];
    for (let i = 0; i < np; i++) p.push(S32(this.next()));
    const destSel = p[TWEEN_TARGET_SEL[type]] & 0xff;
    const dest = TWEEN_DEST_ACC[destSel] || 'sh';
    const tw = { type, combine, startDelay, p, dest, t: 0, work: 0, active: true, base: this.acc[dest] };
    // engine reuses one of 4 slots whose animation has finished (sub_02017220)
    const free = this.tweens.findIndex(t => !t.active);
    if (free >= 0) this.tweens[free] = tw;
    else if (this.tweens.length < 4) this.tweens.push(tw);
  }

  stepTween(tw) {
    if (!tw.active) return;
    if (tw.startDelay > 0) { tw.startDelay--; return; }
    const p = tw.p;
    let val = 0, doneWhen;
    switch (tw.type) {
      case 0: {  // sine, linear phase (sub_02017D20)
        const phase = U16(p[4] + p[3] * (tw.t + 1));
        val = (waveform(p[0] & 0xff, phase) * p[2]) >> 12;
        doneWhen = p[5];
        break;
      }
      case 1: {  // sine, phase normalised over duration (sub_02017DD8) -- one-shot ease
        const phase = U16(p[4] + idiv(p[3] * (tw.t + 1), p[5]));
        val = (waveform(p[0] & 0xff, phase) * p[2]) >> 12;
        doneWhen = p[5];
        break;
      }
      case 2:    // linear accumulate (sub_02017E98): dest += p1 + p2*t
        val = p[1] + p[2] * tw.t;
        doneWhen = p[3];
        this.acc[tw.dest] += val;
        tw.t++; if (tw.t >= doneWhen) tw.active = false;
        return;
      case 3:    // linear interp to target (sub_02017ED4): dest = p1*(t+1)/p2
        this.acc[tw.dest] = idiv(p[1] * (tw.t + 1), p[2]);
        tw.t++; if (tw.t >= p[2]) tw.active = false;
        return;
      case 4: {   // accelerating ramp to target p[3] (sub_02017F10)
        const d = p[1] + p[2] * tw.t;
        tw.work += d;
        if (d < 0 ? tw.work <= p[3] : tw.work >= p[3]) { tw.work = p[3]; tw.active = false; }
        this.putTween(tw, tw.work);
        tw.t++;
        return;
      }
    }
    // types 0/1
    this.putTween(tw, val);
    tw.t++;
    if (tw.t >= doneWhen) tw.active = false;
  }

  // sub_02017BC8 combine: 0x18 dest=val, 0x19 dest=base+val, 0x1a dest+=val
  putTween(tw, val) {
    if (tw.combine === 0x19) this.acc[tw.dest] = tw.base + val;
    else if (tw.combine === 0x1a) this.acc[tw.dest] += val;
    else this.acc[tw.dest] = val;
  }

  anyTweenActive() { return this.tweens.some(t => t.active); }

  // ---- transform commit --------------------------------------------------------
  commit() {
    const a = this.acc;
    this.out.dx = (this.flip ? -1 : 1) * (a.x1 + a.x2);
    this.out.dy = a.y1 + a.y2;
    this.out.sx = (0x100 + a.sw) / 256;
    this.out.sy = (0x100 + a.sh) / 256;
    this.out.rot = U16(a.rot) / 0x10000 * 2 * Math.PI;
  }
  resetXform() { this.acc = { x1: 0, y1: 0, x2: 0, y2: 0, sw: 0, sh: 0, rot: 0 }; this.commit(); }

  // ---- one opcode ------------------------------------------------------------
  step() {
    const op = this.w();
    const spec = OPS[op];
    const at = this.pc;
    if (!spec) { this.warns.add(`bad opcode ${op} @${at}`); this.finished = true; return; }
    let stop = false;

    switch (op) {
      case 0: this.resetXform(); this.finished = true; stop = true; break;      // reset + terminate (pic[0x1c])
      case 1: stop = true; break;                                               // yield 1 tick, PC continues (pic[0x18])
      case 2: this.resetXform(); break;                                          // reset_xform
      case 3: { // conditional register write (sub_020175EC)
        const ma = this.nextByte();
        const a = this.reg[this.nextByte() & 7];
        const b = ma === 0x14 ? S32(this.next()) : this.reg[this.nextByte() & 7];
        const oper = this.nextByte();                       // 0x0f A<B, 0x10 A>B, 0x11 A==B
        const got = a < b ? 0x0f : a > b ? 0x10 : 0x11;
        const md = this.nextByte();
        const dst = this.nextByte() & 7;
        const val = md === 0x14 ? S32(this.next()) : this.reg[this.nextByte() & 7];
        if (oper === got) this.reg[dst] = val;
        break;
      }
      case 4: { const r = this.nextByte() & 7; this.reg[r] = S32(this.next()); break; }         // set_reg
      case 5: { const src = this.nextByte() & 7; const dst = this.nextByte() & 7; this.reg[dst] = this.reg[src]; break; } // mov
      case 6: { const r = this.nextByte() & 7; const [x, y] = this.readSrc2(); this.reg[r] = S32(x + y); break; }   // add
      case 7: { const r = this.nextByte() & 7; const [x, y] = this.readSrc2(); this.reg[r] = S32(x * y); break; }   // mul
      case 8: { const r = this.nextByte() & 7; const [x, y] = this.readSrc3(); this.reg[r] = S32(x - y); break; }   // sub
      case 9: { const r = this.nextByte() & 7; const [x, y] = this.readSrc3(); this.reg[r] = idiv(x, y); break; }   // div
      case 10: { const r = this.nextByte() & 7; const [x, y] = this.readSrc3(); this.reg[r] = y ? S32(x % y) : 0; break; } // mod
      case 11: { const n = S32(this.next()); this.loop = { startPC: this.pc + 1, count: n, idx: 0 }; break; }       // loop_begin
      case 12: {                                                                                                    // loop_end
        if (this.loop) { this.loop.idx++; if (this.loop.idx < this.loop.count) this.pc = this.loop.startPC - 1; else this.loop = null; }
        break;
      }
      case 13: { const attr = this.nextByte(); const ch = this.nextByte() & 7; this.setAttr(attr, this.reg[ch]); break; } // setattr_r
      case 14: { const attr = this.nextByte(); const ch = this.nextByte() & 7; this.addAttr(attr, this.reg[ch]); break; } // addattr_r
      case 15: { const attr = this.nextByte(); const v = this.readSrc(); const m = this.nextByte(); (m === 0x17 ? this.addAttr : this.setAttr).call(this, attr, v); break; } // setattr_v
      case 16: case 17: {                                                                                           // reg_sin / reg_cos
        const d = this.nextByte() & 7; const k = this.nextByte() & 7;
        const amp = this.readSrc(); const off = this.readSrc();   // engine order: amplitude, then angle offset
        const ang = U16(this.reg[k] + off) >> 4 & 0xfff;
        const s = op === 16 ? fxSin(ang) : fxCos(ang);
        this.reg[d] = (s * amp) >> 12;
        break;
      }
      case 18: case 19: {                                                                                           // acc1 set/add (x1/y1)
        const ch = this.nextByte() & 7; const sel = this.nextByte();
        const key = sel === 9 ? 'y1' : 'x1';
        if (op === 18) this.acc[key] = this.reg[ch]; else this.acc[key] += this.reg[ch];
        break;
      }
      case 20: {                                                                                                    // acc_write
        const sel = this.nextByte(); const key = ACC_BY_SEL[sel] || 'sh';
        const v = this.readSrc(); const m = this.nextByte();
        if (m === 0x17) this.acc[key] += v; else this.acc[key] = v;
        break;
      }
      case 21: this.commit(); break;                                                                                // commit_pos (we commit all)
      case 22: this.commit(); break;                                                                                // commit_scale
      case 23: {                                                                                                    // acc2 set (x2/y2)
        const ch = this.nextByte() & 7; const sel = this.nextByte();
        this.acc[(sel === 9 || sel === 0x0b) ? 'y2' : 'x2'] = this.reg[ch];
        break;
      }
      case 24: this.flag1cd = true; stop = true; break;                                                             // flag_1cd -> commit + wait for tweens
      case 25: this.nextByte(); break;                                                                              // set_dir (cosmetic here)
      case 26: this.startTween(0); break;
      case 27: this.startTween(1); break;
      case 28: this.startTween(2); break;
      case 29: this.startTween(3); break;
      case 30: this.startTween(4); break;
      case 31: { this.delay = S32(this.next()); stop = true; break; }                                               // yield
      case 32: { this.nextByte(); this.nextByte(); this.nextByte(); this.next(); break; }                           // pal_fade (skip)
      case 33: break;                                                                                               // pal_resume
      default: this.warns.add(`unhandled op ${op}`); this.finished = true; stop = true;
    }
    if (this.onOp) this.onOp(at, spec.name, { acc: { ...this.acc }, tweens: this.tweens.length });
    this.pc++;   // dispatcher's trailing advance
    return stop;
  }

  setAttr(attr, v) {  // only the transform attrs matter for the renderer
    if (attr === 0) this.out.dx = v; else if (attr === 1) this.out.dy = v;
    else if (attr === 9) this.out.rot = U16(v) / 0x10000 * 2 * Math.PI;
    else if (attr === 12) this.out.sx = v / 256; else if (attr === 13) this.out.sy = v / 256;
  }
  addAttr(attr, v) {
    if (attr === 0) this.out.dx += v; else if (attr === 1) this.out.dy += v;
    else if (attr === 9) this.out.rot += U16(v) / 0x10000 * 2 * Math.PI;
    else if (attr === 12) this.out.sx += v / 256; else if (attr === 13) this.out.sy += v / 256;
  }

  // ---- one DS frame (60 Hz) --------------------------------------------------
  tick() {
    this.tick_n++;
    if (this.delay > 0) { this.delay--; for (const t of this.tweens) this.stepTween(t); this.commit(); return this.out; }
    for (const t of this.tweens) this.stepTween(t);
    this.tweens = this.tweens.filter(t => t.active || false).length ? this.tweens : this.tweens; // keep for trace
    if (this.flag1cd && this.anyTweenActive()) { this.commit(); return this.out; }
    if (this.flag1cd) this.flag1cd = false;      // all tweens done -> release the program
    if (this.finished) { this.commit(); return this.out; }
    let guard = 0;
    while (guard++ < 1000) {
      const stop = this.step();
      if (stop || this.finished) break;
      if (this.flag1cd && this.anyTweenActive()) break;
    }
    this.commit();
    return this.out;
  }

  run(ticks) {
    const rows = [];
    for (let i = 0; i < ticks; i++) rows.push({ t: i, ...this.tick() });
    return rows;
  }
}

export default AnimVM;
