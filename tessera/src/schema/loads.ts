/**
 * Load cases & load combinations (spec §3.1 / §4) — the project-level catalog
 * persisted in `.tsr` (schema v5) and consumed by the member demand engine.
 *
 * A load case is a named bucket of loads with an ASCE-7 category `type`;
 * combination factors are keyed by case TYPE (§10-D3), so every case of a type
 * gets that factor (two Dead cases both get 1.2 in U2) and user renames never
 * break combinations. Combos with `builtin: true` are read-only in the UI
 * (duplicate-to-customize) but can be disabled (excluded from the envelope).
 */
import { z } from 'zod';
import { ACI_318_19_STRENGTH } from '../engine/loadCombinations';

export const LOAD_CASE_TYPES = ['D', 'L', 'Lr', 'S', 'R', 'W', 'E', 'H', 'F', 'custom'] as const;
export const LoadCaseTypeSchema = z.enum(LOAD_CASE_TYPES);
export type LoadCaseType = z.infer<typeof LoadCaseTypeSchema>;

export const LoadCaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: LoadCaseTypeSchema,
});
export type LoadCase = z.infer<typeof LoadCaseSchema>;

export const LoadComboSchema = z.object({
  id: z.string(),
  name: z.string(), // "U2: 1.2D + 1.6L + 0.5S"
  /** Code citation for built-ins, e.g. "ACI 318-19 Eq. 5.3.1b". */
  clause: z.string().optional(),
  kind: z.enum(['strength', 'service']),
  /** Factors keyed by load-case TYPE (§10-D3). Missing type = factor 0. */
  factors: z.record(z.string(), z.number()),
  /** Built-ins are read-only; "duplicate to customize". */
  builtin: z.boolean().default(false),
  /** Disabled combos are excluded from the envelope (built-ins can be disabled). */
  enabled: z.boolean().default(true),
});
export type LoadCombo = z.infer<typeof LoadComboSchema>;

/** The protected, undeletable Dead case that carries computed self-weight (§3.1). */
export const DEAD_CASE_ID = 'lc-dead';

/** Well-known seeded case ids (stable so member defaults/migration can reference them). */
export const SEED_CASE_IDS = {
  dead: DEAD_CASE_ID,
  superDead: 'lc-sdl',
  live: 'lc-live',
  roofLive: 'lc-roof-live',
  snow: 'lc-snow',
  rain: 'lc-rain',
  wind: 'lc-wind',
  seismic: 'lc-seismic',
} as const;

/** Default project load cases (§3.1). */
export function defaultLoadCases(): LoadCase[] {
  return [
    { id: SEED_CASE_IDS.dead, name: 'Dead', type: 'D' },
    { id: SEED_CASE_IDS.superDead, name: 'Superimposed Dead', type: 'D' },
    { id: SEED_CASE_IDS.live, name: 'Live', type: 'L' },
    { id: SEED_CASE_IDS.roofLive, name: 'Roof Live', type: 'Lr' },
    { id: SEED_CASE_IDS.snow, name: 'Snow', type: 'S' },
    { id: SEED_CASE_IDS.rain, name: 'Rain', type: 'R' },
    { id: SEED_CASE_IDS.wind, name: 'Wind', type: 'W' },
    { id: SEED_CASE_IDS.seismic, name: 'Seismic', type: 'E' },
  ];
}

/** Human combo string from a factor set, e.g. "1.2D + 1.6L + 0.5S". */
export function comboFactorString(factors: Record<string, number>): string {
  const order: string[] = [...LOAD_CASE_TYPES];
  const parts = Object.entries(factors)
    .filter(([, f]) => f !== 0)
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  if (parts.length === 0) return '0';
  return parts
    .map(([t, f], i) => {
      const mag = `${Math.abs(f)}${t}`;
      if (i === 0) return f < 0 ? `−${mag}` : mag;
      return `${f < 0 ? '−' : '+'} ${mag}`;
    })
    .join(' ');
}

/**
 * Default project load combinations (§4.2): the ACI 318-19 §5.3 strength set
 * (as already enumerated in `ACI_318_19_STRENGTH`), plus signed variants for
 * the lateral (W/E) combos so the envelope captures load reversal, plus the
 * two service combos (D sustained; D + L total).
 */
export function defaultLoadCombos(): LoadCombo[] {
  const combos: LoadCombo[] = [];
  for (const c of ACI_318_19_STRENGTH) {
    combos.push({
      id: `combo-${c.name.toLowerCase()}`,
      name: `${c.name}: ${comboFactorString(c.factors)}`,
      clause: c.clause,
      kind: 'strength',
      factors: { ...c.factors },
      builtin: true,
      enabled: true,
    });
    // Lateral reversal: mirror W/E factors so ± wind/seismic both envelope (§4.2).
    const lateral = (['W', 'E'] as const).filter((t) => (c.factors[t] ?? 0) !== 0);
    if (lateral.length > 0) {
      const flipped: Record<string, number> = { ...c.factors };
      for (const t of lateral) flipped[t] = -flipped[t]!;
      combos.push({
        id: `combo-${c.name.toLowerCase()}-rev`,
        name: `${c.name}−: ${comboFactorString(flipped)}`,
        clause: c.clause,
        kind: 'strength',
        factors: flipped,
        builtin: true,
        enabled: true,
      });
    }
  }
  combos.push({
    id: 'combo-service-d',
    name: 'Service: D',
    clause: 'ACI 318-19 Ch. 24 (sustained)',
    kind: 'service',
    factors: { D: 1 },
    builtin: true,
    enabled: true,
  });
  combos.push({
    id: 'combo-service-dl',
    name: 'Service: D + L',
    clause: 'ACI 318-19 Ch. 24 (total)',
    kind: 'service',
    factors: { D: 1, L: 1, Lr: 1, S: 1, R: 1 },
    builtin: true,
    enabled: true,
  });
  return combos;
}
