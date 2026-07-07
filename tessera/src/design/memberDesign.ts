/**
 * Phase 1 member-design model.
 *
 * A flat, UI- and persistence-friendly description of a single beam member,
 * validated by zod and stored in the project (so it round-trips through `.tsr`).
 * `designToInput` maps it into the engine's `AnalyzeMemberInput`.
 *
 * Display units here are engineer-friendly (span in ft, loads in kip/ft); the
 * mapper converts to the engine's internal kip/in. Geometry is in inches.
 *
 * NOTE: the richer `members[]` domain model (schema/domain.ts) is the target for
 * multi-member project management in Phase 2; this flat model is the Phase-1
 * single-member vehicle and will be reconciled with it then.
 */
import { z } from 'zod';
import steelPresets from '../engine/steelPresets';
import { sizeLabel } from './reinfSizes';
import { beamStabilityError } from '../engine/beamModel';
import type { PowerFormulaSteel, Section, SteelLayer } from '../engine/types';
import type { AnalyzeMemberInput, EngineMemberLoad } from '../engine/analyzeMember';
import type { StrandType } from '../engine/designChecks/prestressLosses';
import type { LoadCase, LoadCombo } from '../schema/loads';

export const ReinfRowSchema = z.object({
  id: z.string(),
  gradeId: z.string().default('grade270'),
  /**
   * Legacy lumped steel area (in²). Still authoritative when `unitArea` is
   * absent (pre-qty rows); superseded by `qty × unitArea` when present.
   */
  area: z.number().nonnegative().default(0),
  /** Number of strands/bars in the layer. */
  qty: z.number().int().min(1).default(1),
  /** Area of ONE strand/bar (in²); absent on legacy lumped rows. */
  unitArea: z.number().positive().optional(),
  /** Catalog size id (see design/reinfSizes); absent for custom/legacy rows. */
  sizeId: z.string().optional(),
  /** Depth from the top (compression) fiber (in). */
  depth: z.number().nonnegative().default(0),
  /** Horizontal position (in) — used for biaxial analysis. */
  x: z.number().optional(),
  /** Effective prestress (ksi); 0 for mild steel. */
  fse: z.number().nonnegative().default(0),
  kind: z.enum(['mild', 'strand']).default('mild'),
});

export type ReinfRow = z.infer<typeof ReinfRowSchema>;

/**
 * Effective steel area of a reinforcement row (in²): `qty × unitArea` when the
 * row carries per-unit data, otherwise the legacy lumped `area` (spec §2.1).
 */
export function reinfRowArea(r: Pick<ReinfRow, 'area' | 'qty' | 'unitArea'>): number {
  return r.unitArea != null ? (r.qty ?? 1) * r.unitArea : r.area;
}

const PointSchema = z.object({ x: z.number(), y: z.number() });

/**
 * One member load (spec §3.2), discriminated on `kind`. UI/schema units:
 * `w` in klf, `P` in kip, `M` in kip-ft, positions in ft from end I.
 * Signs: gravity-positive for w/P (downward); CCW-positive for M. Magnitudes
 * may be negative (uplift). `caseId` is required and references a project
 * load case (§3.1). A full-span uniform is xStart = 0, xEnd = L.
 */
export const MemberLoadSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string(),
    caseId: z.string(),
    kind: z.literal('uniform'),
    w: z.number(),
    xStart: z.number().nonnegative(),
    xEnd: z.number().nonnegative(),
  }),
  z.object({
    id: z.string(),
    caseId: z.string(),
    kind: z.literal('tapered'),
    wStart: z.number(),
    wEnd: z.number(),
    xStart: z.number().nonnegative(),
    xEnd: z.number().nonnegative(),
  }),
  z.object({
    id: z.string(),
    caseId: z.string(),
    kind: z.literal('point'),
    P: z.number(),
    x: z.number().nonnegative(),
  }),
  z.object({
    id: z.string(),
    caseId: z.string(),
    kind: z.literal('moment'),
    M: z.number(),
    x: z.number().nonnegative(),
  }),
]);
export type MemberLoad = z.infer<typeof MemberLoadSchema>;

/**
 * One support (spec §3.3): position in ft from end I; per-DOF fixity
 * (true = restrained). Field names align with schema/domain.ts for the future
 * reconciliation. Pin = dx+dy, roller = dy, fixed = dx+dy+rz.
 */
