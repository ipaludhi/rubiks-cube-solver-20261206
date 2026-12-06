// Rubik's Cube solver v2 — Kociemba two-phase, written fresh in this session.
//
// One program answers 10 scrambled cubes in a single run. Each cube is a
// 54-letter facelet string (Kociemba order U R F D L B). The solver returns
// a move string in the half-turn metric; shorter is better, scored against
// par (scramble length minus two).
//
// Method: cubie model + exact coordinate pruning tables. Phase 1 drives the
// cube into the G1 subgroup (corners/edges oriented, slice edges home),
// guided by max(twist x slice, flip x slice, (twist,flip)) distances.
// Phase 2 finishes inside G1 with an iterative-deepening search guided by
// max(corner x slice, edge x slice) distances. Phase-1 depth is enumerated
// ascending, and — unlike the usual immediate phase-2 call — all G1 states
// found at one phase-1 depth are collected first, deduplicated, sorted by
// their phase-2 lower bound, and only then completed, so the most promising
// states are tried first and the best length found so far prunes the rest.
// The search is repeated from three whole-cube rotations, each on the cube
// and on its inverse (six views), keeping the shortest replay-verified
// solution. Every cut-off is a node count, never the wall clock, so two runs
// write identical bytes. No network, no clock, no environment reads.

import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB and edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR — the numbering of the kit's cube.mjs.
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

// The six face turns as cubie permutations and orientation deltas
// (the kit's cube.mjs BASIC, faces U R F D L B).
const BASIC_CP = [
  [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB],
  [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR],
  [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB],
  [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR],
  [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB],
  [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR],
  [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR],
  [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR],
  [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR],
  [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR],
  [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// 18 moves: move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
// MV_* are the composed cubie maps for each move, built once at load.
const MV_CP: number[][] = [];
const MV_CO: number[][] = [];
const MV_EP: number[][] = [];
const MV_EO: number[][] = [];
{
  const idC = [0, 1, 2, 3, 4, 5, 6, 7];
  const idE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const zC = [0, 0, 0, 0, 0, 0, 0, 0];
  const zE = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const comp = (p: number[], o: number[], bp: number[], bo: number[], n: number, mod: number) => {
    const np = new Array(n);
    const no = new Array(n);
    for (let to = 0; to < n; to++) {
      const from = bp[to];
      np[to] = p[from];
      no[to] = (o[from] + bo[to]) % mod;
    }
    return [np, no];
  };
  for (let face = 0; face < 6; face++) {
    for (let power = 0; power < 3; power++) {
      let cp = idC.slice(), co = zC.slice(), ep = idE.slice(), eo = zE.slice();
      for (let k = 0; k <= power; k++) {
        [cp, co] = comp(cp, co, BASIC_CP[face], BASIC_CO[face], 8, 3);
        [ep, eo] = comp(ep, eo, BASIC_EP[face], BASIC_EO[face], 12, 2);
      }
      MV_CP.push(cp); MV_CO.push(co); MV_EP.push(ep); MV_EO.push(eo);
    }
  }
}

export const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

export function invertMoves(moves: number[]): number[] {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = ((m / 3) | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));
  }
  return out;
}

// ---- Facelet <-> cubie conversion (the kit's facelet layout) ----

const fl = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube as four plain arrays: cp/co (8 corners), ep/eo (12 edges).
type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

