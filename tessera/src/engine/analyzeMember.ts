/**
 * Member-level analysis orchestrator.
 *
 * Resolves a beam member's section properties, solves the general beam model
 * (multiple loads of every kind, named load cases, arbitrary supports — spec
 * §3/§5) per load case with the pure-TS direct-stiffness solver, superposes
 * factored load combinations, and drives every ACI/PCI design check from the
 * per-station strength envelope: flexure (± bending), shear with concurrent
 * (Vu, Mu) pairs, §24.5 service stresses at every station, solver-based
 * deflections for camber/limits, torsion, losses, and composite topping.
 *
 * Legacy callers can still pass the v1 uniform per-category `loads` scalars;
 * they are converted to full-span uniform member loads on the seeded default
 * cases, which reproduces the old demands exactly (linear model). Units: kip,
 * in, ksi.
 */
import {
  analyzeBeam,
  concreteModulus,
  grossSectionProperties,
  sectionToPolygon,
  type BeamResult,
} from './beamCalculations';
import type { Section, SteelLayer } from './types';
import {
  buildMemberDemandModel,
  maxWithStation,
  minWithStation,
  seriesAt,
  signedExtreme,
  SELF_CASE_ID,
  type ComboResult,
  type MemberDemandModel,
  type ResolvedMemberLoad,
} from './memberDemands';
import type { BeamSupport } from './beamModel';
import { defaultLoadCases, defaultLoadCombos, SEED_CASE_IDS, type LoadCase, type LoadCombo } from '../schema/loads';
import { check, type DesignCheck } from './designChecks/checkTypes';
import {
  serviceStressSpanChecks,
  type ServiceStressResult,
} from './designChecks/serviceStresses';
import { shearChecks, concreteVc, PHI_SHEAR, type ShearResult } from './designChecks/shear';
import { torsionChecks, ringAreaPerimeter, type TorsionResult } from './designChecks/torsion';
import { camberDeflection, type CamberResult } from './designChecks/camberDeflection';
import {
  prestressLosses,
  type LossResult,
  type StrandType,
} from './designChecks/prestressLosses';
import {
  transformedComposite,
  compositeServiceStresses,
  interfaceShearCheck,
  type CompositeProps,
  type CompositeStressResult,
  type InterfaceShearResult,
} from './compositeSection';

/** One member load in engine units (kip, kip/in, kip-in; positions in). */
export type EngineMemberLoad = { caseId: string } & (
  | { kind: 'uniform'; w: number; xStart: number; xEnd: number }
  | { kind: 'tapered'; wStart: number; wEnd: number; xStart: number; xEnd: number }
  | { kind: 'point'; P: number; x: number }
  | { kind: 'moment'; M: number; x: number }
);

export interface AnalyzeMemberInput {
  /** Engine section (with f'c, h, and geometry for its sectionType). */
  section: Section;
  /** f'ci at transfer (ksi). */
  fci: number;
  /** Concrete unit weight (pcf), default 150. */
  wc?: number;
  lambda?: number;
  /** Resolved reinforcement layers (with steel objects and fse). */
  layers: SteelLayer[];
  /** Member length end-to-end (in). */
  L: number;
  /**
   * General member loads (spec §3.2). Self-weight is computed and added
   * automatically to the protected Dead case.
   */
  memberLoads?: EngineMemberLoad[];
  /** Support layout (in from end I); defaults to pin @ 0 + roller @ L. */
  supports?: BeamSupport[];
  /** Project load cases; defaults to the seeded catalog (§3.1). */
  loadCases?: LoadCase[];
  /** Project load combinations; defaults to the shipped set (§4.2). */
  loadCombos?: LoadCombo[];
  /**
   * LEGACY uniform service loads excluding self-weight (kip/in). Converted to
   * full-span uniform member loads on the seeded default cases when
   * `memberLoads` is not provided.
   */
  loads?: { dead?: number; superDead?: number; live?: number; wind?: number; seismic?: number };
  design?: {
    serviceClass?: 'U' | 'T';
    endRegion?: boolean;
    RH?: number;
    VS?: number;
    Av?: number;
    fyt?: number;
    stirrupSpacing?: number;
    deflectionLimits?: { live?: number; longTerm?: number };
    /** Factored torsional moment (kip-in); 0 (default) skips torsion design. */
    Tu?: number;
    /** Closed torsion-stirrup area, one leg, within s (in²). */
    At?: number;
    /** Longitudinal torsion steel provided, total around ph (in²). */
    Al?: number;
    /** Clear-ish cover to the stirrup centerline for Aoh/ph (in), default 1.75. */
    torsionCover?: number;
  };
  prestress?: {
    /** Initial strand stress before transfer (ksi). */
    fpi?: number;
    strandType?: StrandType;
    Eps?: number;
  };
  /** Cast-in-place composite topping (floor members), or omitted. */
  topping?: { width: number; thickness: number; fc: number };
}

