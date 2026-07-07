/**
 * Parity oracle (spec §5.1/§5.4): the pure-TS direct-stiffness solver
 * (engine/beamModel) vs. the OpenSees WASM engine on the same general member
 * models — multi-span, partial trapezoid, point + applied moment, and
 * overhang. Skips when the local WASM artifact isn't built (CI builds it).
 *
 * The Eigen ORACLE is deliberately excluded: it silently drops element
 * point/partial loads (`modelRequiresFullLoadSupport`), so using it on these
 * models would be a silent wrong answer (spec §5.4, option a).
 */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDirectFeaEngine, type FeaEngine, type FeaModuleFactory } from './FeaEngine';
import { buildMemberModel, type MemberModelParams } from './feaBuilders';
import { normalizeFeaModel, modelRequiresFullLoadSupport } from './feaModel';
import { assembleBeamDiagram, interpolateDiagram, summarizeReactions } from './feaDiagrams';
import { createBeamModel, solveBeamCase, type BeamLoad } from '@/engine/beamModel';

const mjsPath = (base: string) => fileURLToPath(new URL(`../../public/fea/${base}.mjs`, import.meta.url));
const wasmPath = (base: string) => fileURLToPath(new URL(`../../public/fea/${base}.wasm`, import.meta.url));
const isBuilt = (base: string) => existsSync(mjsPath(base)) && existsSync(wasmPath(base));

function makeEngine(base: string): FeaEngine {
  return createDirectFeaEngine(
    async () => {
      const mod = (await import(/* @vite-ignore */ pathToFileURL(mjsPath(base)).href)) as {
        default: FeaModuleFactory;
      };
      return mod.default;
    },
    { locateFile: () => wasmPath(base) },
  );
}

const E = 4696;
const A = 336;
const I = 21952;
const L = 360;

interface Case {
  name: string;
  params: MemberModelParams;
  tsLoads: BeamLoad[];
  /** Stations (in) at which V/M/Δ parity is asserted. */
  probes: number[];
}

const CASES: Case[] = [
  {
    name: 'two-span continuous under uniform load',
    params: {
      length: L,
      E,
      A,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: 180, dy: true },
        { position: 360, dy: true },
      ],
      loads: [{ kind: 'uniform', w: 0.05, xStart: 0, xEnd: L }],
      segments: 24,
    },
    tsLoads: [{ kind: 'distributed', a: 0, b: L, w1: 0.05, w2: 0.05 }],
    probes: [45, 90, 180, 270],
  },
  {
    name: 'partial trapezoid on a simple span',
    params: {
      length: L,
      E,
      A,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: 360, dy: true },
      ],
      loads: [{ kind: 'tapered', wStart: 0.02, wEnd: 0.08, xStart: 60, xEnd: 240 }],
      segments: 24,
    },
    tsLoads: [{ kind: 'distributed', a: 60, b: 240, w1: 0.02, w2: 0.08 }],
    probes: [60, 120, 180, 240, 300],
  },
  {
    name: 'point load + applied moment',
    params: {
      length: L,
      E,
      A,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: 360, dy: true },
      ],
      loads: [
        { kind: 'point', P: 12, x: 120 },
        { kind: 'moment', M: 500, x: 240 },
      ],
      segments: 24,
    },
    tsLoads: [
      { kind: 'point', a: 120, P: 12 },
      { kind: 'moment', a: 240, M: 500 },
    ],
    probes: [60, 119, 121, 180, 239, 241, 300],
  },
  {
    name: 'overhang (supports inset from the right end)',
    params: {
      length: L,
      E,
      A,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: 300, dy: true },
      ],
      loads: [{ kind: 'uniform', w: 0.05, xStart: 0, xEnd: L }],
      segments: 24,
    },
    tsLoads: [{ kind: 'distributed', a: 0, b: L, w1: 0.05, w2: 0.05 }],
    probes: [150, 300, 330, 359],
  },
];

const near = (a: number, b: number, relTol: number, absTol: number) =>
  Math.abs(a - b) <= Math.max(absTol, relTol * Math.abs(b));

describe.skipIf(!isBuilt('feaEngine'))('TS beam solver vs. OpenSees WASM (parity oracle)', () => {
  for (const c of CASES) {
    it(c.name, async () => {
      const engine = makeEngine('feaEngine');
      const feaInput = buildMemberModel(c.params);
      const feaModel = normalizeFeaModel(feaInput);
      const result = await engine.solve(feaInput);
      expect(result.converged).toBe(true);
      const fea = assembleBeamDiagram(feaModel, result, { stations: 5 });
      const feaReactions = summarizeReactions(feaModel, result);

      const ts = solveBeamCase(
        createBeamModel({
          L: c.params.length,
          E,
          I,
          supports: c.params.supports,
          breakpoints: c.params.loads.flatMap((ld) =>
            ld.kind === 'uniform' || ld.kind === 'tapered' ? [ld.xStart, ld.xEnd] : [ld.x],
          ),
        }),
        c.tsLoads,
      );
      const tsAt = (series: number[], x: number) =>
        interpolateDiagram(ts.x.map((xi, i) => ({ x: xi, value: series[i] })), x);

      for (const p of c.probes) {
        expect(near(tsAt(ts.M, p), interpolateDiagram(fea.moment, p), 2e-3, 1.5)).toBe(true);
        expect(near(tsAt(ts.V, p), interpolateDiagram(fea.shear, p), 2e-3, 0.05)).toBe(true);
        expect(near(tsAt(ts.defl, p), interpolateDiagram(fea.deflection, p), 5e-3, 1e-4)).toBe(true);
      }
      // Reactions agree support-by-support.
      const tsReactions = [...ts.reactions].sort((a, b) => a.position - b.position);
      expect(feaReactions.length).toBe(tsReactions.length);
      feaReactions.forEach((r, i) => {
        expect(near(tsReactions[i].R, r.fy, 1e-3, 0.02)).toBe(true);
      });
    });
  }
});

describe('Eigen-oracle guard (spec §5.4a)', () => {
  it('flags models with element point/partial loads the Eigen oracle cannot solve', () => {
    const withPoint = buildMemberModel({
      length: L,
      E,
      A,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: L, dy: true },
      ],
      loads: [{ kind: 'point', P: 10, x: 100 }],
    });
    expect(modelRequiresFullLoadSupport(withPoint)).toBe(true);
    const uniformOnly = buildMemberModel({
      length: L,
      E,
      A,
      I,
      supports: [
        { position: 0, dx: true, dy: true },
        { position: L, dy: true },
      ],
      loads: [],
    });
    expect(modelRequiresFullLoadSupport(uniformOnly)).toBe(false);
  });
});