export const SupportSchema = z.object({
  id: z.string(),
  position: z.number().nonnegative(),
  dx: z.boolean().default(false),
  dy: z.boolean().default(true),
  rz: z.boolean().default(false),
});
export type Support = z.infer<typeof SupportSchema>;

/** Default simple-span support layout: pin at 0, roller at L (ft). */
export function defaultSupports(L: number): Support[] {
  return [
    { id: 'sup-a', position: 0, dx: true, dy: true, rz: false },
    { id: 'sup-b', position: L, dx: false, dy: true, rz: false },
  ];
}

/**
 * Adjust loads & supports when the member length changes: anything anchored at
 * the old end L follows the new end (full-span loads stay full-span, the end
 * support stays at the end); everything else is clamped into the new span.
 */
export function remapDesignSpan(
  d: Pick<MemberDesignInput, 'L' | 'loads' | 'supports'>,
  newL: number,
): Pick<MemberDesignInput, 'loads' | 'supports'> {
  const oldL = d.L;
  const atEnd = (p: number) => Math.abs(p - oldL) < 1e-9;
  const clamp = (p: number) => Math.min(newL, Math.max(0, p));
  return {
    loads: d.loads.map((ld) => {
      if (ld.kind === 'uniform' || ld.kind === 'tapered') {
        const xEnd = atEnd(ld.xEnd) ? newL : clamp(ld.xEnd);
        return { ...ld, xStart: Math.min(clamp(ld.xStart), xEnd), xEnd };
      }
      return { ...ld, x: atEnd(ld.x) ? newL : clamp(ld.x) };
    }),
    supports: d.supports.map((s) => ({ ...s, position: atEnd(s.position) ? newL : clamp(s.position) })),
  };
}

/**
 * Validate a member's loads & supports against its span (spec §3.2/§3.3).
 * Returns human-readable messages keyed for inline display; empty = valid.
 */
export function memberModelErrors(d: Pick<MemberDesignInput, 'L' | 'loads' | 'supports'>): {
  loads: Map<string, string>;
  supports: Map<string, string>;
  stability: string | null;
} {
  const loads = new Map<string, string>();
  const supports = new Map<string, string>();
  for (const ld of d.loads) {
    if (ld.kind === 'uniform' || ld.kind === 'tapered') {
      if (!(ld.xStart >= 0) || !(ld.xEnd <= d.L) || !(ld.xStart < ld.xEnd)) {
        loads.set(ld.id, `Needs 0 ≤ start < end ≤ ${d.L} ft.`);
      }
    } else if (!(ld.x >= 0) || !(ld.x <= d.L)) {
      loads.set(ld.id, `Position must be within 0 to ${d.L} ft.`);
    }
  }
  for (const s of d.supports) {
    if (!(s.position >= 0) || !(s.position <= d.L)) {
      supports.set(s.id, `Position must be within 0 to ${d.L} ft.`);
    }
  }
  const stability = beamStabilityError(
    d.supports.map((s) => ({ position: s.position * 12, dx: s.dx, dy: s.dy, rz: s.rz })),
    d.L * 12,
  );
  return { loads, supports, stability };
}

