/**
 * Member demand model (spec §5.2/§5.3): one structural model per member,
 * one linear-elastic solve per load case, factored superposition per load
 * combination, and per-station strength envelopes with the governing
 * combination recorded — the single demand source for design checks, force
 * diagrams, and the report.
 *
 * Combination factors are keyed by load-case TYPE (§4.1/§10-D3): the factored
 * combo response is R_combo(x) = Σ_case factor[type(case)] · R_case(x).
 * Self-weight is an internal pseudo-case of type 'D' (`SELF_CASE_ID`) so it
 * factors with every Dead case while its solo result still provides the
 * transfer-stage moment Mg. Everything here is pure and synchronous (kip, in).
 */
import {
  createBeamModel,
  solveBeamCase,
  governingSpan,
  type BeamLoad,
  type BeamReaction,
  type BeamSupport,
} from './beamModel';
import type { LoadCase, LoadCombo } from '../schema/loads';

/** The computed self-weight pseudo-case (protected; rides every D factor). */
export const SELF_CASE_ID = '__self';

export interface ResolvedMemberLoad {
  caseId: string;
  load: BeamLoad;
}

export interface MemberModelInput {
  /** Member length (in). */
  L: number;
  /** Elastic modulus at service (ksi). */
  E: number;
  /** Gross moment of inertia (in⁴). */
  I: number;
  supports: BeamSupport[];
  loads: ResolvedMemberLoad[];
  /** Computed self-weight (kip/in, down +), auto-assigned to `SELF_CASE_ID`. */
  selfWeight: number;
  cases: LoadCase[];
  combos: LoadCombo[];
  /** Station grid segments (default 100, §5.2). */
  grid?: number;
}

export interface CaseSolveResult {
  V: number[];
  M: number[];
  defl: number[];
  theta: number[];
  reactions: BeamReaction[];
}

export interface ComboResult {
  id: string;
  name: string;
  clause?: string;
  kind: 'strength' | 'service';
  enabled: boolean;
  V: number[];
  M: number[];
  defl: number[];
  theta: number[];
  reactions: BeamReaction[];
}

export interface MemberEnvelope {
  /** Per-station extremes over the ENABLED strength combos. */
  Mmax: number[];
  Mmin: number[];
  Vmax: number[];
  Vmin: number[];
  /** Governing combo id per station (null when no strength combo enabled). */
  MmaxCombo: (string | null)[];
  MminCombo: (string | null)[];
  /** |V| envelope with its governing combo and the CONCURRENT M (§5.3). */
  Vabs: number[];
  VabsCombo: (string | null)[];
  VabsConcurrentM: number[];
}

export interface MemberDemandModel {
  /** Diagram stations (in); both sides of interior nodes (steps preserved). */
  x: number[];
  supports: Array<Required<BeamSupport>>;
  /** Per-case results, keyed by case id (includes SELF_CASE_ID). */
  cases: Map<string, CaseSolveResult>;
  combos: ComboResult[];
  envelope: MemberEnvelope;
  service: {
    /** Self-weight only (transfer stage). */
    Mg: number[];
    /** Sustained: all D-type cases incl. self-weight (§5.6). */
    Msustained: number[];
    /** Total gravity service: sustained + L/Lr/S/R. */
    Mtotal: number[];
    deflSustained: number[];
    deflTotal: number[];
    /** Live-only (L/Lr/S/R) deflection. */
    deflLive: number[];
    deflSelf: number[];
    deflSuperDead: number[];
  };
  /** Governing span for L/Δ and span/depth checks (in), §5.3. */
  governingSpan: number;
}

const zeros = (n: number) => new Array<number>(n).fill(0);

function addScaled(target: number[], src: number[], k: number): void {
  for (let i = 0; i < target.length; i++) target[i] += k * src[i];
}