export function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Apply move m to cubie arrays in place, using caller-owned temp arrays.
function applyMoveInPlace(cp: number[], co: number[], ep: number[], eo: number[], m: number,
    tcp: number[], tco: number[], tep: number[], teo: number[]): void {
  const p = MV_CP[m], o = MV_CO[m], q = MV_EP[m], r = MV_EO[m];
  for (let i = 0; i < 8; i++) { tcp[i] = cp[i]; tco[i] = co[i]; }
  for (let i = 0; i < 12; i++) { tep[i] = ep[i]; teo[i] = eo[i]; }
  for (let to = 0; to < 8; to++) { const from = p[to]; cp[to] = tcp[from]; co[to] = (tco[from] + o[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = q[to]; ep[to] = tep[from]; eo[to] = (teo[from] + r[to]) % 2; }
}

export function applyMoves(c: Cubie, moves: number[]): Cubie {
  const tcp = new Array(8), tco = new Array(8), tep = new Array(12), teo = new Array(12);
  for (const m of moves) applyMoveInPlace(c.cp, c.co, c.ep, c.eo, m, tcp, tco, tep, teo);
  return c;
}

export function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

export function invertCubie(c: Cubie): Cubie {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

export function toFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

export function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---- Coordinates ----
//
// twist 0..2186: base-3 of the first seven corner twists (solved 0).
// flip 0..2047: base-2 of the first eleven edge flips (solved 0).
// slice 0..494: combinadic rank of the four middle-slice edges' positions,
//   flipped so the solved slice is 0 (slice pieces are 8..11).
// cp 0..40319: Lehmer code of the corner permutation.
// ep 0..40319: Lehmer code of the first eight edges (the UD edges).
// sp 0..23: Lehmer code of the slice-edge permutation (pieces 8..11, minus 8).
// The (cp, ep, sp) triple is only read inside G1, where the slice is solved
// and the split of the edge permutation into UD part + slice part is defined.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function Cnk(n: number, k: number): number {
  if (k < 0 || k > n || n < 0) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

export function permCode(perm: ArrayLike<number>, n: number): number {
  let code = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) c++;
    code += c * FACT[n - 1 - i];
  }
  return code;
}

// Decode a Lehmer code into perm (length n), writing into out (no allocation).
export function permDecodeInto(code: number, n: number, out: number[]): void {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let len = n;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (code / f) | 0;
    out[i] = avail[idx];
    for (let j = idx; j < len - 1; j++) avail[j] = avail[j + 1];
    len--;
    code %= f;
  }
}

export function twistCode(co: ArrayLike<number>): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

export function twistDecodeInto(t: number, co: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}

export function flipCode(eo: ArrayLike<number>): number {
  let t = 0;
  for (let i = 0; i < 11; i++) t = t * 2 + eo[i];
  return t;
}

export function flipDecodeInto(t: number, eo: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = t % 2; sum += eo[i]; t = (t / 2) | 0; }
  eo[11] = sum % 2;
}

export function sliceCode(ep: ArrayLike<number>): number {
  const pos = [-1, -1, -1, -1];
  let k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos[k++] = i;
  return 494 - (Cnk(pos[3], 4) + Cnk(pos[2], 3) + Cnk(pos[1], 2) + Cnk(pos[0], 1));
}

export function sliceDecodeInto(s: number, ep: number[]): void {
  let rank = 494 - s;
  const pos = [0, 0, 0, 0];
  for (let k = 4; k >= 2; k--) {
    let p = 11;
    while (Cnk(p, k) > rank) p--;
    pos[k - 1] = p;
    rank -= Cnk(p, k);
  }
  pos[0] = rank;
  let slicePiece = 8, udPiece = 0;
  for (let i = 0; i < 12; i++) {
    if (pos[0] === i || pos[1] === i || pos[2] === i || pos[3] === i) ep[i] = slicePiece++;
    else ep[i] = udPiece++;
  }
}

// Phase-2 moves (U/D any power, R/L/F/B half turns only), in move order.
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IDX2 = new Int8Array(18).fill(-1);
P2_MOVES.forEach((m, s) => { IDX2[m] = s; });

// ---- Move tables + pruning tables (built once, lazily) ----

type Tables = {
  TW: Int32Array; FL: Int32Array; SL: Int32Array;
  CP: Int32Array; EP: Int32Array; SP: Int32Array;
  P1T: Int8Array; P1F: Int8Array; TF: Int8Array; P2C: Int8Array; P2E: Int8Array;
};