export const MemberDesignSchema = z.object({
  name: z.string().default('Beam 1'),
  /** Member type. 'column'/'wall' enable the P-M interaction check. */
  memberType: z.enum(['beam', 'column', 'wall']).default('beam'),
  /** Factored axial demand for a column/wall (kip, compression +). */
  axialPu: z.number().default(0),
  /** Column transverse confinement (affects the φPn,max cap). */
  tie: z.enum(['tied', 'spiral']).default('tied'),
  /** Wall handling: impact/suction multiplier on self-weight at stripping. */
  handlingImpact: z.number().positive().default(1.5),
  sectionType: z.enum(['rectangular', 'tbeam', 'doubletee', 'hollowcore', 'sandwich', 'custom', 'dxf']).default('rectangular'),
  // Geometry (in)
  b: z.number().positive().default(12), // width (rect) / web width (tee)
  h: z.number().positive().default(28),
  bf: z.number().positive().default(36), // flange width (tee / double-tee / hollowcore)
  hf: z.number().positive().default(4), // flange thickness (tee / double-tee)
  // Double-tee
  numStems: z.number().int().positive().default(2),
  stemWidth: z.number().positive().default(4.75),
  // Hollowcore
  numVoids: z.number().int().nonnegative().default(6),
  voidDiameter: z.number().positive().default(6),
  voidCenterDepth: z.number().positive().default(4),
  // Sandwich wall panel (two concrete wythes + insulation gap)
  bt: z.number().positive().default(48), // top wythe width
  ht: z.number().positive().default(3), // top wythe thickness
  hg: z.number().positive().default(2), // gap (insulation) thickness
  bb: z.number().positive().default(48), // bottom wythe width
  // Composite cast-in-place topping (floor members)
  hasTopping: z.boolean().default(false),
  toppingWidth: z.number().positive().default(48),
  toppingThickness: z.number().positive().default(2),
  toppingFc: z.number().positive().default(4),
  // Custom polygon (sectionType === 'custom')
  points: z.array(PointSchema).optional(),
  holes: z.array(z.array(PointSchema)).optional(),
  /** Run the biaxial φMx–φMy interaction analysis (uses per-layer x). */
  biaxial: z.boolean().default(false),
  // Materials
  fc: z.number().positive().default(6),
  fci: z.number().positive().default(4.2),
  wc: z.number().positive().default(150),
  lambda: z.number().positive().default(1),
  // Span (ft)
  L: z.number().positive().default(30),
  // Member loads (§3.2) — self-weight is computed and NOT stored here. The
  // defaults mirror the pre-v5 seed (0.3 klf superimposed dead + 0.5 klf live,
  // full span) so the default member's demands are unchanged.
  loads: z.array(MemberLoadSchema).default([
    { id: 'ld-sdl', caseId: 'lc-sdl', kind: 'uniform', w: 0.3, xStart: 0, xEnd: 30 },
    { id: 'ld-live', caseId: 'lc-live', kind: 'uniform', w: 0.5, xStart: 0, xEnd: 30 },
  ]),
  // Supports (§3.3) — default simple span: pin at 0, roller at L.
  supports: z.array(SupportSchema).default([
    { id: 'sup-a', position: 0, dx: true, dy: true, rz: false },
    { id: 'sup-b', position: 30, dx: false, dy: true, rz: false },
  ]),
  // Reinforcement
  // Default: an explicitly labeled strand group — 10 × 1/2″ (0.153 in² each),
  // numerically identical to the legacy lumped 1.53 in² (spec §2.3 / §10-D5).
  layers: z
    .array(ReinfRowSchema)
    .default([
      {
        id: 'r1',
        gradeId: 'grade270',
        area: 1.53,
        qty: 10,
        unitArea: 0.153,
        sizeId: 'strand-1/2',
        depth: 25,
        fse: 175,
        kind: 'strand',
      },
    ]),
  // Design parameters
  serviceClass: z.enum(['U', 'T']).default('U'),
  Av: z.number().nonnegative().default(0.22),
  fyt: z.number().positive().default(60),
  stirrupSpacing: z.number().positive().default(12),
  // Torsion (ACI 318-19 §22.7); Tu = 0 skips torsion design.
  Tu: z.number().nonnegative().default(0), // factored torsion (kip-ft)
  At: z.number().nonnegative().default(0), // closed torsion stirrup, one leg (in²)
  Al: z.number().nonnegative().default(0), // longitudinal torsion steel, total (in²)
  torsionCover: z.number().positive().default(1.75), // to stirrup centerline (in)
  RH: z.number().min(0).max(100).default(70),
  VS: z.number().positive().default(3),
  fpi: z.number().nonnegative().default(189),
  strandType: z.enum(['270LR', '250LR', '270SR', '250SR']).default('270LR'),
  endRegion: z.boolean().default(false),
});

export type MemberDesignInput = z.infer<typeof MemberDesignSchema>;

/** A fully-populated default design (a prestressed beam that exercises all checks). */
export function defaultMemberDesign(): MemberDesignInput {
  return MemberDesignSchema.parse({});
}

/**
 * Human-readable makeup of a reinforcement row, e.g. '10 × 1/2″' or
 * '10 × 0.153 in²'; null for a legacy lumped row with no per-unit data
 * (callers fall back to showing the area, spec §2.2).
 */
export function reinfRowMakeup(r: ReinfRow): string | null {
  const label = sizeLabel(r);
  return label ? `${r.qty} × ${label}` : null;
}

/**
 * Summary of the effective-prestress makeup across all strand rows, for the
 * Flexure card and report (spec §2.2). Returns null when there are no strands.
 */