/** Build and solve the full member demand model. Throws on unstable supports. */
export function buildMemberDemandModel(input: MemberModelInput): MemberDemandModel {
  const { L, E, I, selfWeight } = input;

  // Case catalog including the internal self-weight pseudo-case.
  const cases: LoadCase[] = [
    { id: SELF_CASE_ID, name: 'Self-weight', type: 'D' },
    ...input.cases,
  ];
  const caseType = new Map(cases.map((c) => [c.id, c.type]));

  // Group loads by case (loads referencing an unknown case are dropped —
  // the UI prevents this; migration keeps ids consistent).
  const loadsByCase = new Map<string, BeamLoad[]>();
  loadsByCase.set(SELF_CASE_ID, [{ kind: 'distributed', a: 0, b: L, w1: selfWeight, w2: selfWeight }]);
  for (const { caseId, load } of input.loads) {
    if (!caseType.has(caseId)) continue;
    const list = loadsByCase.get(caseId);
    if (list) list.push(load);
    else loadsByCase.set(caseId, [load]);
  }

  // One shared node layout for every case: breakpoints from ALL loads.
  const breakpoints: number[] = [];
  for (const loads of loadsByCase.values()) {
    for (const ld of loads) {
      if (ld.kind === 'distributed') breakpoints.push(ld.a, ld.b);
      else breakpoints.push(ld.a);
    }
  }
  const model = createBeamModel({
    L,
    E,
    I,
    supports: input.supports,
    breakpoints,
    grid: input.grid,
  });

  // Solve each case that carries loads (linearity → combos are superpositions).
  const caseResults = new Map<string, CaseSolveResult>();
  let stations: number[] | null = null;
  for (const [caseId, loads] of loadsByCase) {
    const res = solveBeamCase(model, loads);
    stations = res.x;
    caseResults.set(caseId, {
      V: res.V,
      M: res.M,
      defl: res.defl,
      theta: res.theta,
      reactions: res.reactions,
    });
  }
  // At minimum the self-weight case exists, so stations is set.
  const x = stations!;
  const n = x.length;
  const supportSet = model.supports.map((s) => ({
    position: s.position,
    dx: s.dx,
    dy: s.dy,
    rz: s.rz,
  }));
  const reactionPositions = caseResults.get(SELF_CASE_ID)!.reactions.map((r) => r.position);

  // Factored superposition per combination (factors keyed by case TYPE).
  const combos: ComboResult[] = input.combos.map((combo) => {
    const V = zeros(n);
    const M = zeros(n);
    const defl = zeros(n);
    const theta = zeros(n);
    const reactions: BeamReaction[] = reactionPositions.map((position) => ({ position, R: 0, M: 0 }));
    for (const [caseId, res] of caseResults) {
      const f = combo.factors[caseType.get(caseId)!] ?? 0;
      if (f === 0) continue;
      addScaled(V, res.V, f);
      addScaled(M, res.M, f);
      addScaled(defl, res.defl, f);
      addScaled(theta, res.theta, f);
      res.reactions.forEach((r, i) => {
        reactions[i].R += f * r.R;
        reactions[i].M += f * r.M;
      });
    }
    return {
      id: combo.id,
      name: combo.name,
      clause: combo.clause,
      kind: combo.kind,
      enabled: combo.enabled,
      V,
      M,
      defl,
      theta,
      reactions,
    };
  });

  // Strength envelope over the enabled strength combos, with governing ids and
  // the concurrent M for the governing |V| (§5.3).
  const strength = combos.filter((c) => c.kind === 'strength' && c.enabled);
  const Mmax = zeros(n);
  const Mmin = zeros(n);
  const Vmax = zeros(n);
  const Vmin = zeros(n);
  const Vabs = zeros(n);
  const VabsConcurrentM = zeros(n);
  const MmaxCombo: (string | null)[] = new Array(n).fill(null);
  const MminCombo: (string | null)[] = new Array(n).fill(null);
  const VabsCombo: (string | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    let mMax = -Infinity;
    let mMin = Infinity;
    let vMax = -Infinity;
    let vMin = Infinity;
    let vAbs = -Infinity;
    for (const c of strength) {
      if (c.M[i] > mMax) {
        mMax = c.M[i];
        MmaxCombo[i] = c.id;
      }
      if (c.M[i] < mMin) {
        mMin = c.M[i];
        MminCombo[i] = c.id;
      }
      vMax = Math.max(vMax, c.V[i]);
      vMin = Math.min(vMin, c.V[i]);
      if (Math.abs(c.V[i]) > vAbs) {
        vAbs = Math.abs(c.V[i]);
        VabsCombo[i] = c.id;
        VabsConcurrentM[i] = c.M[i];
      }
    }
    Mmax[i] = strength.length ? mMax : 0;
    Mmin[i] = strength.length ? mMin : 0;
    Vmax[i] = strength.length ? vMax : 0;
    Vmin[i] = strength.length ? vMin : 0;
    Vabs[i] = strength.length ? vAbs : 0;
  }

  // Service stage sums by case type (unfactored), §5.6 defaults:
  // D sustained; L/Lr/S/R live gravity; W/E excluded from service stresses.
  const Mg = caseResults.get(SELF_CASE_ID)!.M.slice();
  const deflSelf = caseResults.get(SELF_CASE_ID)!.defl.slice();
  const Msustained = zeros(n);
  const Mtotal = zeros(n);
  const deflSustained = zeros(n);
  const deflTotal = zeros(n);
  const deflLive = zeros(n);
  const deflSuperDead = zeros(n);
  for (const [caseId, res] of caseResults) {
    const t = caseType.get(caseId)!;
    if (t === 'D') {
      addScaled(Msustained, res.M, 1);
      addScaled(deflSustained, res.defl, 1);
      addScaled(Mtotal, res.M, 1);
      addScaled(deflTotal, res.defl, 1);
      if (caseId !== SELF_CASE_ID) addScaled(deflSuperDead, res.defl, 1);
    } else if (t === 'L' || t === 'Lr' || t === 'S' || t === 'R') {
      addScaled(Mtotal, res.M, 1);
      addScaled(deflTotal, res.defl, 1);
      addScaled(deflLive, res.defl, 1);
    }
  }

  return {
    x,
    supports: supportSet,
    cases: caseResults,
    combos,
    envelope: { Mmax, Mmin, Vmax, Vmin, MmaxCombo, MminCombo, Vabs, VabsCombo, VabsConcurrentM },
    service: {
      Mg,
      Msustained,
      Mtotal,
      deflSustained,
      deflTotal,
      deflLive,
      deflSelf,
      deflSuperDead,
    },
    governingSpan: governingSpan(input.supports, L),
  };
}

