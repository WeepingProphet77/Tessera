/**
 * Versioned schema migration for `.tsr` files (build spec §9).
 *
 * Each entry in `migrations` is keyed by the SOURCE schemaVersion and upgrades a
 * document of that version to the next one. `migrateToCurrent` applies them in
 * sequence until the document reaches `CURRENT_SCHEMA_VERSION`, after which the
 * caller validates it with `ProjectSchema`. This keeps old project files
 * loadable as the domain model grows.
 */
import { CURRENT_SCHEMA_VERSION } from './project';
import { defaultLoadCases, defaultLoadCombos, SEED_CASE_IDS } from './loads';
import { defaultMemberDesign, defaultSupports } from '../design/memberDesign';
import { defaultVierendeelPanel } from '../design/vierendeelPanel';

export type RawDoc = Record<string, unknown>;
export type Migration = (data: RawDoc) => RawDoc;

const asObject = (v: unknown): RawDoc => (v && typeof v === 'object' ? (v as RawDoc) : {});

/**
 * Migrations keyed by source version: migrations[n] upgrades v-n → v-(n+1).
 *
 * `0 → 1`: pre-release internal files had no explicit design `code` and may have
 * been missing the `materials` container. Fill the v1 defaults.
 *
 * `1 → 2`: the single flat `design` blob became a `memberDesigns` array (one
 * entry per member) with an `activeMemberId`. Wrap the existing design (or a
 * default, if absent) into the first member and select it.
 *
 * `2 → 3`: Vierendeel panels became part of the project. Seed one default panel
 * and select it (older projects never carried Vierendeel state).
 *
 * `3 → 4`: a reusable section library (catalog) was added. It is additive — no
 * member data changes — so older projects simply gain an empty `sectionLibrary`.
 */
export const migrations: Record<number, Migration> = {
  0: (data) => ({
    ...data,
    schemaVersion: 1,
    format: 'tessera-project',
    settings: { units: 'US', code: 'ACI318-19', ...asObject(data.settings) },
    materials: data.materials
      ? asObject(data.materials)
      : { concrete: [], steel: [] },
  }),
  1: (data) => {
    const { design, ...rest } = data;
    const id = crypto.randomUUID();
    return {
      ...rest,
      schemaVersion: 2,
      memberDesigns: [{ id, design: design ?? defaultMemberDesign() }],
      activeMemberId: id,
    };
  },
  2: (data) => {
    const id = crypto.randomUUID();
    return {
      ...data,
      schemaVersion: 3,
      vierendeelPanels: [{ id, panel: defaultVierendeelPanel() }],
      activeVierendeelId: id,
    };
  },
  3: (data) => ({
    ...data,
    schemaVersion: 4,
    sectionLibrary: Array.isArray(data.sectionLibrary) ? data.sectionLibrary : [],
  }),
  4: (data) => {
    // v5 (spec §3.4): seed the real load-case & combination catalogs, and
    // convert each member's scalar loads (superDead/live/wind/seismic, klf,
    // full-span) into §3.2 uniform member loads on the matching seeded case.
    // Seed the default two-support layout from the member's span. The legacy
    // scalar fields are consumed (dropped) here.
    const memberDesigns = Array.isArray(data.memberDesigns)
      ? (data.memberDesigns as RawDoc[]).map((entry) => {
          const design = asObject(entry.design);
          const {
            superDead,
            live,
            wind,
            seismic,
            ...rest
          } = design as { superDead?: unknown; live?: unknown; wind?: unknown; seismic?: unknown };
          const L = typeof design.L === 'number' && design.L > 0 ? design.L : 30;
          const loads: RawDoc[] = Array.isArray(design.loads) ? (design.loads as RawDoc[]) : [];
          const addUniform = (w: unknown, caseId: string, id: string) => {
            if (typeof w === 'number' && w !== 0) {
              loads.push({ id, caseId, kind: 'uniform', w, xStart: 0, xEnd: L });
            }
          };
          addUniform(superDead, SEED_CASE_IDS.superDead, 'ld-sdl');
          addUniform(live, SEED_CASE_IDS.live, 'ld-live');
          addUniform(wind, SEED_CASE_IDS.wind, 'ld-wind');
          addUniform(seismic, SEED_CASE_IDS.seismic, 'ld-seismic');
          const supports = Array.isArray(design.supports) && (design.supports as unknown[]).length > 0
            ? design.supports
            : defaultSupports(L);
          return { ...entry, design: { ...rest, loads, supports } };
        })
      : data.memberDesigns;
    return {
      ...data,
      schemaVersion: 5,
      loadCases: defaultLoadCases(),
      loadCombos: defaultLoadCombos(),
      memberDesigns,
    };
  },
};

/**
 * Bring a parsed (but not yet validated) project document up to the current
 * schema version. Throws a descriptive error if the file is not an object, is
 * newer than this build supports, or no migration path exists.
 */
export function migrateToCurrent(raw: unknown): RawDoc {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Project file is not a JSON object.');
  }
  let data: RawDoc = { ...(raw as RawDoc) };
  let version = typeof data.schemaVersion === 'number' ? data.schemaVersion : 0;

  if (version > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `Project schemaVersion ${version} is newer than this build of Tessera supports ` +
        `(max ${CURRENT_SCHEMA_VERSION}). Update Tessera to open this file.`,
    );
  }

  while (version < CURRENT_SCHEMA_VERSION) {
    const step = migrations[version];
    if (!step) {
      throw new Error(`No migration registered from schemaVersion ${version}.`);
    }
    data = step(data);
    const next = typeof data.schemaVersion === 'number' ? data.schemaVersion : version + 1;
    if (next <= version) {
      throw new Error(`Migration from schemaVersion ${version} did not advance the version.`);
    }
    version = next;
  }

  return data;
}