export function strandGroupSummary(layers: ReinfRow[]): {
  /** e.g. '10 × 1/2″ @ fse 175 ksi' or 'Aps 1.53 in² @ fse 175 ksi' (legacy). */
  desc: string;
  /** Total strand count, when every strand row carries per-unit data. */
  qty: number | null;
  /** Total strand area Aps (in²). */
  aps: number;
} | null {
  const strands = layers.filter((r) => r.kind === 'strand' && reinfRowArea(r) > 0);
  if (strands.length === 0) return null;
  const aps = strands.reduce((s, r) => s + reinfRowArea(r), 0);
  const allCounted = strands.every((r) => r.unitArea != null);
  const qty = allCounted ? strands.reduce((s, r) => s + r.qty, 0) : null;
  const desc = strands
    .map((r) => {
      const makeup = reinfRowMakeup(r) ?? `Aps ${reinfRowArea(r).toFixed(2)} in²`;
      return `${makeup} @ fse ${r.fse} ksi`;
    })
    .join(' + ');
  return { desc, qty, aps };
}

/** Resolve a steel grade id to its power-formula parameters (falls back to Gr 60). */
export function gradeById(id: string): PowerFormulaSteel {
  return steelPresets.find((p) => p.id === id) ?? steelPresets[0];
}

/** Grades available for the reinforcement editor. */
export const gradeOptions = steelPresets.map((p) => ({ id: p.id, name: p.name, category: p.category }));

/**
 * The geometry subset of a member design — the section shape the engine builds a
 * `Section` from, separated from the member's materials/reinforcement/loads.
 * This is the seam for normalizing sections into a shared catalog: today it is
 * extracted 1:1 from the flat design (`memberSectionOf`); later it can come from
 * a referenced project section without changing `engineSectionFrom`.
 */
export interface MemberSection {
  sectionType: MemberDesignInput['sectionType'];
  b: number;
  h: number;
  bf: number;
  hf: number;
  numStems: number;
  stemWidth: number;
  numVoids: number;
  voidDiameter: number;
  voidCenterDepth: number;
  bt: number;
  ht: number;
  hg: number;
  bb: number;
  points?: { x: number; y: number }[];
  holes?: { x: number; y: number }[][];
}

/**
 * Zod schema for a persisted member section — the shape stored in the project's
 * reusable section library (`.tsr`). Mirrors the `MemberSection` interface; the
 * geometry keys of a design, without its materials/reinforcement/loads.
 */
export const MemberSectionSchema = z.object({
  sectionType: z.enum(['rectangular', 'tbeam', 'doubletee', 'hollowcore', 'sandwich', 'custom', 'dxf']),
  b: z.number(),
  h: z.number(),
  bf: z.number(),
  hf: z.number(),
  numStems: z.number(),
  stemWidth: z.number(),
  numVoids: z.number(),
  voidDiameter: z.number(),
  voidCenterDepth: z.number(),
  bt: z.number(),
  ht: z.number(),
  hg: z.number(),
  bb: z.number(),
  points: z.array(PointSchema).optional(),
  holes: z.array(z.array(PointSchema)).optional(),
});

/** Extract the section geometry from a flat member design. */
export function memberSectionOf(d: MemberDesignInput): MemberSection {
  return {
    sectionType: d.sectionType,
    b: d.b,
    h: d.h,
    bf: d.bf,
    hf: d.hf,
    numStems: d.numStems,
    stemWidth: d.stemWidth,
    numVoids: d.numVoids,
    voidDiameter: d.voidDiameter,
    voidCenterDepth: d.voidCenterDepth,
    bt: d.bt,
    ht: d.ht,
    hg: d.hg,
    bb: d.bb,
    points: d.points,
    holes: d.holes,
  };
}

/** Build the engine `Section` from a member section + its concrete material params. */
export function engineSectionFrom(s: MemberSection, mat: { fc: number; lambda: number }): Section {
  const base = { fc: mat.fc, h: s.h, lambda: mat.lambda };
  switch (s.sectionType) {
    case 'custom':
    case 'dxf': {
      const points = s.points ?? [];
      const h = points.length ? Math.max(...points.map((p) => p.y)) : s.h;
      return { sectionType: s.sectionType, fc: mat.fc, lambda: mat.lambda, h, points, holes: s.holes ?? [] };
    }
    case 'tbeam':
      return { ...base, sectionType: 'tbeam', bw: s.b, bf: s.bf, hf: s.hf };
    case 'doubletee':
      return { ...base, sectionType: 'doubletee', bf: s.bf, hf: s.hf, numStems: s.numStems, stemWidth: s.stemWidth, bw: s.numStems * s.stemWidth };
    case 'hollowcore':
      return { ...base, sectionType: 'hollowcore', bf: s.bf, numVoids: s.numVoids, voidDiameter: s.voidDiameter, voidCenterDepth: s.voidCenterDepth, bw: s.bf };
    case 'sandwich':
      return { ...base, sectionType: 'sandwich', bt: s.bt, ht: s.ht, hg: s.hg, bb: s.bb, bw: Math.max(s.bt, s.bb) };
    default:
      return { ...base, sectionType: 'rectangular', bw: s.b, bf: s.b, hf: s.h };
  }
}