let TB: Tables | null = null;

function buildPrune(moveA: Int32Array, moveB: Int32Array, nA: number, nB: number, nMoves: number): Int8Array {
  const dist = new Int8Array(nA * nB).fill(-1);
  dist[0] = 0;
  const queue = new Int32Array(nA * nB);
  let qh = 0, qt = 0;
  queue[qt++] = 0;
  while (qh < qt) {
    const cur = queue[qh++];
    const a = (cur / nB) | 0, b = cur % nB;
    const d = dist[cur] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[nxt] < 0) { dist[nxt] = d; queue[qt++] = nxt; }
    }
  }
  return dist;
}

export function buildTables(): Tables {
  if (TB) return TB;
  const TW = new Int32Array(2187 * 18);
  const FL = new Int32Array(2048 * 18);
  const SL = new Int32Array(495 * 18);
  const CP = new Int32Array(40320 * 10);
  const EP = new Int32Array(40320 * 10);
  const SP = new Int32Array(24 * 10);
  // Scratch arrays, reused so table building allocates (almost) nothing.
  const scp = new Array(8), sco = new Array(8), sep = new Array(12), seo = new Array(12);
  const tcp = new Array(8), tco = new Array(8), tep = new Array(12), teo = new Array(12);
  const idC = [0, 1, 2, 3, 4, 5, 6, 7];
  const idE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const zC = [0, 0, 0, 0, 0, 0, 0, 0];
  const zE = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const applyToScratch = (m: number) => {
    for (let i = 0; i < 8; i++) { tcp[i] = scp[i]; tco[i] = sco[i]; }
    for (let i = 0; i < 12; i++) { tep[i] = sep[i]; teo[i] = seo[i]; }
    const p = MV_CP[m], o = MV_CO[m], q = MV_EP[m], r = MV_EO[m];
    for (let to = 0; to < 8; to++) { const from = p[to]; scp[to] = tcp[from]; sco[to] = (tco[from] + o[to]) % 3; }
    for (let to = 0; to < 12; to++) { const from = q[to]; sep[to] = tep[from]; seo[to] = (teo[from] + r[to]) % 2; }
  };
  for (let t = 0; t < 2187; t++) {
    twistDecodeInto(t, sco);
    for (let i = 0; i < 8; i++) { scp[i] = idC[i]; sep[i] = idE[i]; seo[i] = zE[i]; }
    for (let i = 8; i < 12; i++) { sep[i] = idE[i]; seo[i] = zE[i]; }
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { scp[i] = idC[i]; }
      twistDecodeInto(t, sco);
      applyToScratch(m);
      TW[t * 18 + m] = twistCode(sco);
    }
  }
  for (let t = 0; t < 2048; t++) {
    flipDecodeInto(t, seo);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) { sep[i] = idE[i]; }
      for (let i = 0; i < 8; i++) { scp[i] = idC[i]; sco[i] = zC[i]; }
      flipDecodeInto(t, seo);
      applyToScratch(m);
      FL[t * 18 + m] = flipCode(seo);
    }
  }
  for (let s = 0; s < 495; s++) {
    sliceDecodeInto(s, sep);
    for (let m = 0; m < 18; m++) {
      sliceDecodeInto(s, sep);
      for (let i = 0; i < 8; i++) { scp[i] = idC[i]; sco[i] = zC[i]; seo[i] = zE[i]; }
      for (let i = 8; i < 12; i++) seo[i] = zE[i];
      applyToScratch(m);
      SL[s * 18 + m] = sliceCode(sep);
    }
  }
  for (let t = 0; t < 40320; t++) {
    permDecodeInto(t, 8, scp);
    for (let s = 0; s < 10; s++) {
      permDecodeInto(t, 8, scp);
      for (let i = 0; i < 8; i++) sco[i] = zC[i];
      for (let i = 0; i < 12; i++) { sep[i] = idE[i]; seo[i] = zE[i]; }
      applyToScratch(P2_MOVES[s]);
      CP[t * 10 + s] = permCode(scp, 8);
    }
  }
  for (let t = 0; t < 40320; t++) {
    permDecodeInto(t, 8, sep);
    sep[8] = 8; sep[9] = 9; sep[10] = 10; sep[11] = 11;
    for (let s = 0; s < 10; s++) {
      permDecodeInto(t, 8, sep);
      sep[8] = 8; sep[9] = 9; sep[10] = 10; sep[11] = 11;
      for (let i = 0; i < 8; i++) { scp[i] = idC[i]; sco[i] = zC[i]; seo[i] = zE[i]; }
      for (let i = 8; i < 12; i++) seo[i] = zE[i];
      applyToScratch(P2_MOVES[s]);
      EP[t * 10 + s] = permCode(sep, 8);
    }
  }
  for (let t = 0; t < 24; t++) {
    permDecodeInto(t, 4, sep);
    for (let i = 0; i < 4; i++) sep[i + 8] = sep[i] + 8;
    for (let i = 0; i < 8; i++) sep[i] = idE[i];
    for (let s = 0; s < 10; s++) {
      permDecodeInto(t, 4, sep);
      for (let i = 0; i < 4; i++) sep[i + 8] = sep[i] + 8;
      for (let i = 0; i < 8; i++) sep[i] = idE[i];
      for (let i = 0; i < 8; i++) { scp[i] = idC[i]; sco[i] = zC[i]; seo[i] = zE[i]; }
      for (let i = 8; i < 12; i++) seo[i] = zE[i];
      applyToScratch(P2_MOVES[s]);
      const sp = [sep[8] - 8, sep[9] - 8, sep[10] - 8, sep[11] - 8];
      SP[t * 10 + s] = permCode(sp, 4);
    }
  }
  const P1T = buildPrune(TW, SL, 2187, 495, 18);
  const P1F = buildPrune(FL, SL, 2048, 495, 18);
  // TF: exact distance in the (twist, flip) subspace (slice ignored).
  // BFS over 2187 x 2048 states; a third lower bound on the phase-1
  // distance, so dist1 = max(P1T, P1F, TF) prunes phase 1 harder.
  const NTW = 2187, NFL = 2048;
  const TF = new Int8Array(NTW * NFL).fill(-1);
  TF[0] = 0;
  {
    const q = new Int32Array(NTW * NFL);
    let qh = 0, qt = 0;
    q[qt++] = 0;
    while (qh < qt) {
      const cur = q[qh++];
      const tw = (cur / NFL) | 0, fl = cur % NFL;
      const d = TF[cur] + 1;
      const baseT = tw * 18, baseF = fl * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = TW[baseT + m] * NFL + FL[baseF + m];
        if (TF[nxt] < 0) { TF[nxt] = d; q[qt++] = nxt; }
      }
    }
  }
  const P2C = buildPrune(CP, SP, 40320, 24, 10);
  const P2E = buildPrune(EP, SP, 40320, 24, 10);
  TB = { TW, FL, SL, CP, EP, SP, P1T, P1F, TF, P2C, P2E };
  return TB;
}