/** Signed value at the station of largest magnitude (with its x). */
export function signedExtreme(x: number[], series: number[]): { x: number; value: number } {
  let best = { x: x[0] ?? 0, value: series[0] ?? 0 };
  for (let i = 1; i < series.length; i++) {
    if (Math.abs(series[i]) > Math.abs(best.value)) best = { x: x[i], value: series[i] };
  }
  return best;
}

/** Maximum value with its station. */
export function maxWithStation(x: number[], series: number[]): { x: number; value: number } {
  let best = { x: x[0] ?? 0, value: series[0] ?? -Infinity };
  for (let i = 1; i < series.length; i++) if (series[i] > best.value) best = { x: x[i], value: series[i] };
  return best;
}

/** Minimum value with its station. */
export function minWithStation(x: number[], series: number[]): { x: number; value: number } {
  let best = { x: x[0] ?? 0, value: series[0] ?? Infinity };
  for (let i = 1; i < series.length; i++) if (series[i] < best.value) best = { x: x[i], value: series[i] };
  return best;
}

/** Linear interpolation on the shared station grid (handles duplicate x). */
export function seriesAt(x: number[], series: number[], xq: number): number {
  if (x.length === 0) return 0;
  if (xq <= x[0]) return series[0];
  for (let i = 1; i < x.length; i++) {
    if (xq <= x[i] + 1e-9) {
      const t = x[i] === x[i - 1] ? 0 : (xq - x[i - 1]) / (x[i] - x[i - 1]);
      return series[i - 1] + t * (series[i] - series[i - 1]);
    }
  }
  return series[series.length - 1];
}
