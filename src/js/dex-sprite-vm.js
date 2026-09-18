/* HeartGold per-species front-sprite transform VM.
 * Runs SPRITE_ANIM_PROGRAMS[species.animId] (NARC a/0/9/0) and applies the resulting
 * position / affine-scale / rotation to a sprite <img> as a CSS transform, on top of
 * whatever the image itself plays (static frame, HGSS 2-frame sheet, or APNG).
 * Ported 1:1 from pret/pokeheartgold asm/unk_02016EDC.s (dispatch sub_020170FC,
 * opcode table _020F61F8, tweens sub_02017C78). See import/electrum/anim/ for the
 * reference toolchain + disassembler. Opcode 3 (conditional) + palette fades are not
 * modelled; the FX sine table is approximated with Math.sin.
 */
window.DexSpriteVM = (function () {
  "use strict";

  var TW_PARAMS = [6, 6, 4, 3, 4], TW_SEL = [1, 1, 0, 0, 0];
  var ACC_SEL = { 8: "x1", 9: "y1", 10: "x2", 11: "y2", 12: "sw", 13: "sh", 14: "rot" };
  var TW_DEST = { 35: "x2", 36: "y2", 37: "sw", 38: "sh", 39: "rot" };

  function fxSin(i) { return Math.round(Math.sin((i & 0xfff) / 0x1000 * 2 * Math.PI) * 0x1000); }
  function fxCos(i) { return Math.round(Math.cos((i & 0xfff) / 0x1000 * 2 * Math.PI) * 0x1000); }
  function wave(sel, ph) {
    var i = (ph >> 4) & 0xfff;
    return sel === 30 ? fxSin(i) : sel === 31 ? fxCos(i) : sel === 32 ? -fxSin(i) : sel === 33 ? -fxCos(i) : 0;
  }
  var idiv = function (a, b) { return b === 0 ? 0 : Math.trunc(a / b); };
  var S32 = function (n) { return n | 0; }, U16 = function (n) { return n & 0xffff; };

  function VM(words, flip) { this.w = words || [0]; this.flip = !!flip; this.reset(); }
  VM.prototype.reset = function () {
    this.pc = 0; this.reg = [0, 0, 0, 0, 0, 0, 0, 0];
    this.acc = { x1: 0, y1: 0, x2: 0, y2: 0, sw: 0, sh: 0, rot: 0 };
    this.tweens = []; this.loop = null; this.delay = 0;
    this.flag = false; this.fin = false; this.tn = 0;
    this.out = { dx: 0, dy: 0, rot: 0, sx: 1, sy: 1 };
  };
  VM.prototype.next = function () { this.pc++; return this.w[this.pc] || 0; };
  VM.prototype.nb = function () { return this.next() & 0xff; };
  VM.prototype.rdSrc = function () {
    var m = this.nb();
    if (m === 0x14) return S32(this.next());
    if (m === 0x15) return this.reg[this.nb() & 7];
    return 0;
  };
  // add/mul: sub_020172C8  -> submode, then (0x12: reg + trailing imm) | (0x13: reg, reg)
  VM.prototype.rdSrc2 = function () {
    var m = this.nb();
    if (m === 0x12) { var r = this.reg[this.nb() & 7]; return [r, S32(this.next())]; }
    if (m === 0x13) return [this.reg[this.nb() & 7], this.reg[this.nb() & 7]];
    return [0, 0];
  };
  // sub/div/mod: sub_0201733C -> modeA, modeB, then valA, valB  (0x12 = imm, 0x13 = reg)
  VM.prototype.rdSrc3 = function () {
    var mA = this.nb(), mB = this.nb();
    var a = mA === 0x12 ? S32(this.next()) : this.reg[this.nb() & 7];
    var b = mB === 0x12 ? S32(this.next()) : this.reg[this.nb() & 7];
    return [a, b];
  };
  VM.prototype.startTween = function (type) {
    var combine = this.nb(), sd = this.nb(), np = TW_PARAMS[type], p = [];
    for (var i = 0; i < np; i++) p.push(S32(this.next()));
    var dest = TW_DEST[p[TW_SEL[type]] & 0xff] || "sh";
    var tw = { type: type, combine: combine, sd: sd, p: p, dest: dest, t: 0, work: 0, active: true, base: this.acc[dest] };
    // engine reuses one of 4 slots whose animation has finished (sub_02017220)
    for (var j = 0; j < this.tweens.length; j++) if (!this.tweens[j].active) { this.tweens[j] = tw; return; }
    if (this.tweens.length < 4) this.tweens.push(tw);
  };
  // sub_02017BC8 combine: 0x18 dest=val, 0x19 dest=base+val, 0x1a dest+=val
  VM.prototype.putTween = function (tw, val) {
    if (tw.combine === 0x19) this.acc[tw.dest] = tw.base + val;
    else if (tw.combine === 0x1a) this.acc[tw.dest] += val;
    else this.acc[tw.dest] = val;
  };
  VM.prototype.stepTween = function (tw) {
    if (!tw.active) return;
    if (tw.sd > 0) { tw.sd--; return; }
    var p = tw.p;
    if (tw.type === 0) {                                        // sine, linear phase
      var ph = U16(p[4] + p[3] * (tw.t + 1));
      this.putTween(tw, (wave(p[0] & 0xff, ph) * p[2]) >> 12);
      tw.t++; if (tw.t >= p[5]) tw.active = false;
    } else if (tw.type === 1) {                                 // sine, phase normalised over duration
      var ph2 = U16(p[4] + idiv(p[3] * (tw.t + 1), p[5]));
      this.putTween(tw, (wave(p[0] & 0xff, ph2) * p[2]) >> 12);
      tw.t++; if (tw.t >= p[5]) tw.active = false;
    } else if (tw.type === 2) {                                 // linear accumulate (sub_02017E98)
      this.acc[tw.dest] += p[1] + p[2] * tw.t;
      tw.t++; if (tw.t >= p[3]) tw.active = false;
    } else if (tw.type === 3) {                                 // linear interp to target (sub_02017ED4)
      this.acc[tw.dest] = idiv(p[1] * (tw.t + 1), p[2]);
      tw.t++; if (tw.t >= p[2]) tw.active = false;
    } else {                                                    // type 4: accelerating ramp to target p[3] (sub_02017F10)
      var delta = p[1] + p[2] * tw.t;
      tw.work += delta;
      if (delta < 0 ? tw.work <= p[3] : tw.work >= p[3]) { tw.work = p[3]; tw.active = false; }
      this.putTween(tw, tw.work);
      tw.t++;
    }
  };
  VM.prototype.anyTween = function () {
    for (var i = 0; i < this.tweens.length; i++) if (this.tweens[i].active) return true;
    return false;
  };
  VM.prototype.commit = function () {
    var a = this.acc;
    this.out.dx = (this.flip ? -1 : 1) * (a.x1 + a.x2); this.out.dy = a.y1 + a.y2;
    this.out.sx = (0x100 + a.sw) / 256; this.out.sy = (0x100 + a.sh) / 256;
    this.out.rot = U16(a.rot) / 0x10000 * 2 * Math.PI;
  };
  VM.prototype.resetX = function () { this.acc = { x1: 0, y1: 0, x2: 0, y2: 0, sw: 0, sh: 0, rot: 0 }; this.commit(); };
  VM.prototype.setAttr = function (at, v, add) {
    var o = this.out;
    if (at === 0) o.dx = add ? o.dx + v : v;
    else if (at === 1) o.dy = add ? o.dy + v : v;
    else if (at === 9) { var r = U16(v) / 0x10000 * 2 * Math.PI; o.rot = add ? o.rot + r : r; }
    else if (at === 12) o.sx = add ? o.sx + v / 256 : v / 256;
    else if (at === 13) o.sy = add ? o.sy + v / 256 : v / 256;
  };
  VM.prototype.step = function () {
    var op = this.w[this.pc] || 0, stop = false;
    switch (op) {
      case 0: this.resetX(); this.fin = true; stop = true; break;   // reset + terminate (pic[0x1c])
      case 1: stop = true; break;                                   // yield 1 tick, PC continues (pic[0x18])
      case 2: this.resetX(); break;
      case 3: {                                  // conditional write (sub_020175EC)
        var ma = this.nb(), a, b;
        if (ma === 0x14) { a = this.reg[this.nb() & 7]; b = S32(this.next()); }
        else { a = this.reg[this.nb() & 7]; b = this.reg[this.nb() & 7]; }
        var oper = this.nb();                     // 0x0f A<B, 0x10 A>B, 0x11 A==B
        var got = a < b ? 0x0f : a > b ? 0x10 : 0x11;
        var md = this.nb(), dst, val;
        if (md === 0x14) { dst = this.nb() & 7; val = S32(this.next()); }
        else { dst = this.nb() & 7; val = this.reg[this.nb() & 7]; }
        if (oper === got) this.reg[dst] = val;
        break;
      }
      case 4: { var r = this.nb() & 7; this.reg[r] = S32(this.next()); break; }
      case 5: { var s = this.nb() & 7, d = this.nb() & 7; this.reg[d] = this.reg[s]; break; }
      case 6: case 7: {                        // add / mul  (sub_020172C8)
        var r6 = this.nb() & 7, p6 = this.rdSrc2();
        this.reg[r6] = op === 6 ? S32(p6[0] + p6[1]) : S32(p6[0] * p6[1]);
        break;
      }
      case 8: case 9: case 10: {                // sub / div / mod  (sub_0201733C)
        var r8 = this.nb() & 7, p8 = this.rdSrc3();
        this.reg[r8] = op === 8 ? S32(p8[0] - p8[1]) : op === 9 ? idiv(p8[0], p8[1])
          : (p8[1] ? S32(p8[0] % p8[1]) : 0);
        break;
      }
      case 11: { var cnt = S32(this.next()); this.loop = { start: this.pc + 1, count: cnt, idx: 0 }; break; }
      case 12: {
        if (this.loop) { this.loop.idx++; if (this.loop.idx < this.loop.count) this.pc = this.loop.start - 1; else this.loop = null; }
        break;
      }
      case 13: { var a1 = this.nb(), c1 = this.nb() & 7; this.setAttr(a1, this.reg[c1], false); break; }
      case 14: { var a2 = this.nb(), c2 = this.nb() & 7; this.setAttr(a2, this.reg[c2], true); break; }
      case 15: { var a3 = this.nb(), v3 = this.rdSrc(), m3 = this.nb(); this.setAttr(a3, v3, m3 === 0x17); break; }
      case 16: case 17: {                      // reg[d] = sin/cos((reg[k]+off)>>4) * amp >> 12
        var dd = this.nb() & 7, kk = this.nb() & 7;
        var amp = this.rdSrc(), off = this.rdSrc();   // engine order: amplitude then angle offset
        var ang = (U16(this.reg[kk] + off) >> 4) & 0xfff;
        this.reg[dd] = ((op === 16 ? fxSin(ang) : fxCos(ang)) * amp) >> 12;
        break;
      }
      case 18: case 19: {
        var ch = this.nb() & 7, se = this.nb(), k = (se === 9 ? "y1" : "x1");
        if (op === 18) this.acc[k] = this.reg[ch]; else this.acc[k] += this.reg[ch];
        break;
      }
      case 20: {
        var sel = this.nb(), key = ACC_SEL[sel] || "sh", v = this.rdSrc(), mm = this.nb();
        if (mm === 0x17) this.acc[key] += v; else this.acc[key] = v;
        break;
      }
      case 21: case 22: this.commit(); break;
      case 23: { var ch2 = this.nb() & 7, s2 = this.nb(); this.acc[(s2 === 9 || s2 === 11) ? "y2" : "x2"] = this.reg[ch2]; break; }
      case 24: this.flag = true; stop = true; break;
      case 25: this.nb(); break;
      case 26: case 27: case 28: case 29: case 30: this.startTween(op - 26); break;
      case 31: this.delay = S32(this.next()); stop = true; break;
      case 32: this.nb(); this.nb(); this.nb(); this.next(); break;
      case 33: break;
      default: this.fin = true; stop = true;
    }
    this.pc++;
    return stop;
  };
  VM.prototype.tick = function () {
    this.tn++;
    var i;
    if (this.delay > 0) { this.delay--; for (i = 0; i < this.tweens.length; i++) this.stepTween(this.tweens[i]); this.commit(); return; }
    for (i = 0; i < this.tweens.length; i++) this.stepTween(this.tweens[i]);
    if (this.flag && this.anyTween()) { this.commit(); return; }
    if (this.flag) this.flag = false;
    if (this.fin) { this.commit(); return; }
    var g = 0;
    while (g++ < 1000) {
      var stop = this.step();
      if (stop || this.fin) break;
      if (this.flag && this.anyTween()) break;
    }
    this.commit();
  };
  VM.prototype.settled = function () { return this.fin && !this.anyTween() && this.delay === 0; };

  // ---- HGSS 2-frame swap (port of Pokepic_RunAnimInternal, pokeheartgold src/pokepic.c) ---
  // frames: [[frameNo, duration, hShift, vShift], ...] with the -1 terminator stripped.
  //   frameNo >= 0  show that frame for `duration` ticks
  //   frameNo < -1  loop marker: jump back to entry (-2 - frameNo), up to `duration` times
  //                 (duration 0 = fall straight through), then continue
  function FrameAnim(frames, animDelay) {
    this.frames = frames || [];
    this.delay = animDelay | 0;
    this.i = 0; this.stepDelay = 0; this.loops = [];
    this.frame = 0; this.dx = 0; this.dy = 0;
    this.done = this.frames.length < 1 || this.frames[0][0] === -1;
    if (!this.done) {
      var f = this.frames[0];
      this.frame = f[0]; this.stepDelay = f[1]; this.dx = f[2]; this.dy = f[3];
    }
  }
  FrameAnim.prototype.tick = function () {
    if (this.done) return;
    if (this.delay > 0) { this.delay--; return; }
    if (this.stepDelay > 0) { this.stepDelay--; return; }
    this.i++;
    var g = 0;
    while (g++ < 64 && this.i < this.frames.length && this.frames[this.i] && this.frames[this.i][0] < -1) {
      var e = this.frames[this.i];
      this.loops[this.i] = (this.loops[this.i] || 0) + 1;
      if (e[1] === 0 || this.loops[this.i] === e[1]) { this.loops[this.i] = 0; this.i++; }
      else this.i = -2 - e[0];
    }
    if (this.i >= this.frames.length || !this.frames[this.i] || this.frames[this.i][0] === -1) {
      this.frame = 0; this.dx = 0; this.dy = 0; this.done = true; return;
    }
    var nf = this.frames[this.i];
    this.frame = nf[0]; this.stepDelay = nf[1]; this.dx = nf[2]; this.dy = nf[3];
  };

  // ---- single-loop driver -------------------------------------------------
  var raf = 0, cur = null;
  // Returning to a hidden tab: drop the stale timestamp so the first frame back starts clean.
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && cur) cur.last = null;
  });
  // The VM is a 60Hz-per-tick port, but the transform programs read a lot faster on a
  // small static panel sprite than they do in a battle scene. SLOWDOWN stretches each VM
  // tick over N real frames (2 = half speed). The 3s post-settle hold stays real-time.
  var SLOWDOWN = 2.0;
  var TICK = 1000 / 60 * SLOWDOWN;

  function stop() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (cur && cur.el) { cur.el.style.transform = ""; cur.el.style.backgroundPosition = ""; }
    cur = null;
  }

  var HOLD_TICKS = Math.round(3000 / TICK);   // replay the whole animation ~3s (real time) after it settles

  // el = the .sprite <div> (background-image already set). opts = {animId, frames, animDelay}
  function start(el, opts) {
    stop();
    if (!el || typeof SPRITE_ANIM_PROGRAMS === "undefined") return;
    opts = opts || {};
    var words = SPRITE_ANIM_PROGRAMS[(opts.animId | 0)] || [0];
    cur = {
      el: el, opts: opts, words: words, vm: new VM(words, false),
      fa: new FrameAnim(opts.frames || [], opts.animDelay || 0),
      last: null, acc: 0, twoFrame: false, ready: false, settled: false, hold: 0
    };
    el.style.transformOrigin = "50% 100%";
    el.style.willChange = "transform";
    // detect a 2-frame sheet (natural 160x80) vs a single frame / APNG (80x80)
    var probe = new Image();
    probe.onload = function () {
      if (!cur || cur.el !== el) return;
      cur.twoFrame = probe.naturalWidth === probe.naturalHeight * 2;
      el.style.backgroundSize = cur.twoFrame ? "200% 100%" : "100% 100%";
      el.style.backgroundPosition = "0% 0%";
      cur.ready = true;
    };
    probe.onerror = function () { if (cur && cur.el === el) cur.ready = true; };
    var bg = (el.style.backgroundImage || "").replace(/^url\(["']?|["']?\)$/g, "");
    probe.src = bg;
    raf = requestAnimationFrame(loop);
  }

  function loop(t) {
    if (!cur) return;
    var c = cur;
    if (!c.el.isConnected) { stop(); return; }
    if (c.last === null) c.last = t;
    // A backgrounded tab (or a laptop sleeping, a long GC pause, devtools opening) pauses
    // requestAnimationFrame; on return `t - c.last` can be many seconds. Cap the per-frame
    // delta so the animation resumes smoothly instead of fast-replaying the whole backlog.
    var frameDelta = t - c.last;
    c.last = t;
    if (frameDelta > TICK * 4) frameDelta = TICK * 4;
    c.acc += frameDelta;

    var g = 0;
    while (c.acc >= TICK && g++ < 12) {
      c.acc -= TICK;
      if (c.settled) {
        if (++c.hold >= HOLD_TICKS) {                 // 3s elapsed -> replay from the top
          c.vm.reset();
          c.fa = new FrameAnim(c.opts.frames || [], c.opts.animDelay || 0);
          c.settled = false; c.hold = 0;
        }
        continue;
      }
      c.vm.tick();
      if (c.twoFrame) c.fa.tick();
      var q = c.vm.out;
      if (c.vm.settled() && c.vm.tn > 3 && (!c.twoFrame || c.fa.done) &&
          Math.abs(q.dx) < 0.5 && Math.abs(q.dy) < 0.5 && Math.abs(q.rot) < 0.001 &&
          Math.abs(q.sx - 1) < 0.002 && Math.abs(q.sy - 1) < 0.002) {
        c.settled = true; c.hold = 0;
      }
    }

    var o = c.vm.out;
    var dx = o.dx + (c.twoFrame ? c.fa.dx : 0);
    var dy = o.dy + (c.twoFrame ? c.fa.dy : 0);
    c.el.style.transform =
      "translate(" + dx.toFixed(2) + "px," + dy.toFixed(2) + "px) " +
      "rotate(" + o.rot.toFixed(4) + "rad) scale(" + o.sx.toFixed(4) + "," + o.sy.toFixed(4) + ")";
    if (c.twoFrame) c.el.style.backgroundPosition = (c.fa.frame === 1 ? "100%" : "0%") + " 0%";

    raf = requestAnimationFrame(loop);
  }

  return { start: start, stop: stop };
})();