// ---- Search ----
//
// Phase 1 enumerates its depth ascending. At one depth, every G1 state
// found is collected first (deduplicated), sorted by its phase-2 lower
// bound, and then completed in that order — the most promising states
// first, and the best length found so far prunes the rest. Phase 2 is an
// iterative deepening over its own depth from the lower bound upward.
// Move lists skip the previous face and keep opposite faces in canonical
// order, so no sequence is tried twice. Node counts (never the clock)
// bound the search, so the run is deterministic.

// Node budget per view. 3M keeps a full practice run near 18 s (the kit
// advises about a third of the 60 s wall): the previous run's entry timed
// out on the final set at 41 s practice, so wall margin beats the ~15k
// practice points a 6M budget would add (6M: 716,323 at 34.5 s).
const NODES_PER_VIEW = 3000000;
const MAX_LENGTH = 22;
const OPP = [3, 4, 5, 0, 1, 2];

function buildNext(moves: number[]): Int8Array[] {
  const out: Int8Array[] = [];
  for (let last = 0; last <= 6; last++) {
    const list: number[] = [];
    for (const m of moves) {
      const face = (m / 3) | 0;
      if (face === last) continue;
      if (last <= 5 && OPP[face] === last && face < last) continue;
      list.push(m);
    }
    out.push(Int8Array.from(list));
  }
  return out;
}

