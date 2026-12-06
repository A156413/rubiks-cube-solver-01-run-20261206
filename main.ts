// Rubik's Cube solver — a from-scratch two-phase solver (Kociemba's idea, my own code).
//
// Input:  /input/i001..i010/cube.txt — a 54-letter facelet string each (Kociemba
// order, faces U, R, F, D, L, B). Output: /output/<id>/solution.txt — a move
// string that solves the cube, as short as I can find in the half-turn metric.
//
// Method: phase 1 drives the cube into the subgroup G1 (all edges and corners
// oriented, middle-slice edges in the middle slice) with an IDA* search guided by
// pruning tables; phase 2 finishes inside G1 with a second IDA* search. All
// tables are computed at run time from the move definitions — nothing is read
// from disk except the ten cube.txt files, and no wall clock is ever consulted,
// so two runs write identical bytes. Work is bounded by fixed node budgets.
//
// Usage: node main.ts   (reads MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR, else
// /input and /output). Node 22 type-stripping: erasable syntax only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces, corners and edges in the kit's numbering. The six quarter turns and
// the facelet layout are the competition's published interface (the facelet
// string and the 18 moves), used here exactly as specified so the checker and
// this solver agree on what a move does.
const FACES = 'URFDLB';
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

const fl = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face quarter-turns as cubie permutations and orientation deltas.
// cp[to]/ep[to] says which piece moves into position `to`; co/eo the twist it gains.
interface Turn { cp: number[]; co: number[]; ep: number[]; eo: number[] }
const BASIC: Turn[] = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// A cube in cubie form: cp/co (8 corners), ep/eo (12 edges).
interface Cube { cp: number[]; co: number[]; ep: number[]; eo: number[] }
function solvedCube(): Cube {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// Scratch space so applying a move allocates nothing.
const sCp = new Array<number>(8); const sCo = new Array<number>(8);
const sEp = new Array<number>(12); const sEo = new Array<number>(12);

// Multiply the cube by one quarter turn of a face, in place.
function quarterTurn(c: Cube, face: number): void {
  const t = BASIC[face];
  for (let i = 0; i < 8; i++) { sCp[i] = c.cp[t.cp[i]]; sCo[i] = (c.co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { sEp[i] = c.ep[t.ep[i]]; sEo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { c.cp[i] = sCp[i]; c.co[i] = sCo[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = sEp[i]; c.eo[i] = sEo[i]; }
}

// Move numbers: face * 3 + power (0 = quarter, 1 = half, 2 = counter-quarter).
function applyMove(c: Cube, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
}
function inverseMove(m: number): number {
  const p = m % 3;
  return (m - p) + (p === 1 ? 1 : 2 - p);
}
function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

function isSolved(c: Cube): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Parse a 54-letter facelet string into cubie form; null when it names no cube.
function fromFacelets(s: string): Cube | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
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
  return c;
}

// ------------------------------------------------------------- coordinates
// Factorials and binomial coefficients for Lehmer codes and combinations.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk: number[][] = [];
for (let n = 0; n <= 12; n++) {
  Cnk[n] = [];
  for (let k = 0; k <= 12; k++) Cnk[n][k] = (k > n) ? 0 : (k === 0 || k === n) ? 1 : Cnk[n - 1][k - 1] + Cnk[n - 1][k];
}

// Corner twist: base-3 number of co[0..6] (co[7] follows from the sum). 0..2186.
function twistOf(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
}
// Edge flip: base-2 number of eo[0..10]. 0..2047.
function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = (v << 1) | eo[i];
  return v;
}
// Slice: which 4 of the 12 edge slots hold a middle-slice edge (FR/FL/BL/BR),
// ranked in the combinatorial number system, then flipped so the solved cube
// (middle edges in the middle slice) is 0. 0..494.
function sliceOf(ep: number[]): number {
  let v = 0; let seen = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) { v += Cnk[i][seen + 1]; seen++; }
  }
  return 494 - v;
}
// Lehmer code of a permutation (values 0..n-1). 0..n!-1.
function permIndex(p: number[], n: number): number {
  let v = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    v += smaller * FACT[n - 1 - i];
  }
  return v;
}
function cornerPermOf(cp: number[]): number { return permIndex(cp, 8); }
// Permutation of the 8 U/D-layer edges (positions UR..DB). 0..40319.
function edgePermOf(ep: number[]): number { return permIndex(ep.slice(0, 8), 8); }
// Permutation of the 4 middle-slice edges within their slots. 0..23.
function slicePermOf(ep: number[]): number {
  const q = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permIndex(q, 4);
}