/** Per-station demand model exposed for diagrams, the inspector, and the report. */
export interface MemberBeamResults {
  /** Stations (in); both sides of interior nodes so diagram steps survive. */
  x: number[];
  supports: Array<{ position: number; dx: boolean; dy: boolean; rz: boolean }>;
  /** Every project combination (strength + service), factored superpositions. */
  combos: ComboResult[];
  envelope: MemberDemandModel['envelope'];
  service: MemberDemandModel['service'];
  /** Governing span (max support-to-support distance, in). */
  governingSpan: number;
}

export interface MemberAnalysis {
  properties: {
    A: number;
    Ig: number;
    yCg: number;
    yt: number;
    yb: number;
    Sb: number;
    Ec: number;
    Eci: number;
    wSelf: number; // kip/in
    d: number;
    dp: number;
    bw: number;
  };
  demands: {
    Mg: number; // transfer self-weight moment at its extreme station (kip-in)
    Msustained: number;
    Mtotal: number;
    Mu: number; // envelope max positive factored moment (kip-in)
    /** Envelope max |negative| factored moment (kip-in, ≥ 0). */
    MuNeg: number;
    /** Station of Mu / MuNeg (in). */
    MuStation: number;
    MuNegStation: number;
    VuAtD: number; // factored shear at the governing shear station (kip)
    MuAtD: number; // concurrent factored moment there (kip-in, same combo)
    /** Governing shear station (in). */
    VuStation: number;
    Vmax: number; // envelope max |shear| anywhere (kip)
    combo: string; // combination governing Mu
    /** Combination governing the shear check. */
    shearCombo: string;
  };
  prestress: { Pi: number; Pe: number; e: number; hasStrands: boolean };
  flexure: BeamResult;
  /** Flipped-section run for negative bending (§5.5, D2a); present when min M < 0. */
  flexureNeg?: BeamResult;
  stresses?: ServiceStressResult;
  shear: ShearResult;
  torsion?: TorsionResult;
  camber: CamberResult;
  losses?: LossResult;
  composite?: {
    props: CompositeProps;
    stresses: CompositeStressResult;
    interface: InterfaceShearResult;
  };
  /** The solved per-case/per-combo/envelope model (diagrams & report). */
  beam: MemberBeamResults;
  checks: DesignCheck[];
  governing: { utilization: number; status: 'pass' | 'fail'; check?: DesignCheck };
}

/** Convert one engine member load to the solver's BeamLoad. */
function toBeamLoad(ld: EngineMemberLoad, L: number): ResolvedMemberLoad {
  const clamp = (v: number) => Math.min(L, Math.max(0, v));
  switch (ld.kind) {
    case 'uniform':
      return { caseId: ld.caseId, load: { kind: 'distributed', a: clamp(ld.xStart), b: clamp(ld.xEnd), w1: ld.w, w2: ld.w } };
    case 'tapered':
      return { caseId: ld.caseId, load: { kind: 'distributed', a: clamp(ld.xStart), b: clamp(ld.xEnd), w1: ld.wStart, w2: ld.wEnd } };
    case 'point':
      return { caseId: ld.caseId, load: { kind: 'point', a: clamp(ld.x), P: ld.P } };
    case 'moment':
      return { caseId: ld.caseId, load: { kind: 'moment', a: clamp(ld.x), M: ld.M } };
  }
}

