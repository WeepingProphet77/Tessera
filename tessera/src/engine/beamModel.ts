/**
 * Pure-TypeScript direct-stiffness 2D beam solver (spec §5.1, decision D1a).
 *
 * A prismatic Euler-Bernoulli beam on a straight line with an arbitrary support
 * layout (multi-span, overhangs, fixed ends, propped/true cantilevers) under
 * distributed (uniform/trapezoid), point, and concentrated-moment loads.
 * Synchronous and dependency-free so the design-check pipeline never depends on
 * the WASM engine (parent spec §2.1/§2.2); the OpenSees WASM engine is the
 * parity oracle in tests.
 *
 * DOFs: 2 per node (transverse v, rotation θ). Axial (dx) carries no load in
 * this scope; the §3.3 stability validation still requires a dx restraint so
 * the recorded model is physically complete.
 *
 * Sign conventions (§3.2):
 *   - loads: w and P positive DOWNWARD (gravity); M positive counter-clockwise.
 *   - results: V positive = left part pushes the right part up; M sagging
 *     positive; deflection positive UP (gravity gives negative Δ); θ CCW (rad);
 *     reactions R positive up, reaction moment CCW.
 *
 * Units are consistent kip / in / ksi (spec §0): w kip/in, P kip, M kip-in,
 * positions in, E ksi, I in⁴ → V kip, M kip-in, Δ in.
 *
 * Nodal displacements of a prismatic beam element with consistent (work-
 * equivalent) fixed-end forces are EXACT at the nodes, so a station grid of
 * ~L/100 plus every load/support breakpoint gives exact diagrams at every
 * station (values between stations are interpolated by the caller).
 */

export type BeamLoad =
  /** Linearly varying distributed load w1@a → w2@b (kip/in, down +), a < b. */
  | { kind: 'distributed'; a: number; b: number; w1: number; w2: number }
  /** Point load P (kip, down +) at a. */
  | { kind: 'point'; a: number; P: number }
  /** Concentrated moment M (kip-in, CCW +) at a. */
  | { kind: 'moment'; a: number; M: number };

export interface BeamSupport {
  /** Position from end I (in). */
  position: number;
  /** Axial restraint — not a solver DOF, but required for stability (§3.3). */
  dx?: boolean;
  /** Vertical restraint. */
  dy?: boolean;
  /** Rotational restraint. */
  rz?: boolean;
}

export interface BeamModelInput {
  /** Member length (in). */
  L: number;
  /** Elastic modulus (ksi). */
  E: number;
  /** Moment of inertia (in⁴). */
  I: number;
  supports: BeamSupport[];
  /**
   * x positions that must be nodes: every load breakpoint of every case, so
   * the station set is identical across cases (envelopes superpose exactly).
   */
  breakpoints?: number[];
  /** Even-grid segment count (default 100 → stations every L/100, §5.2). */
  grid?: number;
}

export interface BeamModel {
  L: number;
  E: number;
  I: number;
  /** Node x coordinates, ascending (in). */
  xs: number[];
  supports: Array<Required<BeamSupport> & { node: number }>;
  /** Constrained DOF mask (2 per node: v, θ). */
  fixed: boolean[];
}

export interface BeamReaction {
  /** Support position (in). */
  position: number;
  /** Vertical reaction (kip, up +). */
  R: number;
  /** Moment reaction (kip-in, CCW +); nonzero only where rz is restrained. */
  M: number;
}

export interface BeamCaseResult {
  /**
   * Diagram stations (in): both sides of every interior node, so steps at
   * point loads / applied moments are preserved. Identical for every case
   * solved on the same model (arrays superpose index-wise).
   */
  x: number[];
  /** Shear V (kip). */
  V: number[];
  /** Bending moment M (kip-in, sagging +). */
  M: number[];
  /** Deflection (in, up +). */
  defl: number[];
  /** Rotation / slope (rad, CCW +). */
  theta: number[];
  reactions: BeamReaction[];
}

const POS_TOL = 1e-6; // in — node coincidence tolerance

/**
 * §3.3 stability validation: null when the support set restrains rigid-body
 * motion, otherwise a human-readable error. Checked before every solve; the
 * solver's singular-matrix detection is the backstop, not the UX.
 */
export function beamStabilityError(supports: BeamSupport[], L: number): string | null {
  if (supports.length === 0) return 'Add at least one support.';
  const tol = Math.max(L * 1e-6, POS_TOL);
  for (const s of supports) {
    if (!Number.isFinite(s.position) || s.position < -tol || s.position > L + tol) {
      return `Support position ${s.position} is outside the member (0 to ${L}).`;
    }
  }
  const sorted = [...supports].sort((a, b) => a.position - b.position);
  for (let i = 1; i < sorted.length; i++) {
    if (Math.abs(sorted[i].position - sorted[i - 1].position) < Math.max(tol, 1e-3)) {
      return 'Two supports share the same position — merge them or move one.';
    }
  }
  if (!supports.some((s) => s.dx)) {
    return 'No axial (dx) restraint — fix dx at one support.';
  }
  const dyPositions = supports.filter((s) => s.dy).map((s) => s.position);
  const hasRz = supports.some((s) => s.rz);
  const distinctDy = new Set(dyPositions.map((p) => Math.round(p / Math.max(tol, 1e-3)))).size;
  if (distinctDy >= 2) return null;
  if (dyPositions.length >= 1 && hasRz) return null;
  return 'Unstable support set: needs ≥2 vertical (dy) supports at distinct positions, or one dy plus a rotational (rz) fixity.';
}