// ------------------------------------------------- building cubes by coordinate
// Each setter pins one coordinate of a cube and leaves the rest solved, so a
// move table entry is read off by applying a move and re-reading the coordinate.
function setTwist(c: Cube, v: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; sum += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function setFlip(c: Cube, v: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v & 1; sum += c.eo[i]; v >>= 1; }
  c.eo[11] = sum % 2;
}
function setSlice(c: Cube, v: number): void {
  // Unrank the combination: the 4 chosen slots, largest first. sliceOf flips
  // the rank, so unrank 494 - v here.
  const chosen: number[] = [];
  let rest = 494 - v; let need = 4;
  for (let pos = 11; pos >= 0 && need > 0; pos--) {
    if (Cnk[pos][need] <= rest) { chosen.push(pos); rest -= Cnk[pos][need]; need--; }
  }
  const set = new Set(chosen);
  let mid = 8; let outer = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = set.has(i) ? mid++ : outer++;
}
// Inverse Lehmer code: permutation of 0..n-1 with the given index.
function unperm(v: number, n: number): number[] {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (v / f) | 0;
    v -= k * f;
    out[i] = pool.splice(k, 1)[0];
  }
  return out;
}
function setCornerPerm(c: Cube, v: number): void {
  const p = unperm(v, 8);
  for (let i = 0; i < 8; i++) c.cp[i] = p[i];
}
function setEdgePerm(c: Cube, v: number): void {
  const p = unperm(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  for (let i = 8; i < 12; i++) c.ep[i] = i;
}
function setSlicePerm(c: Cube, v: number): void {
  const p = unperm(v, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
}

// ------------------------------------------------------------- move tables
// Phase 1 uses all 18 moves; phase 2 only the 10 that keep a G1 cube in G1
// (quarter/half turns of U and D, half turns of R, L, F, B).
const P2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

const TWIST_N = 2187, FLIP_N = 2048, SLICE_N = 495, CPERM_N = 40320, EPERM_N = 40320, SPERM_N = 24;
const twistMove = new Uint16Array(TWIST_N * 18);
const flipMove = new Uint16Array(FLIP_N * 18);
const sliceMove = new Uint16Array(SLICE_N * 18);
const cornerMove = new Uint16Array(CPERM_N * 10);
const edgeMove = new Uint16Array(EPERM_N * 10);
const slicePermMove = new Uint16Array(SPERM_N * 10);

function buildMoveTables(): void {
  const c = solvedCube();
  for (let t = 0; t < TWIST_N; t++) {
    setTwist(c, t);
    for (let m = 0; m < 18; m++) {
      const save = c.co.slice();
      applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c.co);
      c.co = save; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
  }
  for (let t = 0; t < FLIP_N; t++) {
    setFlip(c, t);
    for (let m = 0; m < 18; m++) {
      const save = c.eo.slice();
      applyMove(c, m);
      flipMove[t * 18 + m] = flipOf(c.eo);
      c.eo = save; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    }
  }
  for (let t = 0; t < SLICE_N; t++) {
    setSlice(c, t);
    for (let m = 0; m < 18; m++) {
      const save = c.ep.slice();
      applyMove(c, m);
      sliceMove[t * 18 + m] = sliceOf(c.ep);
      c.ep = save; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
  }
  for (let t = 0; t < CPERM_N; t++) {
    setCornerPerm(c, t);
    for (let k = 0; k < 10; k++) {
      const save = c.cp.slice();
      applyMove(c, P2_MOVES[k]);
      cornerMove[t * 10 + k] = cornerPermOf(c.cp);
      c.cp = save; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
  }
  for (let t = 0; t < EPERM_N; t++) {
    setEdgePerm(c, t);
    for (let k = 0; k < 10; k++) {
      const save = c.ep.slice();
      applyMove(c, P2_MOVES[k]);
      edgeMove[t * 10 + k] = edgePermOf(c.ep);
      c.ep = save; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
  }
  for (let t = 0; t < SPERM_N; t++) {
    setSlicePerm(c, t);
    for (let k = 0; k < 10; k++) {
      const save = c.ep.slice();
      applyMove(c, P2_MOVES[k]);
      slicePermMove[t * 10 + k] = slicePermOf(c.ep);
      c.ep = save; c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    }
  }
}

// ---------------------------------------------------------- pruning tables
// Breadth-first depth tables: prun[state] = fewest moves to the solved
// coordinate. Single-coordinate tables are small; the paired tables are the
// search's real guidance (each pairs one orientation coordinate with the slice,
// and each phase-2 permutation with the slice permutation).
function bfs1(n: number, moves: number[], next: (s: number, m: number) => number): Int8Array {
  const d = new Int8Array(n).fill(-1);
  const q = new Int32Array(n);
  d[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const nd = d[s] + 1;
    for (let k = 0; k < moves.length; k++) {
      const t = next(s, moves[k]);
      if (d[t] < 0) { d[t] = nd; q[tail++] = t; }
    }
  }
  return d;
}
function bfs2(n1: number, n2: number, moves: number[], next1: (s: number, m: number) => number, next2: (s: number, m: number) => number): Int8Array {
  const n = n1 * n2;
  const d = new Int8Array(n).fill(-1);
  const q = new Int32Array(n);
  d[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const a = (s / n2) | 0, b = s - a * n2;
    const nd = d[s] + 1;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const t = next1(a, m) * n2 + next2(b, m);
      if (d[t] < 0) { d[t] = nd; q[tail++] = t; }
    }
  }
  return d;
}

const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const P2K = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]; // indices into P2_MOVES

let flipDepth: Int8Array;
let twistDepth: Int8Array;
let sliceDepth: Int8Array;
let flipSlicePrun: Int8Array;
let twistSlicePrun: Int8Array;
let twistFlipPrun: Int8Array;
let cornerDepth: Int8Array;
let edgeDepth: Int8Array;
let slicePermDepth: Int8Array;
let cornerSlicePrun: Int8Array;
let edgeSlicePrun: Int8Array;

function buildPruningTables(): void {
  flipDepth = bfs1(FLIP_N, ALL18, (s, m) => flipMove[s * 18 + m]);
  twistDepth = bfs1(TWIST_N, ALL18, (s, m) => twistMove[s * 18 + m]);
  sliceDepth = bfs1(SLICE_N, ALL18, (s, m) => sliceMove[s * 18 + m]);
  flipSlicePrun = bfs2(FLIP_N, SLICE_N, ALL18, (s, m) => flipMove[s * 18 + m], (s, m) => sliceMove[s * 18 + m]);
  twistSlicePrun = bfs2(TWIST_N, SLICE_N, ALL18, (s, m) => twistMove[s * 18 + m], (s, m) => sliceMove[s * 18 + m]);
  twistFlipPrun = bfs2(TWIST_N, FLIP_N, ALL18, (s, m) => twistMove[s * 18 + m], (s, m) => flipMove[s * 18 + m]);
  cornerDepth = bfs1(CPERM_N, P2K, (s, k) => cornerMove[s * 10 + k]);
  edgeDepth = bfs1(EPERM_N, P2K, (s, k) => edgeMove[s * 10 + k]);
  slicePermDepth = bfs1(SPERM_N, P2K, (s, k) => slicePermMove[s * 10 + k]);
  cornerSlicePrun = bfs2(CPERM_N, SPERM_N, P2K, (s, k) => cornerMove[s * 10 + k], (s, k) => slicePermMove[s * 10 + k]);
  edgeSlicePrun = bfs2(EPERM_N, SPERM_N, P2K, (s, k) => edgeMove[s * 10 + k], (s, k) => slicePermMove[s * 10 + k]);
}

// ------------------------------------------------------------- the search
// Budgets are node counts, never wall time: the same input always yields the
// same output bytes. Tuned on the practice set; see the numbers in README.
const ATTEMPT_NODE_CAP = 3000000; // per (total length, phase-1 length) attempt
const MAIN_NODE_CAP = 30000000;   // per cube, first pass (lengths 18..22)
const RESCUE_NODE_CAP = 60000000; // per cube, second pass (lengths to 28)

let nodes = 0;          // nodes spent in the current attempt
let totalNodes = 0;     // nodes spent on the current cube over all attempts
let nodeCap = 0;        // cap for the current attempt
let aborted = false;    // the attempt ran out of nodes
let path: number[] = []; // moves of the solution being built
let startCube: Cube = solvedCube(); // the cube being solved (phase 1 replays the path from it)
// Phase-1 coordinates of the current node; phase-2 coordinates of the G1 state.
let tw = 0, fl2 = 0, sl = 0;
let cp2 = 0, ep2 = 0, sp2 = 0;

// The cube the current phase-1 path reaches, replayed from the start cube.
// Phase 1 itself tracks only coordinates (three table lookups a node); the
// full cube is rebuilt only at the rare nodes that reach G1.
function cubeFromPath(): Cube {
  const c = { cp: startCube.cp.slice(), co: startCube.co.slice(), ep: startCube.ep.slice(), eo: startCube.eo.slice() };
  for (const m of path) applyMove(c, m);
  return c;
}

function h1(): number {
  let h = flipSlicePrun[fl2 * SLICE_N + sl];
  const b = twistSlicePrun[tw * SLICE_N + sl];
  if (b > h) h = b;
  const c = twistFlipPrun[tw * FLIP_N + fl2];
  if (c > h) h = c;
  if (flipDepth[fl2] > h) h = flipDepth[fl2];
  if (twistDepth[tw] > h) h = twistDepth[tw];
  if (sliceDepth[sl] > h) h = sliceDepth[sl];
  return h;
}
function h2(): number {
  let h = cornerSlicePrun[cp2 * SPERM_N + sp2];
  const b = edgeSlicePrun[ep2 * SPERM_N + sp2];
  if (b > h) h = b;
  if (cornerDepth[cp2] > h) h = cornerDepth[cp2];
  if (edgeDepth[ep2] > h) h = edgeDepth[ep2];
  if (slicePermDepth[sp2] > h) h = slicePermDepth[sp2];
  return h;
}

// Opposite faces: U<->D, R<->L, F<->B.
const OPP = [3, 4, 5, 0, 1, 2];

// Phase 2: finish a G1 cube. Coords only; the cube is fully described by them.
function dfs2(depth: number, maxD: number, prevFace: number, prevPrevFace: number): boolean {
  nodes++;
  if (nodes > nodeCap || totalNodes > MAIN_NODE_CAP + RESCUE_NODE_CAP) { aborted = true; return false; }
  if (aborted) return false;
  if (cp2 === 0 && ep2 === 0 && sp2 === 0) return true;
  if (depth === maxD) return false;
  if (depth + h2() > maxD) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    // F, opposite(F), F collapses (the faces commute), so a shortest solution
    // never has it; skip it here too.
    if (face === prevPrevFace && OPP[face] === prevFace) continue;
    const sc = cp2, se = ep2, ss = sp2;
    cp2 = cornerMove[cp2 * 10 + k];
    ep2 = edgeMove[ep2 * 10 + k];
    sp2 = slicePermMove[sp2 * 10 + k];
    path.push(m);
    if (dfs2(depth + 1, maxD, face, prevFace)) return true;
    path.pop();
    cp2 = sc; ep2 = se; sp2 = ss;
    if (aborted) return false;
  }
  return false;
}

// Phase 1: drive the cube into G1. Only sequences of exactly maxD1 moves are
// tried here; shorter phase-1 prefixes are covered by earlier d1 iterations
// of the outer loop, so phase 2 is attempted only at depth-maxD1 leaves that
// land in G1 — never at intermediate nodes.
function dfs1(depth: number, maxD1: number, totalMax: number, prevFace: number, prevPrevFace: number): boolean {
  nodes++;
  if (nodes > nodeCap || totalNodes > MAIN_NODE_CAP + RESCUE_NODE_CAP) { aborted = true; return false; }
  if (aborted) return false;
  if (depth === maxD1) {
    if (tw === 0 && fl2 === 0 && sl === 0) {
      const g = cubeFromPath();
      cp2 = cornerPermOf(g.cp);
      ep2 = edgePermOf(g.ep);
      sp2 = slicePermOf(g.ep);
      return dfs2(0, totalMax - maxD1, -1, -1);
    }
    return false;
  }
  if (depth + h1() > maxD1) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === prevPrevFace && OPP[face] === prevFace) continue;
    const st = tw, sf = fl2, ss = sl;
    tw = twistMove[st * 18 + m];
    fl2 = flipMove[sf * 18 + m];
    sl = sliceMove[ss * 18 + m];
    path.push(m);
    if (dfs1(depth + 1, maxD1, totalMax, face, prevFace)) return true;
    path.pop();
    tw = st; fl2 = sf; sl = ss;
    if (aborted) return false;
  }
  return false;
}

