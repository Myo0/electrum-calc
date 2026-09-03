// Opcode table for the a/0/9/0 sprite-transform VM.
// Order matches _020F61F8 in pret/pokeheartgold asm/unk_02016EDC.s (34 entries).
// Args advance the PC one 32-bit word at a time; the low byte carries reg index /
// mode tag / attr id. `todo` = exact operand shape still unconfirmed.
//
// Model recovered from the asm:
//   reg[0..7]        general regs           pic + 0x24 + i*4
//   acc x1 y1        offset accumulator #1  pic + 0x60 / 0x64
//   acc x2 y2        offset accumulator #2  pic + 0x68 / 0x6c   (tween targets 0x23/0x24)
//   acc sw sh rot    scale/rot accumulator  pic + 0x70 / 0x74 / 0x78 (tween targets 0x25/0x26/0x27)
//   commit_pos   -> Pokepic X = homeX +/- (x1+x2),  Y = homeY + (y1+y2)
//   commit_scale -> AFFINEW = 0x100+sw, AFFINEH = 0x100+sh, ZROT = rot   (0x100 = 1.0, 8.8 fixed)
//   yield(n)     -> wait n ticks; PC persists across ticks; loop_begin/end give a back-edge

export const OPS = [
  /* 0*/ { name: 'end_reset',    args: [] },                 // sub_020174A4: reset xform, done, finish
  /* 1*/ { name: 'end',          args: [] },                 // sub_020174B4: done=1
  /* 2*/ { name: 'reset_xform',  args: [] },                 // sub_020174BC: pos=home, rot=0, scale=1.0
  /* 3*/ { name: 'if_write',     args: ['opnd3', 'cmpb', 'opnd3'] }, // sub_020175EC: if (A cmp B) reg[dst]=val
  /* 4*/ { name: 'set_reg',      args: ['reg', 'imm'] },      // sub_020176CC: reg[a] = imm
  /* 5*/ { name: 'mov',          args: ['reg', 'reg'] },      // sub_02017504: reg[b] = reg[a]
  /* 6*/ { name: 'add',          args: ['reg', 'src2'] },     // sub_0201752C: reg[a] = x + y   (sub_020172C8)
  /* 7*/ { name: 'mul',          args: ['reg', 'src2'] },     // sub_02017550: reg[a] = x * y   (sub_020172C8)
  /* 8*/ { name: 'sub',          args: ['reg', 'src3'] },     // sub_02017578: reg[a] = x - y   (sub_0201733C)
  /* 9*/ { name: 'div',          args: ['reg', 'src3'] },     // sub_0201759C: reg[a] = x / y   (sub_0201733C)
  /*10*/ { name: 'mod',          args: ['reg', 'src3'] },     // sub_020175C4: reg[a] = x % y   (sub_0201733C)
  /*11*/ { name: 'loop_begin',   args: ['imm'] },             // sub_020176F0: loopStart=PC, count=imm
  /*12*/ { name: 'loop_end',     args: [] },                  // sub_02017714
  /*13*/ { name: 'setattr_r',    args: ['attr', 'reg'] },     // sub_02017730: SetAttr(attr, reg[ch])
  /*14*/ { name: 'addattr_r',    args: ['attr', 'reg'] },     // sub_0201775C: AddAttr(attr, reg[ch])
  /*15*/ { name: 'setattr_v',    args: ['attr', 'src', 'opmode'] }, // sub_02017788: SetAttr/AddAttr(attr, imm|reg)
  /*16*/ { name: 'reg_sin',      args: ['sincos'] },          // sub_02017808: reg[d] = sin(k+off)*amp >> 12
  /*17*/ { name: 'reg_cos',      args: ['sincos'] },          // sub_0201783C: reg[d] = cos(k+off)*amp >> 12
  /*18*/ { name: 'acc1_set',     args: ['reg', 'mode'] },     // sub_02017874: 8->x1=reg 9->y1=reg
  /*19*/ { name: 'acc1_add',     args: ['reg', 'mode'] },     // sub_020178BC: 8->x1+=reg 9->y1+=reg
  /*20*/ { name: 'acc_write',    args: ['accsel', 'src', 'opmode'] }, // sub_0201790C: acc[sel] = / += (imm|reg)
  /*21*/ { name: 'commit_pos',   args: [] },                  // sub_020179D4
  /*22*/ { name: 'commit_scale', args: [] },                  // sub_02017A1C
  /*23*/ { name: 'acc2_set',     args: ['reg', 'mode'] },     // sub_02017A84: 8/a->x2=reg 9/b->y2=reg
  /*24*/ { name: 'flag_1cd',     args: [] },                  // sub_02017B48: pic[0x1CD]=1
  /*25*/ { name: 'set_dir',      args: ['modeb'] },           // sub_02017B54: pic[0x1CE]=byte (0x1b/1c/1d)
  /*26*/ { name: 'tween_sin',    args: ['tw6'] },             // sub_02017B8C -> sub_02017C78(,0) easing type 0
  /*27*/ { name: 'tween_1',      args: ['tw6'] },             // sub_02017B98 -> (,1) easing type 1
  /*28*/ { name: 'tween_2',      args: ['tw4'] },             // sub_02017BA4 -> (,2) easing type 2
  /*29*/ { name: 'tween_3',      args: ['tw3'] },             // sub_02017BB0 -> (,3) easing type 3
  /*30*/ { name: 'tween_4',      args: ['tw4'] },             // sub_02017BBC -> (,4) easing type 4
  /*31*/ { name: 'yield',        args: ['imm'] },             // sub_02017AD8: delay = imm; done = 1
  /*32*/ { name: 'pal_fade',     args: ['modeb', 'modeb', 'modeb', 'imm'] }, // sub_02017AEC: StartPaletteFade (visual only, not modelled)
  /*33*/ { name: 'pal_resume',   args: [] },                  // sub_02017B2C
];

// tween param counts per easing type (from _020F61C0 in the asm rodata)
export const TWEEN_PARAMS = [6, 6, 4, 3, 4];
// which tween param index holds the 0x23..0x27 target selector (from _020F61C4)
export const TWEEN_TARGET_SEL = [1, 1, 0, 0, 0];

export const ATTR = {
  0: 'X', 1: 'Y', 2: 'Z', 3: 'XOFF', 4: 'YOFF',
  9: 'ZROT', 10: 'XPIVOT', 11: 'YPIVOT', 12: 'AFFINEW', 13: 'AFFINEH', 23: 'ALPHA', 37: 'ANIMSTEP',
};

// tween target selectors -> which accumulator the tween drives (sub_02017BF8)
export const TWEEN_DEST = { 0x23: 'x2', 0x24: 'y2', 0x25: 'sw', 0x26: 'sh', 0x27: 'rot' };
// tween waveform selectors (sub_02017D20 switch on param[0]-0x1e)
export const WAVE = { 0x1e: 'sin', 0x1f: 'cos', 0x20: '-sin', 0x21: '-cos' };
// tween combine mode (slot[0x2c], used by sub_02017BC8)
export const COMBINE = { 0x18: 'set', 0x19: 'add' };