/** Legacy per-category uniform scalars → full-span loads on the seeded cases. */
function legacyLoads(loads: NonNullable<AnalyzeMemberInput['loads']>, L: number): EngineMemberLoad[] {
  const out: EngineMemberLoad[] = [];
  const add = (w: number | undefined, caseId: string) => {
    if (w) out.push({ caseId, kind: 'uniform', w, xStart: 0, xEnd: L });
  };
  add(loads.dead, SEED_CASE_IDS.dead);
  add(loads.superDead, SEED_CASE_IDS.superDead);
  add(loads.live, SEED_CASE_IDS.live);
  add(loads.wind, SEED_CASE_IDS.wind);
  add(loads.seismic, SEED_CASE_IDS.seismic);
  return out;
}

/**
 * Mirror a section about mid-depth for the negative-bending (flipped) flexure
 * run (§5.5): the compression face becomes the current tension face.
 * Parametric types that stay parametric are flipped in place; flanged shapes
 * become the equivalent custom polygon.
 */
export function flipSection(section: Section): Section {
  const h = section.h ?? 0;
  switch (section.sectionType) {
    case 'rectangular':
      return { ...section };
    case 'hollowcore':
      return { ...section, voidCenterDepth: h - (section.voidCenterDepth ?? 0) };
    case 'sandwich': {
      const ht = section.ht ?? 0;
      const hg = section.hg ?? 0;
      const hb = h - ht - hg;
      return { ...section, bt: section.bb, ht: hb, hg, bb: section.bt };
    }
    default: {
      // tbeam / doubletee / custom / dxf → flipped polygon (none of these carry
      // `extra` rings in sectionToPolygon).
      const poly = sectionToPolygon(section);
      const flip = (ring: { x: number; y: number }[]) =>
        ring.map((p) => ({ x: p.x, y: h - p.y })).reverse();
      return {
        sectionType: 'custom',
        fc: section.fc,
        lambda: section.lambda,
        h,
        points: flip(poly.outer),
        holes: (poly.holes ?? []).map(flip),
      };
    }
  }
}