/** Build the engine section from the design model (parametric or custom polygon). */
export function buildEngineSection(d: MemberDesignInput): Section {
  return engineSectionFrom(memberSectionOf(d), { fc: d.fc, lambda: d.lambda });
}

/** Topping spec for composite floor members, or null when none. */
export function toppingOf(d: MemberDesignInput): { width: number; thickness: number; fc: number } | null {
  return d.hasTopping ? { width: d.toppingWidth, thickness: d.toppingThickness, fc: d.toppingFc } : null;
}

/** Horizontal center of a member section (default x for reinforcement). */
export function sectionCenterXOf(s: MemberSection): number {
  if ((s.sectionType === 'custom' || s.sectionType === 'dxf') && s.points && s.points.length) {
    const xs = s.points.map((p) => p.x);
    return (Math.min(...xs) + Math.max(...xs)) / 2;
  }
  if (s.sectionType === 'tbeam' || s.sectionType === 'doubletee' || s.sectionType === 'hollowcore') return s.bf / 2;
  if (s.sectionType === 'sandwich') return Math.max(s.bt, s.bb) / 2;
  return s.b / 2;
}

/** Horizontal center of the section (default x for reinforcement). */
export function sectionCenterX(d: MemberDesignInput): number {
  return sectionCenterXOf(memberSectionOf(d));
}

/** UI/schema units (klf, kip, kip-ft, ft) → engine units (kip/in, kip, kip-in, in). */
export function loadToEngine(ld: MemberLoad): EngineMemberLoad {
  switch (ld.kind) {
    case 'uniform':
      return { caseId: ld.caseId, kind: 'uniform', w: ld.w / 12, xStart: ld.xStart * 12, xEnd: ld.xEnd * 12 };
    case 'tapered':
      return {
        caseId: ld.caseId,
        kind: 'tapered',
        wStart: ld.wStart / 12,
        wEnd: ld.wEnd / 12,
        xStart: ld.xStart * 12,
        xEnd: ld.xEnd * 12,
      };
    case 'point':
      return { caseId: ld.caseId, kind: 'point', P: ld.P, x: ld.x * 12 };
    case 'moment':
      return { caseId: ld.caseId, kind: 'moment', M: ld.M * 12, x: ld.x * 12 };
  }
}

/**
 * Map the flat design model into the engine's member-analysis input.
 * `ctx` supplies the project-level load cases & combinations; when omitted the
 * engine falls back to the seeded defaults (§3.1/§4.2).
 */
export function designToInput(
  d: MemberDesignInput,
  ctx?: { cases?: LoadCase[]; combos?: LoadCombo[] },
): AnalyzeMemberInput {
  const section = buildEngineSection(d);
  const centerX = sectionCenterX(d);
  const layers: SteelLayer[] = d.layers.map((r) => ({
    area: reinfRowArea(r),
    depth: r.depth,
    x: r.x ?? centerX,
    fse: r.kind === 'strand' ? r.fse : 0,
    steel: gradeById(r.gradeId),
  }));
  return {
    section,
    fci: d.fci,
    wc: d.wc,
    lambda: d.lambda,
    layers,
    L: d.L * 12, // ft → in
    memberLoads: d.loads.map(loadToEngine),
    supports: d.supports.map((s) => ({ position: s.position * 12, dx: s.dx, dy: s.dy, rz: s.rz })),
    loadCases: ctx?.cases?.length ? ctx.cases : undefined,
    loadCombos: ctx?.combos?.length ? ctx.combos : undefined,
    topping: toppingOf(d) ?? undefined,
    design: {
      serviceClass: d.serviceClass,
      endRegion: d.endRegion,
      RH: d.RH,
      VS: d.VS,
      Av: d.Av,
      fyt: d.fyt,
      stirrupSpacing: d.stirrupSpacing,
      Tu: d.Tu * 12, // kip-ft → kip-in
      At: d.At,
      Al: d.Al,
      torsionCover: d.torsionCover,
    },
    prestress: { fpi: d.fpi, strandType: d.strandType as StrandType },
  };
}