/** Sorted unique node coordinates from ends + supports + breakpoints + grid. */
function buildNodeXs(input: BeamModelInput): number[] {
  const { L } = input;
  const raw = [0, L, ...input.supports.map((s) => s.position), ...(input.breakpoints ?? [])];
  const grid = Math.max(2, Math.floor(input.grid ?? 100));
  for (let i = 1; i < grid; i++) raw.push((L * i) / grid);
  const clamped = raw.map((x) => Math.min(L, Math.max(0, x))).sort((a, b) => a - b);
  const xs: number[] = [];
  for (const x of clamped) {
    if (xs.length === 0 || x - xs[xs.length - 1] > POS_TOL) xs.push(x);
  }
  return xs;
}

/**
 * Build the shared structural model: node layout + support constraint mask.
 * Throws on an unstable support set (§3.3) — callers surface the message.
 */
export function createBeamModel(input: BeamModelInput): BeamModel {
  if (!(input.L > 0)) throw new Error('Member length must be positive.');
  const err = beamStabilityError(input.supports, input.L);
  if (err) throw new Error(err);

  const xs = buildNodeXs(input);
  const nearestNode = (p: number): number => {
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - p) < Math.abs(xs[best] - p)) best = i;
    return best;
  };
  const supports = input.supports.map((s) => ({
    position: s.position,
    dx: s.dx ?? false,
    dy: s.dy ?? false,
    rz: s.rz ?? false,
    node: nearestNode(s.position),
  }));
  const fixed = new Array<boolean>(2 * xs.length).fill(false);
  for (const s of supports) {
    if (s.dy) fixed[2 * s.node] = true;
    if (s.rz) fixed[2 * s.node + 1] = true;
  }
  return { L: input.L, E: input.E, I: input.I, xs, supports, fixed };
}

/** Dense symmetric solve (Gaussian elimination, partial pivoting). */
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  // Scale reference for singularity detection.
  let maxDiag = 0;
  for (let i = 0; i < n; i++) maxDiag = Math.max(maxDiag, Math.abs(A[i][i]));
  const tol = Math.max(maxDiag, 1) * 1e-12;

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    if (Math.abs(A[pivot][col]) < tol) {
      throw new Error('Unstable structure: the stiffness matrix is singular (check supports).');
    }
    if (pivot !== col) {
      [A[pivot], A[col]] = [A[col], A[pivot]];
      [b[pivot], b[col]] = [b[col], b[pivot]];
    }
    const inv = 1 / A[col][col];
    for (let r = col + 1; r < n; r++) {
      const f = A[r][col] * inv;
      if (f === 0) continue;
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  const d = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let c = r + 1; c < n; c++) sum -= A[r][c] * d[c];
    d[r] = sum / A[r][r];
  }
  return d;
}

/** 4×4 prismatic beam element stiffness for DOFs (v1, θ1, v2, θ2). */
function elementStiffness(EI: number, h: number): number[][] {
  const k = EI / h ** 3;
  return [
    [12 * k, 6 * h * k, -12 * k, 6 * h * k],
    [6 * h * k, 4 * h * h * k, -6 * h * k, 2 * h * h * k],
    [-12 * k, -6 * h * k, 12 * k, -6 * h * k],
    [6 * h * k, 2 * h * h * k, -6 * h * k, 4 * h * h * k],
  ];
}

/**
 * Consistent fixed-end force vector for a full-element trapezoid load
 * q1 → q2 (force per length in the +v direction).
 */
function trapezoidFEF(q1: number, q2: number, h: number): [number, number, number, number] {
  return [
    ((7 * q1 + 3 * q2) * h) / 20,
    ((3 * q1 + 2 * q2) * h * h) / 60,
    ((3 * q1 + 7 * q2) * h) / 20,
    (-(2 * q1 + 3 * q2) * h * h) / 60,
  ];
}

/**
 * Solve one load case on a prepared model. Per-station V/M/Δ/θ plus support
 * reactions. Distributed-load breakpoints MUST have been passed to
 * `createBeamModel` (they become nodes); point/moment positions snap to the
 * nearest node (exact when supplied as breakpoints).
 */