export function analyzeMember(input: AnalyzeMemberInput): MemberAnalysis {
  const { section, fci, wc = 150, lambda = 1, layers, L, design = {}, prestress = {} } = input;
  const fc = section.fc ?? 0;
  const h = section.h ?? 0;

  const props = grossSectionProperties(section);
  const { A, Ig, yCg, yb, Sb } = props;
  const yt = yCg; // centroid → top (compression) fiber
  const Ec = concreteModulus(fc);
  const Eci = concreteModulus(fci);

  // Self-weight (kip/in) = A[in²]·wc[pcf]/1728[in³/ft³]/1000.
  const wSelf = (A * wc) / 1728 / 1000;

  // ── The general beam model (spec §3/§5) ────────────────────────────────────
  const cases = input.loadCases ?? defaultLoadCases();
  const combos = input.loadCombos ?? defaultLoadCombos();
  const memberLoads = input.memberLoads ?? (input.loads ? legacyLoads(input.loads, L) : []);
  const supports: BeamSupport[] =
    input.supports ?? [
      { position: 0, dx: true, dy: true },
      { position: L, dy: true },
    ];

  const model = buildMemberDemandModel({
    L,
    E: Ec,
    I: Ig,
    supports,
    loads: memberLoads.map((ld) => toBeamLoad(ld, L)),
    selfWeight: wSelf,
    cases,
    combos,
  });
  const { x, envelope, service } = model;
  const comboName = new Map(model.combos.map((c) => [c.id, c.name]));

  // ── Stage/service moments at their governing stations ──────────────────────
  const MgExt = signedExtreme(x, service.Mg);
  const Mg = MgExt.value;
  const MtotExt = signedExtreme(x, service.Mtotal);
  const Mtotal = MtotExt.value;
  const Msustained = seriesAt(x, service.Msustained, MtotExt.x);

  // ── Strength envelope demands ───────────────────────────────────────────────
  const MuMax = maxWithStation(x, envelope.Mmax);
  const Mu = Math.max(0, MuMax.value);
  const MuMin = minWithStation(x, envelope.Mmin);
  const MuNeg = Math.max(0, -MuMin.value);
  const iMu = x.indexOf(MuMax.x);
  const governingComboId = iMu >= 0 ? envelope.MmaxCombo[iMu] : null;

  // Geometry depths.
  const d = layers.length ? Math.max(...layers.map((l) => l.depth)) : 0.9 * h;
  const strands = layers.filter((l) => l.fse > 0);
  const Pe = strands.reduce((s, l) => s + l.fse * l.area, 0);
  const fpi = prestress.fpi ?? 0;
  const Pi = fpi > 0 ? strands.reduce((s, l) => s + fpi * l.area, 0) : Pe;
  const yps = Pe > 0 ? strands.reduce((s, l) => s + l.fse * l.area * l.depth, 0) / Pe : yCg;
  const e = yps - yCg;
  const dp = strands.length ? yps : d;
  const hasStrands = strands.length > 0;
  const bw = section.bw ?? section.bf ?? 0;

  // ── Governing shear station (§5.3): support faces ± d and every station at
  // least d from the nearest support, each with the CONCURRENT Mu of the combo
  // governing |Vu| there. Utilization uses the same Vc rules as shearChecks.
  const supportXs = model.supports.filter((s) => s.dy).map((s) => s.position);
  const distToSupport = (xi: number) => Math.min(...supportXs.map((s) => Math.abs(xi - s)));
  const Vs = (design.stirrupSpacing ?? 0) > 0 ? ((design.Av ?? 0) * (design.fyt ?? 60) * d) / (design.stirrupSpacing ?? 1) : 0;
  const shearCandidates: number[] = [];
  for (const s of supportXs) {
    if (s - d >= -1e-9) shearCandidates.push(Math.max(0, s - d));
    if (s + d <= L + 1e-9) shearCandidates.push(Math.min(L, s + d));
  }
  for (const xi of x) if (distToSupport(xi) >= d - 1e-9) shearCandidates.push(xi);
  if (shearCandidates.length === 0) shearCandidates.push(Math.min(d, L / 2));
  let gov = { x: shearCandidates[0], Vu: 0, Mu: 0, util: -Infinity, comboId: null as string | null };
  for (const xi of shearCandidates) {
    const Vu = Math.abs(seriesAt(x, envelope.Vabs, xi));
    const Mu_c = Math.abs(seriesAt(x, envelope.VabsConcurrentM, xi));
    const Vc = concreteVc({ fc, lambda, bw, d, h, dp, Vu, Mu: Mu_c, prestressed: hasStrands });
    const phiVn = PHI_SHEAR * (Vc + Vs);
    const util = phiVn > 0 ? Vu / phiVn : Vu > 0 ? Infinity : 0;
    if (util > gov.util) {
      const iNear = x.findIndex((v) => Math.abs(v - xi) < 1e-6);
      gov = { x: xi, Vu, Mu: Mu_c, util, comboId: iNear >= 0 ? envelope.VabsCombo[iNear] : null };
    }
  }
  const VuAtD = gov.Vu;
  const MuAtD = gov.Mu;
  const Vmax = Math.max(...envelope.Vabs.map(Math.abs), 0);

  // ── Flexure (positive bending; §5.5 flipped run when the envelope goes −) ──
  const flexure = analyzeBeam({ ...section, Mu: Mu / 12 }, layers);
  let flexureNeg: BeamResult | undefined;
  if (MuNeg > 1e-6) {
    const flipped = flipSection(section);
    const flippedLayers = layers.map((l) => ({ ...l, depth: h - l.depth }));
    flexureNeg = analyzeBeam({ ...flipped, Mu: MuNeg / 12 }, flippedLayers);
  }

  // ── Transfer & service stresses (§24.5, prestressed only) — per station ────
  let stresses: ServiceStressResult | undefined;
  if (hasStrands) {
    stresses = serviceStressSpanChecks({
      props: { A, Ig, yt, yb },
      fc,
      fci,
      lambda,
      endRegion: design.endRegion,
      serviceClass: design.serviceClass,
      Pi,
      Pe,
      e,
      Mg,
      x,
      MsustainedStations: service.Msustained,
      MtotalStations: service.Mtotal,
    });
  }

  // ── Shear checks at the governing station ───────────────────────────────────
  const shear = shearChecks({
    fc,
    lambda,
    bw,
    d,
    h,
    dp,
    Vu: VuAtD,
    Mu: MuAtD,
    prestressed: hasStrands,
    Av: design.Av,
    fyt: design.fyt,
    s: design.stirrupSpacing,
  });

  // ── Torsion (ACI 318-19 §22.7), only when a factored torque is supplied ──────
  let torsion: TorsionResult | undefined;
  const Tu = design.Tu ?? 0;
  if (Tu > 0) {
    const outer = sectionToPolygon(section).outer;
    const { area: Acp, perimeter: pcp } = ringAreaPerimeter(outer);
    const cover = design.torsionCover ?? 1.75;
    const x1 = Math.max(bw - 2 * cover, 0);
    const y1 = Math.max(h - 2 * cover, 0);
    const Aoh = x1 * y1;
    const ph = 2 * (x1 + y1);
    torsion = torsionChecks({
      Tu,
      Vu: VuAtD,
      fc,
      lambda,
      bw,
      d,
      Acp: Acp || A,
      pcp,
      Aoh,
      ph,
      Vc: shear.Vc,
      fyt: design.fyt,
      Av: design.Av,
      At: design.At,
      s: design.stirrupSpacing,
      Al: design.Al,
      prestressed: hasStrands,
      fpc: A > 0 ? Pe / A : 0,
    });
  }

  // ── Camber / deflection — applied-load terms from the solver (§5.3) ────────
  const downMag = (series: number[]) => Math.max(0, -Math.min(...series));
  const camber = camberDeflection({
    Pi,
    e,
    L,
    Eci,
    Ec,
    Ig,
    wSelf,
    wSuperDead: 0,
    wLive: 0,
    limits: design.deflectionLimits,
    solverDeflectionsEc: {
      self: downMag(service.deflSelf),
      superDead: downMag(service.deflSuperDead),
      live: downMag(service.deflLive),
    },
    spanForLimits: model.governingSpan,
  });

  // ── Prestress losses (estimate, for reporting) ──────────────────────────────
  let losses: LossResult | undefined;
  if (hasStrands && fpi > 0) {
    const Aps = strands.reduce((s, l) => s + l.area, 0);
    const Msd = signedExtreme(x, service.Msustained.map((m, i) => m - service.Mg[i])).value;
    losses = prestressLosses({
      Eps: prestress.Eps ?? strands[0].steel.Es,
      Eci,
      Ec,
      fpu: strands[0].steel.fpu,
      fpi,
      strandType: prestress.strandType,
      A,
      I: Ig,
      e,
      Aps,
      Mg,
      Msd,
      VS: design.VS ?? 3.0,
      RH: design.RH ?? 70,
    });
  }

  // ── Composite cast-in-place topping (floor members) ─────────────────────────
  let composite: MemberAnalysis['composite'];
  if (input.topping) {
    const cprops = transformedComposite({ A, Ig, yCg, h }, input.topping, fc);
    // Stage moments at the governing total-service station: the bare precast
    // carries self-weight + wet topping (topping moment = self moment scaled by
    // wTopping/wSelf — both full-span uniforms on the same model); the
    // composite section carries the rest of the service moment.
    const wTopping = (input.topping.width * input.topping.thickness * wc) / 1728 / 1000;
    const MgAtTot = seriesAt(x, service.Mg, MtotExt.x);
    const Mprecast = MgAtTot * (1 + (wSelf > 0 ? wTopping / wSelf : 0));
    const Mcomposite = Mtotal - MgAtTot;
    const stressRes = compositeServiceStresses({
      precast: { A, Ig, yCg, h },
      composite: cprops,
      precastFc: fc,
      toppingFc: input.topping.fc,
      lambda,
      serviceClass: design.serviceClass,
      Pe,
      e,
      Mprecast,
      Mcomposite,
    });
    const iface = interfaceShearCheck({ Vu: Vmax, bv: bw, d: input.topping.thickness + d });
    composite = { props: cprops, stresses: stressRes, interface: iface };
  }

  // ── Aggregate checks ─────────────────────────────────────────────────────────
  const govComboLabel = governingComboId ? comboName.get(governingComboId) ?? governingComboId : '—';
  const flexureChecks: DesignCheck[] = [
    check({
      id: 'flexure-strength',
      label: 'Flexural strength φMn ≥ Mu',
      clause: 'ACI 318-19 §22.3 / §21.2.2',
      formula: `φMn ≥ Mu (envelope max M⁺; governs: ${govComboLabel} @ ${(MuMax.x / 12).toFixed(2)} ft)`,
      demand: Mu / 12,
      capacity: flexure.phiMnFt,
      unit: 'kip-ft',
    }),
    check({
      id: 'flexure-min-strength',
      label: 'Minimum flexural strength',
      clause: 'ACI 318-19 §9.6.1.3',
      formula: `φMn ≥ ${flexure.cracking.governs} (lesser of 1.2Mcr, 1.33Mu)`,
      demand: flexure.cracking.thresholdFt,
      capacity: flexure.phiMnFt,
      unit: 'kip-ft',
    }),
  ];
  if (flexureNeg) {
    const negComboId = envelope.MminCombo[x.indexOf(MuMin.x)] ?? null;
    const negCombo = negComboId ? comboName.get(negComboId) ?? negComboId : '—';
    flexureChecks.push(
      check({
        id: 'flexure-strength-neg',
        label: 'Flexural strength φMn⁻ ≥ |Mu⁻| (negative bending)',
        clause: 'ACI 318-19 §22.3 / §21.2.2',
        formula: `φMn⁻ (flipped section) ≥ |min M⁻| (governs: ${negCombo} @ ${(MuMin.x / 12).toFixed(2)} ft)`,
        demand: MuNeg / 12,
        capacity: flexureNeg.phiMnFt,
        unit: 'kip-ft',
      }),
    );
  }

  const checks: DesignCheck[] = [
    ...flexureChecks,
    ...(stresses?.checks ?? []),
    ...shear.checks,
    ...(torsion?.checks ?? []),
    ...camber.checks,
    ...(composite ? [...composite.stresses.checks, composite.interface.check] : []),
  ];

  let governingCheck: DesignCheck | undefined;
  let maxUtil = 0;
  for (const c of checks) {
    if (c.utilization > maxUtil) {
      maxUtil = c.utilization;
      governingCheck = c;
    }
  }
  const status: 'pass' | 'fail' = checks.every((c) => c.status === 'pass') ? 'pass' : 'fail';

  return {
    properties: { A, Ig, yCg, yt, yb, Sb, Ec, Eci, wSelf, d, dp, bw },
    demands: {
      Mg,
      Msustained,
      Mtotal,
      Mu,
      MuNeg,
      MuStation: MuMax.x,
      MuNegStation: MuMin.x,
      VuAtD,
      MuAtD,
      VuStation: gov.x,
      Vmax,
      combo: govComboLabel,
      shearCombo: gov.comboId ? comboName.get(gov.comboId) ?? gov.comboId : '—',
    },
    prestress: { Pi, Pe, e, hasStrands },
    flexure,
    flexureNeg,
    stresses,
    shear,
    torsion,
    camber,
    losses,
    composite,
    beam: {
      x,
      supports: model.supports,
      combos: model.combos,
      envelope,
      service,
      governingSpan: model.governingSpan,
    },
    checks,
    governing: { utilization: maxUtil, status, check: governingCheck },
  };
}

export { SELF_CASE_ID };
