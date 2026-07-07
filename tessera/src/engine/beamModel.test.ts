/**
 * TS direct-stiffness beam solver vs. textbook closed forms (spec §8).
 * Units: kip, in, ksi. Sign conventions per beamModel.ts (loads down +,
 * V left-up +, M sagging +, deflection up +).
 */
import { describe, it, expect } from 'vitest';
import {
  beamStabilityError,
  createBeamModel,
  governingSpan,
  solveBeamCase,
  type BeamLoad,
  type BeamSupport,
} from './beamModel';

const E = 4696; // ksi (≈ 6 ksi concrete)
const I = 21952; // in⁴
const L = 360; // in

const SIMPLE: BeamSupport[] = [
  { position: 0, dx: true, dy: true },
  { position: L, dy: true },
];

/** Interpolate a station series at x (piecewise linear, first match on ties). */
function at(res: { x: number[] }, series: number[], x: number): number {
  const xs = res.x;
  for (let i = 1; i < xs.length; i++) {
    if (x <= xs[i] + 1e-9 && x >= xs[i - 1] - 1e-9) {
      const t = xs[i] === xs[i - 1] ? 0 : (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return series[i - 1] + t * (series[i] - series[i - 1]);
    }
  }
  return series[series.length - 1];
}
const maxOf = (s: number[]) => Math.max(...s);
const minOf = (s: number[]) => Math.min(...s);

describe('beamModel — simple span closed forms', () => {
  it('uniform load: reactions wL/2, Mmax = wL²/8, Δmax = 5wL⁴/384EI, V(0)=wL/2', () => {
    const w = 0.05; // kip/in
    const model = createBeamModel({ L, E, I, supports: SIMPLE });
    const res = solveBeamCase(model, [{ kind: 'distributed', a: 0, b: L, w1: w, w2: w }]);
    expect(res.reactions[0].R).toBeCloseTo((w * L) / 2, 6);
    expect(res.reactions[1].R).toBeCloseTo((w * L) / 2, 6);
    expect(maxOf(res.M)).toBeCloseTo((w * L * L) / 8, 6);
    expect(at(res, res.M, L / 2)).toBeCloseTo((w * L * L) / 8, 6);
    expect(res.V[0]).toBeCloseTo((w * L) / 2, 6);
    expect(res.V[res.V.length - 1]).toBeCloseTo(-(w * L) / 2, 6);
    const dMid = at(res, res.defl, L / 2);
    expect(dMid).toBeCloseTo((-5 * w * L ** 4) / (384 * E * I), 8);
    // end slopes: ±wL³/24EI
    expect(res.theta[0]).toBeCloseTo(-(w * L ** 3) / (24 * E * I), 10);
  });

  it('point load at midspan: M = PL/4, Δ = PL³/48EI, shear steps by P', () => {
    const P = 12;
    const model = createBeamModel({ L, E, I, supports: SIMPLE, breakpoints: [L / 2] });
    const res = solveBeamCase(model, [{ kind: 'point', a: L / 2, P }]);
    expect(maxOf(res.M)).toBeCloseTo((P * L) / 4, 6);
    expect(at(res, res.defl, L / 2)).toBeCloseTo((-P * L ** 3) / (48 * E * I), 9);
    expect(res.V[0]).toBeCloseTo(P / 2, 6);
    expect(res.V[res.V.length - 1]).toBeCloseTo(-P / 2, 6);
  });

  it('partial uniform load: reactions from the resultant, M peak where V = 0', () => {
    const w = 0.08; // over [60, 180]
    const a = 60;
    const b = 180;
    const Wtot = w * (b - a);
    const xbar = (a + b) / 2;
    const Rb = (Wtot * xbar) / L;
    const Ra = Wtot - Rb;
    const model = createBeamModel({ L, E, I, supports: SIMPLE, breakpoints: [a, b] });
    const res = solveBeamCase(model, [{ kind: 'distributed', a, b, w1: w, w2: w }]);
    expect(res.reactions[0].R).toBeCloseTo(Ra, 6);
    expect(res.reactions[1].R).toBeCloseTo(Rb, 6);
    // M at the zero-shear station x* = a + Ra/w
    const xStar = a + Ra / w;
    const Mstar = Ra * xStar - (w * (xStar - a) ** 2) / 2;
    expect(maxOf(res.M)).toBeCloseTo(Mstar, 1);
  });

  it('trapezoid load: matches the triangular closed form', () => {
    // Full-span triangle 0 → w: Ra = wL/6, Rb = wL/3, Mmax = wL²/(9√3) at x = L/√3.
    const w = 0.06;
    const model = createBeamModel({ L, E, I, supports: SIMPLE });
    const res = solveBeamCase(model, [{ kind: 'distributed', a: 0, b: L, w1: 0, w2: w }]);
    expect(res.reactions[0].R).toBeCloseTo((w * L) / 6, 6);
    expect(res.reactions[1].R).toBeCloseTo((w * L) / 3, 6);
    expect(maxOf(res.M)).toBeCloseTo((w * L * L) / (9 * Math.sqrt(3)), 1);
    expect(at(res, res.M, L / Math.sqrt(3))).toBeCloseTo((w * L * L) / (9 * Math.sqrt(3)), 0);
  });

  it('applied moment at x=a: reactions ∓M/L and a step in the moment diagram', () => {
    const M0 = 500; // kip-in CCW
    const a = 120;
    const model = createBeamModel({ L, E, I, supports: SIMPLE, breakpoints: [a] });
    const res = solveBeamCase(model, [{ kind: 'moment', a, M: M0 }]);
    // CCW couple C: ΣM_A = Rb·L + C = 0 → Rb = −C/L (down), Ra = +C/L (up).
    expect(res.reactions[0].R).toBeCloseTo(M0 / L, 6);
    expect(res.reactions[1].R).toBeCloseTo(-M0 / L, 6);
    // Step of −M0 across x=a: M(a⁻) = +M0·a/L, M(a⁺) = −M0(1 − a/L).
    const iBefore = res.x.findIndex((x, i) => Math.abs(x - a) < 1e-9 && res.x[i + 1] !== undefined);
    expect(iBefore).toBeGreaterThan(0);
    expect(res.M[iBefore]).toBeCloseTo((M0 * a) / L, 6);
    expect(res.M[iBefore + 1]).toBeCloseTo(-M0 * (1 - a / L), 6);
  });
});

describe('beamModel — indeterminate & cantilever closed forms', () => {
  it('two equal continuous spans, uniform: M_support = −wL₁²/8, R_center = 1.25wL₁', () => {
    const w = 0.05;
    const L1 = 180; // each span
    const model = createBeamModel({
      L,
      E,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: L1, dy: true },
        { position: L, dy: true },
      ],
    });
    const res = solveBeamCase(model, [{ kind: 'distributed', a: 0, b: L, w1: w, w2: w }]);
    expect(at(res, res.M, L1)).toBeCloseTo(-(w * L1 * L1) / 8, 4);
    const center = res.reactions.find((r) => Math.abs(r.position - L1) < 1e-6)!;
    expect(center.R).toBeCloseTo(1.25 * w * L1, 6);
    expect(res.reactions[0].R).toBeCloseTo((3 / 8) * w * L1, 6);
  });

  it('propped cantilever (fixed left, roller right), uniform: M_fix = −wL²/8, R_roller = 3wL/8', () => {
    const w = 0.05;
    const model = createBeamModel({
      L,
      E,
      I,
      supports: [
        { position: 0, dx: true, dy: true, rz: true },
        { position: L, dy: true },
      ],
    });
    const res = solveBeamCase(model, [{ kind: 'distributed', a: 0, b: L, w1: w, w2: w }]);
    expect(at(res, res.M, 0)).toBeCloseTo(-(w * L * L) / 8, 4);
    const roller = res.reactions.find((r) => r.position === L)!;
    expect(roller.R).toBeCloseTo((3 * w * L) / 8, 6);
    // Fixed-end reaction moment: CCW positive; hogging M_fix = −wL²/8 at x=0
    const fix = res.reactions.find((r) => r.position === 0)!;
    expect(Math.abs(fix.M)).toBeCloseTo((w * L * L) / 8, 4);
  });

  it('true cantilever, uniform: M_fix = −wL²/2, tip Δ = −wL⁴/8EI, tip θ = −wL³/6EI', () => {
    const w = 0.03;
    const model = createBeamModel({
      L,
      E,
      I,
      supports: [{ position: 0, dx: true, dy: true, rz: true }],
    });
    const res = solveBeamCase(model, [{ kind: 'distributed', a: 0, b: L, w1: w, w2: w }]);
    expect(at(res, res.M, 0)).toBeCloseTo(-(w * L * L) / 2, 4);
    expect(res.defl[res.defl.length - 1]).toBeCloseTo(-(w * L ** 4) / (8 * E * I), 8);
    expect(res.theta[res.theta.length - 1]).toBeCloseTo(-(w * L ** 3) / (6 * E * I), 10);
    expect(res.V[0]).toBeCloseTo(w * L, 6);
  });

  it('overhang: simple span with cantilevered end, M over the support = −w·c²/2', () => {
    const w = 0.05;
    const c = 60; // overhang length; supports at 0 and L−c
    const model = createBeamModel({
      L,
      E,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: L - c, dy: true },
      ],
    });
    const res = solveBeamCase(model, [{ kind: 'distributed', a: 0, b: L, w1: w, w2: w }]);
    expect(at(res, res.M, L - c)).toBeCloseTo(-(w * c * c) / 2, 4);
    expect(res.M[res.M.length - 1]).toBeCloseTo(0, 6);
    expect(minOf(res.M)).toBeCloseTo(-(w * c * c) / 2, 4);
  });
});

