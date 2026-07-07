/**
 * Camber & deflection for prestressed members — the PCI multiplier method
 * (PCI Design Handbook, 8th ed.; Martin, 1977), with deflection limits from
 * ACI 318-19 Table 24.2.2.
 *
 * Instantaneous components (simple span, constant eccentricity assumed for v1):
 *   prestress camber (up):    Δp = Pi·e·L² / (8·Eci·Ig)
 *   self-weight deflection:   Δo = 5·w·L⁴ / (384·Eci·Ig)
 *   superimposed dead/live:   Δ  = 5·w·L⁴ / (384·Ec·Ig)
 *
 * Long-term values are obtained by applying the PCI multipliers (no composite
 * topping):
 *   at erection — prestress ×1.80, self-weight ×1.85
 *   final       — prestress ×2.45, self-weight ×2.70, superimposed dead ×3.00
 *
 * Sign convention: upward (camber) positive. Distributed loads w are in kip/in,
 * lengths in in, moduli in ksi → deflections in in.
 */
import { check, type DesignCheck } from './checkTypes';

/** PCI Design Handbook (8th ed.) camber/deflection multipliers (no topping). */
export const PCI_MULTIPLIERS = {
  erectionPrestress: 1.8,
  erectionSelfWeight: 1.85,
  finalPrestress: 2.45,
  finalSelfWeight: 2.7,
  finalSuperimposedDead: 3.0,
} as const;

export interface CamberInput {
  Pi: number; // prestress force at transfer (kip)
  e: number; // eccentricity (in)
  L: number; // span (in)
  Eci: number; // concrete modulus at transfer (ksi)
  Ec: number; // concrete modulus at service (ksi)
  Ig: number; // gross moment of inertia (in⁴)
  wSelf: number; // self weight (kip/in)
  wSuperDead?: number; // superimposed sustained dead (kip/in)
  wLive?: number; // live load (kip/in)
  /** Deflection-limit denominators (ACI Table 24.2.2). Defaults: live L/360, long-term L/240. */
  limits?: { live?: number; longTerm?: number };
  /**
   * Solver-computed instantaneous deflections (in, downward-positive
   * magnitudes) evaluated with the SERVICE modulus Ec (spec §5.3). When
   * present these replace the closed-form 5wL⁴/384EI family — general
   * loads/supports; `self` is internally rescaled to Eci for the release
   * stage. The prestress camber term keeps its closed form (straight tendon).
   */
  solverDeflectionsEc?: { self: number; superDead: number; live: number };
  /** Governing span for the L/Δ limit checks (in); defaults to L (§5.3). */
  spanForLimits?: number;
}

export interface CamberResult {
  /** Instantaneous prestress camber at release (in, +up). */
  prestressCamber: number;
  /** Instantaneous self-weight deflection at release (in, downward magnitude). */
  selfWeightDeflection: number;
  /** Net camber at release (in, +up). */
  camberAtRelease: number;
  /** Net camber at erection (in, +up). */
  camberAtErection: number;
  /** Net long-term (final) camber (in, +up). */
  finalCamber: number;
  /** Instantaneous superimposed-dead deflection (in, downward magnitude). */
  superDeadDeflection: number;
  /** Instantaneous live-load deflection (in, downward magnitude). */
  liveDeflection: number;
  checks: DesignCheck[];
}

const simpleSpanUniform = (w: number, L: number, E: number, I: number): number =>
  (5 * w * Math.pow(L, 4)) / (384 * E * I);

export function camberDeflection(input: CamberInput): CamberResult {
  const {
    Pi,
    e,
    L,
    Eci,
    Ec,
    Ig,
    wSelf,
    wSuperDead = 0,
    wLive = 0,
    limits = {},
  } = input;
  const liveLimit = limits.live ?? 360;
  const longTermLimit = limits.longTerm ?? 240;
  const span = input.spanForLimits ?? L;
  const solved = input.solverDeflectionsEc;

  const prestressCamber = (Pi * e * L * L) / (8 * Eci * Ig); // +up
  // Applied-load terms: solver deflections when supplied (general loads &
  // supports), otherwise the closed-form simple-span family. Self-weight acts
  // at release on Eci — the solver value (Ec basis) is rescaled by Ec/Eci.
  const selfWeightDeflection = solved != null ? solved.self * (Ec / Eci) : simpleSpanUniform(wSelf, L, Eci, Ig); // down magnitude
  const superDeadDeflection = solved != null ? solved.superDead : simpleSpanUniform(wSuperDead, L, Ec, Ig); // down magnitude
  const liveDeflection = solved != null ? solved.live : simpleSpanUniform(wLive, L, Ec, Ig); // down magnitude

  const camberAtRelease = prestressCamber - selfWeightDeflection;
  const camberAtErection =
    PCI_MULTIPLIERS.erectionPrestress * prestressCamber -
    PCI_MULTIPLIERS.erectionSelfWeight * selfWeightDeflection;
  const finalCamber =
    PCI_MULTIPLIERS.finalPrestress * prestressCamber -
    PCI_MULTIPLIERS.finalSelfWeight * selfWeightDeflection -
    PCI_MULTIPLIERS.finalSuperimposedDead * superDeadDeflection;

  // Net long-term downward deflection (0 if the member is still in net camber).
  const longTermDownward = Math.max(0, -finalCamber);

  const checks: DesignCheck[] = [
    check({
      id: 'deflection-live',
      label: 'Immediate live-load deflection',
      clause: 'ACI 318-19 Table 24.2.2',
      formula: solved != null ? `max |Δ_live| (elastic solve) ≤ L/${liveLimit}` : `Δ_live = 5·wL·L⁴/(384·Ec·Ig) ≤ L/${liveLimit}`,
      demand: liveDeflection,
      capacity: span / liveLimit,
      unit: 'in',
      note: span !== L ? `L = governing span ${(span / 12).toFixed(2)} ft (max support-to-support distance).` : undefined,
    }),
    check({
      id: 'deflection-longterm',
      label: 'Net long-term downward deflection',
      clause: 'ACI 318-19 Table 24.2.2 (PCI multipliers)',
      formula: `max(0, −Δ_final) ≤ L/${longTermLimit}`,
      demand: longTermDownward,
      capacity: span / longTermLimit,
      unit: 'in',
      note:
        (finalCamber >= 0
          ? `Member retains net upward camber of ${finalCamber.toFixed(3)} in at final.`
          : '') + (span !== L ? ` L = governing span ${(span / 12).toFixed(2)} ft.` : '') || undefined,
    }),
  ];

  return {
    prestressCamber,
    selfWeightDeflection,
    camberAtRelease,
    camberAtErection,
    finalCamber,
    superDeadDeflection,
    liveDeflection,
    checks,
  };
}
