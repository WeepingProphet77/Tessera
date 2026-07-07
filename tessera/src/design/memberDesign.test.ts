import { describe, it, expect } from 'vitest';
import {
  buildEngineSection,
  defaultMemberDesign,
  designToInput,
  engineSectionFrom,
  memberSectionOf,
  MemberDesignSchema,
  sectionCenterX,
  sectionCenterXOf,
} from './memberDesign';
import { analyzeMember } from '../engine/analyzeMember';

describe('memberDesign', () => {
  it('default design is schema-valid with at least one layer', () => {
    const d = defaultMemberDesign();
    expect(MemberDesignSchema.safeParse(d).success).toBe(true);
    expect(d.layers.length).toBeGreaterThan(0);
  });

  it('default design analyzes cleanly (what the workspace renders on load)', () => {
    const res = analyzeMember(designToInput(defaultMemberDesign()));
    expect(res.flexure.converged).toBe(true);
    expect(res.flexure.phiMnFt).toBeGreaterThan(0);
    expect(Number.isFinite(res.governing.utilization)).toBe(true);
    expect(res.checks.length).toBeGreaterThan(4);
    // default is prestressed → stresses + losses present
    expect(res.prestress.hasStrands).toBe(true);
    expect(res.stresses).toBeDefined();
    expect(res.losses?.fse).toBeGreaterThan(0);
  });

  it('converts display units (ft span, klf loads) to engine units (in, kip/in)', () => {
    const input = designToInput({
      ...defaultMemberDesign(),
      L: 30,
      loads: [{ id: 'l1', caseId: 'lc-sdl', kind: 'uniform', w: 1.2, xStart: 0, xEnd: 30 }],
    });
    expect(input.L).toBe(360); // 30 ft → in
    const ld = input.memberLoads![0];
    expect(ld.kind).toBe('uniform');
    if (ld.kind === 'uniform') {
      expect(ld.w).toBeCloseTo(0.1, 9); // 1.2 klf → kip/in
      expect(ld.xEnd).toBe(360); // ft → in
    }
    // supports ft → in
    expect(input.supports![1].position).toBe(360);
  });

  it('rectangular maps flange to full depth (rectangular behavior)', () => {
    const input = designToInput({ ...defaultMemberDesign(), sectionType: 'rectangular', b: 14, h: 30 });
    expect(input.section.bf).toBe(14);
    expect(input.section.bw).toBe(14);
    expect(input.section.hf).toBe(30);
  });

  it('maps point and moment loads (kip, kip-ft → kip, kip-in; ft → in)', () => {
    const input = designToInput({
      ...defaultMemberDesign(),
      loads: [
        { id: 'p1', caseId: 'lc-live', kind: 'point', P: 10, x: 15 },
        { id: 'm1', caseId: 'lc-live', kind: 'moment', M: 20, x: 10 },
      ],
    });
    const [p, m] = input.memberLoads!;
    expect(p).toMatchObject({ kind: 'point', P: 10, x: 180 });
    expect(m).toMatchObject({ kind: 'moment', M: 240, x: 120 });
  });

  it('a dominant wind load selects a wind combination and raises Mu', () => {
    const mk = (windKlf: number) => ({
      ...defaultMemberDesign(),
      loads: [
        { id: 'l1', caseId: 'lc-sdl', kind: 'uniform' as const, w: 0.1, xStart: 0, xEnd: 30 },
        { id: 'l2', caseId: 'lc-live', kind: 'uniform' as const, w: 0.1, xStart: 0, xEnd: 30 },
        ...(windKlf ? [{ id: 'l3', caseId: 'lc-wind', kind: 'uniform' as const, w: windKlf, xStart: 0, xEnd: 30 }] : []),
      ],
    });
    const calm = analyzeMember(designToInput(mk(0)));
    const windy = analyzeMember(designToInput(mk(5)));
    expect(windy.demands.Mu).toBeGreaterThan(calm.demands.Mu);
    expect(windy.demands.combo).toContain('U4'); // 1.2D + 1.0W + 1.0L (§5.3.1(d))
  });
});