describe('beamModel — stability validation (§3.3)', () => {
  it('accepts pin+roller, cantilever, propped cantilever', () => {
    expect(beamStabilityError(SIMPLE, L)).toBeNull();
    expect(beamStabilityError([{ position: 0, dx: true, dy: true, rz: true }], L)).toBeNull();
    expect(
      beamStabilityError(
        [
          { position: 0, dx: true, dy: true, rz: true },
          { position: L, dy: true },
        ],
        L,
      ),
    ).toBeNull();
  });

  it('rejects missing dx, single roller, coincident supports, out-of-range positions', () => {
    expect(beamStabilityError([{ position: 0, dy: true }, { position: L, dy: true }], L)).toMatch(/dx/);
    expect(beamStabilityError([{ position: 0, dx: true, dy: true }], L)).toMatch(/Unstable/i);
    expect(
      beamStabilityError(
        [
          { position: 100, dx: true, dy: true },
          { position: 100, dy: true },
        ],
        L,
      ),
    ).toMatch(/same position/);
    expect(beamStabilityError([{ position: -5, dx: true, dy: true }, { position: L, dy: true }], L)).toMatch(
      /outside/,
    );
  });

  it('createBeamModel throws the stability message (never a NaN solve)', () => {
    expect(() =>
      createBeamModel({ L, E, I, supports: [{ position: 0, dy: true }, { position: L, dy: true }] }),
    ).toThrow(/dx/);
  });
});

describe('governingSpan', () => {
  it('max support-to-support distance; full length when fewer than two dy supports', () => {
    expect(governingSpan(SIMPLE, L)).toBe(L);
    expect(
      governingSpan(
        [
          { position: 0, dx: true, dy: true },
          { position: 100, dy: true },
          { position: 360, dy: true },
        ],
        L,
      ),
    ).toBe(260);
    expect(governingSpan([{ position: 0, dx: true, dy: true, rz: true }], L)).toBe(L);
  });
});