// One bounded pass: total lengths from 18 up to maxTotal, phase-1 lengths from
// the heuristic lower bound up to 12. First success wins (shortest tried).
function searchPass(start: Cube, maxTotal: number, cap: number): number[] | null {
  startCube = start;
  tw = twistOf(start.co); fl2 = flipOf(start.eo); sl = sliceOf(start.ep);
  const h1min = Math.max(flipSlicePrun[fl2 * SLICE_N + sl], twistSlicePrun[tw * SLICE_N + sl], twistFlipPrun[tw * FLIP_N + fl2]);
  for (let totalMax = 18; totalMax <= maxTotal; totalMax++) {
    for (let d1 = h1min; d1 <= Math.min(12, totalMax); d1++) {
      nodes = 0;
      nodeCap = Math.min(ATTEMPT_NODE_CAP, cap - totalNodes);
      if (nodeCap <= 0) return null;
      aborted = false;
      path = [];
      tw = twistOf(start.co); fl2 = flipOf(start.eo); sl = sliceOf(start.ep);
      if (dfs1(0, d1, totalMax, -1, -1)) return path.slice();
      totalNodes += nodes;
      if (totalNodes >= cap) return null;
    }
  }
  return null;
}

// Solve one cube: a first pass with a tight budget, then a rescue pass with a
// much larger one and longer lengths. Returns move numbers (never null: the
// last resort is an empty, valid, zero-point answer rather than no answer).
function solveCube(start: Cube): number[] {
  if (isSolved(start)) return [];
  totalNodes = 0;
  let sol = searchPass(start, 22, MAIN_NODE_CAP);
  if (sol !== null) return sol;
  totalNodes = 0;
  sol = searchPass(start, 28, RESCUE_NODE_CAP);
  if (sol !== null) return sol;
  return [];
}

// ------------------------------------------------------------------- driver
const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(IN_DIR).sort()) {
  const text = readFileSync(join(IN_DIR, id, 'cube.txt'), 'utf8').trim();
  const start = fromFacelets(text);
  const moves = start === null ? [] : solveCube(start);
  // Self-check: never emit a solution that does not solve the cube.
  if (start !== null && moves.length > 0) {
    const check = { cp: start.cp.slice(), co: start.co.slice(), ep: start.ep.slice(), eo: start.eo.slice() };
    for (const m of moves) applyMove(check, m);
    if (!isSolved(check)) {
      // Should not happen; fall back to the empty answer rather than a wrong one.
      mkdirSync(join(OUT_DIR, id), { recursive: true });
      writeFileSync(join(OUT_DIR, id, 'solution.txt'), '\n');
      continue;
    }
  }
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