const NEXT1 = buildNext([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
const NEXT2 = buildNext(P2_MOVES);

type G1State = { cp: number; ep: number; sp: number; d2min: number; last: number; p1: number[] };

export function solveView(cube: Cubie, nodesCap: number, maxLength: number): { moves: number[] | null; nodes: number } {
  const T = buildTables();
  const { TW, FL, SL, CP, EP, SP, P1T, P1F, TF, P2C, P2E } = T;
  const c0tw = twistCode(cube.co), c0fl = flipCode(cube.eo), c0sl = sliceCode(cube.ep);
  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;
  const scp = new Array(8), sco = new Array(8), sep = new Array(12), seo = new Array(12);
  const tcp = new Array(8), tco = new Array(8), tep = new Array(12), teo = new Array(12);
  const g1list: G1State[] = [];
  const g1seen = new Set<number>();

  function phase2(depth: number, togo: number, cp: number, ep: number, sp: number, last: number): boolean {
    if (++spent > nodesCap) { stop = true; return false; }
    if (togo === 0) return cp === 0 && ep === 0 && sp === 0;
    const a = P2C[cp * 24 + sp];
    const b = P2E[ep * 24 + sp];
    if ((a > b ? a : b) > togo) return false;
    const list = NEXT2[last];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      path[depth] = m;
      const s = IDX2[m];
      if (phase2(depth + 1, togo - 1, CP[cp * 10 + s], EP[ep * 10 + s], SP[sp * 10 + s], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  const savePath = new Int8Array(64);
  function runPhase2(d1: number, g: G1State): void {
    // Restore this state's phase-1 path: the enumeration overwrote `path`
    // long after the state was collected, so the path travels with the state.
    // Save the live search prefix first and put it back afterwards, so a
    // mid-enumeration call cannot corrupt the path the search is walking.
    for (let k = 0; k < d1; k++) savePath[k] = path[k];
    for (let k = 0; k < d1; k++) path[k] = g.p1[k];
    for (let d2 = g.d2min; d1 + d2 < bestLen && !stop; d2++) {
      if (phase2(d1, d2, g.cp, g.ep, g.sp, g.last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        break;
      }
    }
    for (let k = 0; k < d1; k++) path[k] = savePath[k];
  }

  // Complete the collected G1 states of one batch, best lower bound first.
  // States whose lower bound cannot beat the best length are skipped (the
  // sort makes that a prefix break). Called mid-enumeration once a batch is
  // full — so the best length improves during the level and prunes the rest
  // of it — and once more at the end of the level for the remainder.
  const BATCH = 128;
  function flushBatch(d1: number): void {
    if (g1list.length === 0) return;
    g1list.sort((x, y) => x.d2min - y.d2min);
    for (let i = 0; i < g1list.length; i++) {
      const g = g1list[i];
      if (d1 + g.d2min >= bestLen) break;
      runPhase2(d1, g);
      if (stop) break;
    }
    g1list.length = 0;
  }

  function collectG1(depth: number): void {
    for (let i = 0; i < 8; i++) { scp[i] = cube.cp[i]; sco[i] = cube.co[i]; }
    for (let i = 0; i < 12; i++) { sep[i] = cube.ep[i]; seo[i] = cube.eo[i]; }
    for (let k = 0; k < depth; k++) applyMoveInPlace(scp, sco, sep, seo, path[k], tcp, tco, tep, teo);
    const cp = permCode(scp, 8);
    const ep = permCode(sep, 8);
    const sp = permCode([sep[8] - 8, sep[9] - 8, sep[10] - 8, sep[11] - 8], 4);
    const key = (cp * 40320 + ep) * 24 + sp;
    if (g1seen.has(key)) return;
    g1seen.add(key);
    const a = P2C[cp * 24 + sp];
    const b = P2E[ep * 24 + sp];
    g1list.push({ cp, ep, sp, d2min: a > b ? a : b, last: depth === 0 ? 6 : (path[depth - 1] / 3) | 0, p1: Array.from(path.subarray(0, depth)) });
    if (g1list.length >= BATCH) flushBatch(depth);
  }

  function phase1(depth: number, togo: number, tw: number, fl: number, sl: number, last: number): void {
    if (++spent > nodesCap) { stop = true; return; }
    if (togo === 0) {
      if (tw === 0 && fl === 0 && sl === 0) collectG1(depth);
      return;
    }
    const a = P1T[tw * 495 + sl];
    const b = P1F[fl * 495 + sl];
    const c = TF[tw * 2048 + fl];
    let d1 = a; if (b > d1) d1 = b; if (c > d1) d1 = c;
    if (d1 > togo) return;
    if (depth + d1 >= bestLen) return;
    const list = NEXT1[last];
    const baseT = tw * 18, baseF = fl * 18, baseS = sl * 18;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      path[depth] = m;
      phase1(depth + 1, togo - 1, TW[baseT + m], FL[baseF + m], SL[baseS + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    g1list.length = 0;
    g1seen.clear();
    phase1(0, d1, c0tw, c0fl, c0sl, 6);
    if (stop) break;
    flushBatch(d1);
  }
  return { moves: best, nodes: spent };
}

// ---- Whole-cube rotations (views) ----
//
// A rotation is found by rotating the 3D points of the 54 facelets about
// the x and y axes and reading off where each facelet lands. A facelet is
// identified by its cubie centre p plus its face normal n: two stickers of
// one cubie share p but have different n, so the pair (p, n) is unique.
// Three views are used: the identity, the rotation that puts R on top (R
// becomes the UD axis), and the rotation that puts F on top — each tried on
// the cube and on its inverse, so six G1 subgroups are searched in total.

function faceletXYZ(face: number, r: number, c: number): number[] {
  switch (face) {
    case 0: return [c - 1, 1, r - 1]; // U: top row is B, left column is L
    case 1: return [1, 1 - r, 1 - c]; // R: left column is F
    case 2: return [c - 1, 1 - r, 1]; // F: left column is L
    case 3: return [c - 1, -1, 1 - r]; // D: top row is F
    case 4: return [-1, 1 - r, c - 1]; // L: left column is B
    default: return [1 - c, 1 - r, -1]; // B: left column is R
  }
}

const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

const PN_TO_INDEX = new Map<string, number>();
const NORMAL_TO_FACE = new Map<string, number>();
for (let face = 0; face < 6; face++) {
  NORMAL_TO_FACE.set(FACE_NORMAL[face].join(','), face);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const p = faceletXYZ(face, r, c);
      PN_TO_INDEX.set(p.join(',') + '|' + FACE_NORMAL[face].join(','), face * 9 + r * 3 + c);
    }
  }
}

type Rot = { perm: number[]; rho: number[]; invRho: number[] };

function makeRotation(rotXYZ: (p: number[]) => number[]): { perm: number[]; rho: number[] } {
  const perm = new Array(54);
  const rho = new Array(6);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0, local = i % 9;
    const p = faceletXYZ(face, (local / 3) | 0, local % 3);
    const n = FACE_NORMAL[face];
    perm[i] = PN_TO_INDEX.get(rotXYZ(p).join(',') + '|' + rotXYZ(n).join(','))!;
  }
  for (let face = 0; face < 6; face++) {
    rho[face] = NORMAL_TO_FACE.get(rotXYZ(FACE_NORMAL[face]).join(','))!;
  }
  return { perm, rho };
}

function composeRotation(a: { perm: number[]; rho: number[] }, b: { perm: number[]; rho: number[] }): { perm: number[]; rho: number[] } {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) perm[i] = b.perm[a.perm[i]];
  const rho = new Array(6);
  for (let f = 0; f < 6; f++) rho[f] = b.rho[a.rho[f]];
  return { perm, rho };
}

function allRotations(): { perm: number[]; rho: number[] }[] {
  const identity = makeRotation((p) => p);
  const RX = makeRotation((p) => [p[0], -p[2], p[1]]);
  const RY = makeRotation((p) => [p[2], p[1], -p[0]]);
  const seen = new Map<string, { perm: number[]; rho: number[] }>();
  const queue = [identity];
  seen.set(identity.perm.join(','), identity);
  for (let head = 0; head < queue.length; head++) {
    for (const gen of [RX, RY]) {
      const next = composeRotation(queue[head], gen);
      const key = next.perm.join(',');
      if (!seen.has(key)) { seen.set(key, next); queue.push(next); }
    }
  }
  return [...seen.values()];
}

export function pickRotations(): Rot[] {
  const rots = allRotations();
  const want = [
    [0, 1, 2, 3, 4, 5], // identity — U stays the UD axis
    [4, 0, 2, 1, 3, 5], // R on top — R becomes the UD axis
    [5, 1, 0, 2, 4, 3], // F on top — F becomes the UD axis
  ];
  return want.map((rho) => {
    const rot = rots.find((r) => r.rho.join(',') === rho.join(','));
    if (!rot) throw new Error('rotation not found: ' + rho.join(','));
    const invRho = new Array(6);
    for (let f = 0; f < 6; f++) invRho[rot.rho[f]] = f;
    return { ...rot, invRho };
  });
}

export function rotateFacelets(s: string, rot: Rot): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = FACES[rot.rho[FACES.indexOf(s[i])]];
  return out.join('');
}

// Solves one cube from six views, keeping the shortest replay-verified
// solution. Later views only need to beat the best length found so far.
export function solveMultiView(cube: Cubie, nodesPerView = NODES_PER_VIEW, maxLength = MAX_LENGTH): number[] | null {
  buildTables();
  const rots = pickRotations();
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  for (const rot of rots) {
    for (const inv of [false, true]) {
      const cap = bestLen - 1;
      if (cap < 0) break;
      const rotated = fromFacelets(rotateFacelets(toFacelets(cube), rot));
      if (!rotated) continue;
      const viewCube = inv ? invertCubie(rotated) : rotated;
      const r = solveView(viewCube, nodesPerView, cap);
      if (r.moves) {
        let moves = r.moves;
        if (inv) moves = invertMoves(moves);
        moves = moves.map((m) => rot.invRho[(m / 3) | 0] * 3 + (m % 3));
        const check = cloneCubie(cube);
        applyMoves(check, moves);
        if (isSolved(check) && moves.length < bestLen) {
          best = moves;
          bestLen = moves.length;
        }
      }
    }
  }
  return best;
}

// ---- Entry point ----

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const ids = readdirSync(inputDir).filter((id) => {
    try { return readdirSync(join(inputDir, id)).includes('cube.txt'); } catch { return false; }
  }).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(facelets);
    let moves: number[] = [];
    if (cube) {
      const solved = solveMultiView(cube);
      if (solved) {
        const check = cloneCubie(cube);
        applyMoves(check, solved);
        if (isSolved(check)) moves = solved;
      }
    }
    const outDir = join(outputDir, id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'solution.txt'), moves.length ? moves.map(moveName).join(' ') + '\n' : '', 'utf8');
  }
}

if (process.argv[1] && process.argv[1].endsWith('main.ts')) main();