// Sections reconciliation, step 1: the geometry is extracted into a MemberSection
// seam (memberSectionOf → engineSectionFrom). These golden tests lock the mapping
// so later steps (a shared sections[] catalog) can't silently change behavior.
describe('member section extraction seam', () => {
  const TYPES = ['rectangular', 'tbeam', 'doubletee', 'hollowcore', 'sandwich', 'custom', 'dxf'] as const;
  const poly = [
    { x: 0, y: 0 },
    { x: 12, y: 0 },
    { x: 12, y: 24 },
    { x: 0, y: 24 },
  ];

  it('engineSectionFrom(memberSectionOf(d)) equals buildEngineSection(d) for every section type', () => {
    for (const t of TYPES) {
      const d = {
        ...defaultMemberDesign(),
        sectionType: t,
        points: t === 'custom' || t === 'dxf' ? poly : undefined,
      };
      expect(engineSectionFrom(memberSectionOf(d), { fc: d.fc, lambda: d.lambda })).toEqual(buildEngineSection(d));
      expect(sectionCenterXOf(memberSectionOf(d))).toBe(sectionCenterX(d));
    }
  });

  it('locks the engine Section mapping per type (golden)', () => {
    const base = defaultMemberDesign();
    expect(buildEngineSection({ ...base, sectionType: 'rectangular', b: 14, h: 30 })).toMatchObject({ sectionType: 'rectangular', bw: 14, bf: 14, hf: 30, h: 30 });
    expect(buildEngineSection({ ...base, sectionType: 'tbeam', b: 8, bf: 36, hf: 4, h: 28 })).toMatchObject({ sectionType: 'tbeam', bw: 8, bf: 36, hf: 4, h: 28 });
    expect(buildEngineSection({ ...base, sectionType: 'doubletee', bf: 96, hf: 4, numStems: 2, stemWidth: 4.75, h: 24 })).toMatchObject({ sectionType: 'doubletee', bf: 96, hf: 4, numStems: 2, stemWidth: 4.75, bw: 9.5, h: 24 });
    expect(buildEngineSection({ ...base, sectionType: 'hollowcore', bf: 48, numVoids: 6, voidDiameter: 6, voidCenterDepth: 4, h: 8 })).toMatchObject({ sectionType: 'hollowcore', bf: 48, numVoids: 6, voidDiameter: 6, voidCenterDepth: 4, bw: 48, h: 8 });
    expect(buildEngineSection({ ...base, sectionType: 'sandwich', bt: 48, ht: 3, hg: 2, bb: 48, h: 8 })).toMatchObject({ sectionType: 'sandwich', bt: 48, ht: 3, hg: 2, bb: 48, bw: 48, h: 8 });
    expect(buildEngineSection({ ...base, sectionType: 'custom', points: poly })).toMatchObject({ sectionType: 'custom', h: 24, points: poly, holes: [] });
  });
});

// Spec §2 — strand/bar counts: effective layer area = qty × unitArea, with the
// legacy lumped `area` still honored, and the default seed relabeled 10 × 1/2″
// without drifting any numbers.
describe('reinforcement qty × unitArea (spec §2)', () => {
  it('reinfRowArea resolves qty × unitArea, falling back to lumped area', async () => {
    const { reinfRowArea } = await import('./memberDesign');
    expect(reinfRowArea({ area: 0, qty: 10, unitArea: 0.153 })).toBeCloseTo(1.53, 9);
    expect(reinfRowArea({ area: 1.53, qty: 1, unitArea: undefined })).toBe(1.53);
  });

  it('default seed is 10 × 1/2″ strands, numerically identical to the legacy 1.53 in²', () => {
    const d = defaultMemberDesign();
    const strand = d.layers[0];
    expect(strand.qty).toBe(10);
    expect(strand.unitArea).toBe(0.153);
    expect(strand.sizeId).toBe('strand-1/2');
    const input = designToInput(d);
    expect(input.layers[0].area).toBeCloseTo(1.53, 9);
    // Pe display: 10 × 0.153 × 175 = 267.75 → "267.8 kip" total, ~26.8 kip/strand.
    const res = analyzeMember(input);
    expect(res.prestress.Pe).toBeCloseTo(267.75, 6);
  });

  it('strandGroupSummary describes the group and total Aps', async () => {
    const { strandGroupSummary } = await import('./memberDesign');
    const s = strandGroupSummary(defaultMemberDesign().layers);
    expect(s).not.toBeNull();
    expect(s!.qty).toBe(10);
    expect(s!.aps).toBeCloseTo(1.53, 9);
    expect(s!.desc).toContain('10 × 1/2″');
    expect(s!.desc).toContain('fse 175');
    // Legacy lumped row → no qty, Aps-based description.
    const legacy = strandGroupSummary([
      { id: 'r1', gradeId: 'grade270', area: 1.53, qty: 1, depth: 25, fse: 175, kind: 'strand' },
    ]);
    expect(legacy!.qty).toBeNull();
    expect(legacy!.desc).toContain('Aps 1.53 in²');
  });
});