export function solveBeamCase(model: BeamModel, loads: BeamLoad[]): BeamCaseResult {
  const { xs, E, I } = model;
  const n = xs.length;
  const EI = E * I;
  const ndof = 2 * n;

  // Per-element trapezoid load intensities (+v force per length), accumulated.
  const elQ1 = new Array<number>(n - 1).fill(0);
  const elQ2 = new Array<number>(n - 1).fill(0);
  const F = new Array<number>(ndof).fill(0);

  const nearestNode = (p: number): number => {
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(xs[i] - p) < Math.abs(xs[best] - p)) best = i;
    return best;
  };

  for (const ld of loads) {
    if (ld.kind === 'point') {
      F[2 * nearestNode(ld.a)] += -ld.P; // down + → −v
    } else if (ld.kind === 'moment') {
      F[2 * nearestNode(ld.a) + 1] += ld.M; // CCW +
    } else {
      const { a, b, w1, w2 } = ld;
      if (!(b > a)) continue;
      const wAt = (x: number) => w1 + ((w2 - w1) * (x - a)) / (b - a);
      for (let e = 0; e < n - 1; e++) {
        const lo = Math.max(a, xs[e]);
        const hi = Math.min(b, xs[e + 1]);
        if (hi - lo <= POS_TOL) continue;
        // Breakpoints are nodes, so the overlap spans the whole element.
        elQ1[e] += -wAt(xs[e]); // down + → −v
        elQ2[e] += -wAt(xs[e + 1]);
      }
    }
  }

  // Assemble K and the equivalent nodal loads.
  const K: number[][] = Array.from({ length: ndof }, () => new Array<number>(ndof).fill(0));
  const fefs: Array<[number, number, number, number]> = [];
  for (let e = 0; e < n - 1; e++) {
    const h = xs[e + 1] - xs[e];
    const k = elementStiffness(EI, h);
    const fef = trapezoidFEF(elQ1[e], elQ2[e], h);
    fefs.push(fef);
    const map = [2 * e, 2 * e + 1, 2 * e + 2, 2 * e + 3];
    for (let i = 0; i < 4; i++) {
      F[map[i]] += fef[i];
      for (let j = 0; j < 4; j++) K[map[i]][map[j]] += k[i][j];
    }
  }

  // Reduce by the constraint mask and solve.
  const freeIdx: number[] = [];
  for (let i = 0; i < ndof; i++) if (!model.fixed[i]) freeIdx.push(i);
  const Aff = freeIdx.map((r) => freeIdx.map((c) => K[r][c]));
  const bf = freeIdx.map((r) => F[r]);
  const df = solveLinear(Aff, bf);
  const d = new Array<number>(ndof).fill(0);
  freeIdx.forEach((idx, i) => (d[idx] = df[i]));

  // Reactions at constrained DOFs: R = K·d − F_applied.
  const reactions: BeamReaction[] = model.supports
    .filter((s) => s.dy || s.rz)
    .map((s) => {
      const rv = 2 * s.node;
      const rt = rv + 1;
      const dot = (row: number[]) => row.reduce((sum, kij, j) => sum + kij * d[j], 0);
      return {
        position: s.position,
        R: s.dy ? dot(K[rv]) - F[rv] : 0,
        M: s.rz ? dot(K[rt]) - F[rt] : 0,
      };
    });

  // Per-element end forces → stations on both sides of every interior node.
  const x: number[] = [];
  const V: number[] = [];
  const M: number[] = [];
  const defl: number[] = [];
  const theta: number[] = [];
  for (let e = 0; e < n - 1; e++) {
    const h = xs[e + 1] - xs[e];
    const k = elementStiffness(EI, h);
    const de = [d[2 * e], d[2 * e + 1], d[2 * e + 2], d[2 * e + 3]];
    const fef = fefs[e];
    const fInt = k.map((row, i) => row.reduce((s, kij, j) => s + kij * de[j], 0) - fef[i]);
    const iV = fInt[0];
    const iM = fInt[1];
    const q1 = elQ1[e];
    const q2 = elQ2[e];
    const kq = (q2 - q1) / h;
    // V(ξ) = iV + ∫q; M(ξ) = −iM + iV·ξ + ∫q·(ξ−s) ds  (sagging +).
    const at = (xi: number) => {
      const Q = q1 * xi + (kq * xi * xi) / 2; // ∫₀^ξ q ds
      const Q1 = (q1 * xi * xi) / 2 + (kq * xi ** 3) / 3; // ∫₀^ξ q·s ds
      return { V: iV + Q, M: -iM + iV * xi + xi * Q - Q1 };
    };
    const s0 = at(0);
    const s1 = at(h);
    x.push(xs[e], xs[e + 1]);
    V.push(s0.V, s1.V);
    M.push(s0.M, s1.M);
    defl.push(de[0], de[2]);
    theta.push(de[1], de[3]);
  }

  return { x, V, M, defl, theta, reactions };
}

/** Largest support-to-support distance (in) — the governing span for L/Δ checks (§5.3). */
export function governingSpan(supports: BeamSupport[], L: number): number {
  const dy = supports
    .filter((s) => s.dy)
    .map((s) => s.position)
    .sort((a, b) => a - b);
  if (dy.length < 2) return L;
  let best = 0;
  for (let i = 1; i < dy.length; i++) best = Math.max(best, dy[i] - dy[i - 1]);
  return best;
}
