# Tessera — General Loading, Supports, Combinations & Diagram Inspector
## Build Prompt / Specification

> **Status:** Draft v1.0 — prepared from a full repo review (2026-07), before implementation.
> **Audience:** The engineer-owner and any AI/human implementer.
> **Parent spec:** `TESSERA_BUILD_PROMPT.md` (authoritative for architecture, stack, and
> guardrails). This document extends it; where the two conflict, this one wins for the
> features below, but the parent's §13 non-functional guardrails always apply.
> **One-line goal:** Take Tessera's member analysis from "one simple span with four scalar
> uniform loads" to a general beam model — multiple loads of every common type, named load
> cases, editable load combinations, movable/addable supports (multi-span, overhangs) — and
> make the force diagrams a first-class, data-rich inspection tool. Also resolve the
> effective-prestress display confusion in the Flexure card.

---

## 0. How to use this document

Implement in the phases of §9. Every **MUST** is a hard requirement; every **SHOULD** is a
strong default revisitable with the owner. §10 lists the decisions the owner has NOT yet
ratified — confirm those before starting the phase that depends on them; do not silently
pick an answer.

Tessera is structural design software. Correctness and transparency outrank cleverness:
every demand MUST come from a stated structural model, every capacity MUST cite its
ACI 318-19 / PCI clause, every solver MUST report convergence, and units MUST be explicit
(kip, in, ksi internally; kip, ft, klf, kip-ft at the UI seam).

### Findings from the repo review that drive this spec

These were verified against the code at review time (file:line references are anchors, not
contracts — re-verify before editing):

1. **The "267.8 kip effective prestress" is not an engine bug.** `Pe = Σ fse·area` over
   strand layers (`src/engine/analyzeMember.ts:161-169`) and the default member seeds a
   single lumped layer `{ area: 1.53 in², fse: 175 ksi }`
   (`src/design/memberDesign.ts:90-92`), so P = 175 × 1.53 = 267.75 → "267.8 kip". That
   area is ~10 half-inch 270k strands (0.153 in² each); a single strand would give
   ~26.8 kip. The defect is presentation and seeding: the reinforcement row has **no strand
   count**, so a lumped group is indistinguishable from one strand. Fix per §2.
2. **Two parallel member models exist.** `src/schema/domain.ts` defines rich
   `LoadSchema`/`SupportSchema`/`MemberSchema` (loads with `caseId`, supports with
   `position` and per-DOF fixity) — but it is a **dead placeholder**; nothing populates or
   reads it. The live model is the flat `MemberDesignInput` blob
   (`src/design/memberDesign.ts:39-108`), whose entire load model is four scalars
   (`superDead`, `live`, `wind`, `seismic`, klf, full-span) plus computed self-weight, and
   which has **no support model at all**.
3. **Demands are closed-form single-simple-span.** `analyzeMember.ts` computes
   `Mu = wu·L²/8` at midspan and `Vu` at `xCrit = min(d, L/2)` from a single governing
   factored line load (`analyzeMember.ts:148-178`); `engine/statics.ts` is explicitly
   simply-supported-only, and its uniform load is full-span only (no start/end).
4. **Combinations are hardcoded scalars.** `engine/loadCombinations.ts` ships the seven
   ACI 318-19 §5.3 strength combos as a static array over per-category scalars, plus a
   separate 3-entry `MEMBER_LOAD_COMBOS` list for the diagram selector that scales one
   elastic solve by a single linear factor (`memberLoadFactor`). Valid only because today's
   loads are one uniform per category on a linear simple span. The `.tsr` fields
   `loadCases[]` / `loadCombos[]` exist but are untyped passthrough placeholders that
   nothing reads (`src/schema/project.ts:70-72`).
5. **The WASM FEA solver already supports everything this spec needs.**
   `fea/opensees/driver.cpp` accepts arbitrary node/support layouts (multi-span,
   overhangs, indeterminate), nodal moments, `Beam2dUniformLoad`, `Beam2dPointLoad`, and
   `Beam2dPartialUniformLoad` (trapezoids), and `src/fea/feaModel.ts` already schematizes
   all of them (`FeaElementPartialLoadSchema` is a linear taper over `[a, b]`). The gaps
   are entirely on the TS side: the only builder used is `buildSimpleBeam` (one uniform,
   pin+roller), and the FEA path feeds **diagrams only**, never design demands.
   ⚠️ The Eigen oracle (`fea/src/fea_solver.cpp`) supports only full-span uniforms — it
   silently drops point/partial loads. See §5.4.
6. **Diagrams are hand-rolled SVG in a fixed 440×120 viewBox** with 10–11 px labels,
   rendered three-across inside the 7/12-wide results column — that is why the data points
   are unreadable. A synced hover cursor already exists
   (`MemberForceDiagrams.tsx` `cursorXFrac` + `interpolateDiagram`), a range-slider
   precedent exists (`Member3DView.tsx:239`), and pure geometry helpers
   (`forceDiagramGeometry.ts`) expose `scaleX`/`scaleY` reusable at any size. There is
   **no dialog/modal/portal component and no chart library** in the app; `package.json`
   has no Radix. Slope (`rz`) is solved but not extracted; axial N is extracted but
   usually hidden; fiber stresses at stations exist when prestress data is supplied.
7. **Schema/migration mechanics:** `.tsr` is at `CURRENT_SCHEMA_VERSION = 4`;
   `migrations[n]` upgrades v-n → v-(n+1) (`src/schema/migrations.ts`). Baseline:
   ~263 Vitest tests passing (24 skipped without the local WASM build), clean
   `tsc -b && vite build`, 4 Playwright smoke tests that do not touch diagram internals.

---

## 1. Scope — the five work items

| # | Item | Nature | Spec |
|---|------|--------|------|
| 1 | Flexure card "Effective prestress P = 267.8 kip" reads as wrong | UX / seed data (engine verified correct) | §2 |
| 2 | Multiple loads: uniform (partial), tapered, point, moment — each with a load case and positions | Schema + engine + UI | §3, §5 |
| 3 | Multiple load combinations: shipped defaults + user-defined | Schema + engine + UI | §4, §5 |
| 4 | Adjustable support locations; add/remove supports (multi-span, overhangs) | Schema + engine + UI | §3.3, §5 |
| 5 | Click a diagram → large modal view with a position slider and rich data readout | UI | §6 |

Items 2–4 are one coherent change (the "general member" model) and share a schema bump,
one analysis-engine rework, and one UI overhaul. Item 1 and item 5 are independently
shippable.

---

## 2. Item 1 — Effective prestress presentation (Flexure card)

**Verdict (recorded):** `Pe` is computed correctly. Do **not** change
`analyzeMember.ts` prestress math or `serviceStresses.ts`. The fix is model + display.

### 2.1 Reinforcement rows get a strand/bar count — MUST
- Extend `ReinfRowSchema` (`src/design/memberDesign.ts`) with:
  - `qty` — integer count ≥ 1, default 1;
  - `unitArea` — area of ONE strand/bar (in²), optional.
  - Effective layer area = `qty × unitArea` when `unitArea` is present; otherwise the
    legacy lumped `area` stands. Keep `area` for backward compatibility (existing `.tsr`
    files load unchanged — this is additive, no schema bump required by itself; it rides
    the v5 bump of §3 anyway).
- Provide a strand-size picker with the standard catalog (7-wire, Gr 270 unless the grade
  says otherwise): 3/8″ = 0.085 in², 7/16″ = 0.115 in², 1/2″ = 0.153 in²,
  1/2″ special = 0.167 in², 0.6″ = 0.217 in²; and bar sizes #3–#11 for mild rows.
  Selecting a size fills `unitArea`; a "custom" option leaves it editable.
- The row UI shows `qty × size` and the derived total area, so "10 × 1/2″ (1.53 in²)"
  can never be misread as one strand.

### 2.2 Flexure card display — MUST
- The stat currently labeled "Effective prestress P" MUST disambiguate total vs.
  per-strand. Show the total force with its makeup, e.g.:
  `P = 267.8 kip` with sub-line `10 × 1/2″ @ fse 175 ksi (Aps 1.53 in²) · e = 7.50 in`.
  When strand counts are unknown (legacy lumped rows), show `Aps` so the reader can see
  the area the force came from.
- SHOULD also show `P per strand` when `qty > 1`.

### 2.3 Default example seed — MUST
- Re-seed the default member as an explicitly labeled strand group:
  `{ qty: 10, unitArea: 0.153, fse: 175, depth: 25, kind: 'strand', gradeId: 'grade270' }`
  (numerically identical to today's 1.53 in², so every existing test expectation on
  capacities stays valid — verify, don't assume).
- The report (`generateReport.ts`) strand table MUST print qty × size, not just area.

---

## 3. Items 2 & 4 — The general member model (loads + supports)

Build on the **live** model: extend `MemberDesignSchema` in `src/design/memberDesign.ts`.
Do NOT build on the dead `schema/domain.ts` member placeholder (reconciling the two
models remains a separate deferred effort per `TESSERA_STATUS.md`); DO align field naming
with it (`position`, `dx/dy/rz`) so a future reconciliation is mechanical.

### 3.1 Load cases — MUST
A persisted, project-level catalog (`project.loadCases`, replacing the passthrough
placeholder with a real zod schema):

```ts
LoadCase = {
  id: string,
  name: string,            // "Dead", "Roof Live", "Snow — drift", …
  type: 'D' | 'L' | 'Lr' | 'S' | 'R' | 'W' | 'E' | 'H' | 'F' | 'custom',
  // 'D' cases participate in self-weight; combination factors key off `type` (§4).
}
```

- Seed every new/migrated project with: Dead (D), Superimposed Dead (D), Live (L),
  Roof Live (Lr), Snow (S), Rain (R), Wind (W), Seismic (E). Users can add, rename, and
  delete cases (deleting a case that loads reference requires reassignment or cascade —
  prompt, never silently drop loads).
- **Self-weight** stays computed from section area × unit weight and is automatically
  assigned to the (protected, undeletable) Dead case. It appears in the loads list as a
  read-only row so the user sees everything the member carries.

### 3.2 Member loads — MUST
An array on the member design, replacing the four scalars:

```ts
MemberLoad =                                  // discriminated union on `kind`
  | { id, caseId, kind: 'uniform',  w: number,                 xStart: number, xEnd: number }
  | { id, caseId, kind: 'tapered',  wStart: number, wEnd: number, xStart: number, xEnd: number }
  | { id, caseId, kind: 'point',    P: number, x: number }
  | { id, caseId, kind: 'moment',   M: number, x: number }
```

- Units at the UI/schema seam: `w` in **klf**, `P` in **kip**, `M` in **kip-ft**,
  positions in **ft** from end I. Convert to kip/in at the engine seam
  (`designToInput` / FEA builder), matching the existing convention.
- `caseId` is **required** on every load. Signs: gravity-positive for `w`/`P`
  (downward), CCW-positive for `M`; document alongside the §4.1 local-axis conventions.
- Validation (zod + UI): `0 ≤ xStart < xEnd ≤ L` for distributed; `0 ≤ x ≤ L` for
  concentrated; magnitudes may be negative (uplift) except where physically meaningless.
  A full-span uniform is just `xStart = 0, xEnd = L` — `uniform` and `tapered` are the
  same solver load (`tapered` with `wStart = wEnd` is uniform); keep both kinds in the UI
  for clarity but SHOULD share one internal representation.
- No fixed count limits; the editor supports add / duplicate / remove per load.

### 3.3 Supports — MUST
An array on the member design:

```ts
Support = { id, position: number /* ft from end I */, dx: boolean, dy: boolean, rz: boolean }
```

- Default (and migration) layout: pin at 0 (`dx, dy`), roller at L (`dy`).
- Users can move supports (including creating overhangs — supports need not be at 0/L),
  add interior supports (continuous / multi-span), and toggle fixities (e.g. `rz` for a
  fixed end, enabling propped cantilevers and true cantilevers).
- **Stability validation — MUST:** before analysis, verify the support set restrains
  rigid-body motion (≥1 `dx`; and ≥2 `dy` at distinct positions, or 1 `dy` + 1 `rz`).
  Unstable configurations produce a clear inline error and suppress results — never a
  solver crash or NaN diagrams. (The solver-side singular-matrix path is the backstop,
  not the UX.)
- Positions MUST be validated `0 ≤ position ≤ L` and distinct (within a tolerance).

### 3.4 Schema version & migration — MUST
- Bump `CURRENT_SCHEMA_VERSION` 4 → **5**; add `migrations[4]`:
  - Seed the §3.1 default load cases and §4.2 default combinations.
  - Convert each member's scalar `superDead` / `live` / `wind` / `seismic` (where
    nonzero) into full-span `uniform` loads assigned to the matching seeded case.
  - Seed the default two-support layout from the member's `L`.
  - Migrate reinforcement rows untouched (legacy lumped `area` remains valid, §2.1).
- Keep the legacy scalar fields out of the v5 schema (the migration consumes them).
  Round-trip tests: v4 fixture → migrate → validate → analysis results identical to the
  pre-migration scalars (same demands to within solver tolerance).

---

## 4. Item 3 — Load combinations

### 4.1 Model — MUST
Persisted at project level (`project.loadCombos` becomes a real schema):

```ts
LoadCombo = {
  id: string,
  name: string,                    // "U2: 1.2D + 1.6L + 0.5S"
  clause?: string,                 // "ACI 318-19 Eq. 5.3.1b" for built-ins
  kind: 'strength' | 'service',
  factors: Partial<Record<LoadCaseType, number>>,   // keyed by case TYPE (see §10-D3)
  builtin: boolean,                // built-ins are read-only; "duplicate to customize"
}
```

- Factors keyed by case **type** means every case of that type gets the factor (two Dead
  cases both get 1.2 in U2). This matches how ACI/ASCE combinations are written and
  survives user case renames. (Owner may overrule per §10-D3.)
- Users can add, edit, and delete **custom** combos; built-ins can be disabled
  (excluded from the envelope) but not edited or deleted — duplicate-then-edit instead.

### 4.2 Shipped defaults — MUST
- **Strength (ACI 318-19 §5.3 / ASCE 7):** U1 = 1.4D; U2 = 1.2D + 1.6L + 0.5(Lr|S|R);
  U3 = 1.2D + 1.6(Lr|S|R) + max(1.0L, 0.5W); U4 = 1.2D + 1.0W + 1.0L + 0.5(Lr|S|R);
  U5 = 1.2D + 1.0E + 1.0L + 0.2S; U6 = 0.9D + 1.0W; U7 = 0.9D + 1.0E.
  Where the code offers alternatives (Lr|S|R; the L-vs-W term of U3), ship each governing
  variant as its own combo row (as `ACI_318_19_STRENGTH` already enumerates them) so the
  envelope logic stays a plain max/min — no in-combo "or" operator.
- **Service:** D; D + L (add sustained-vs-total variants when camber/deflection needs
  them, §5.6). Service stress checks (§24.5) keep using unfactored case sums as today.
- Wind/seismic are signed (±) — for W and E combos evaluate both signs (or ship ± combo
  variants); the envelope MUST capture reversal.

### 4.3 Engine — MUST
Replace the scalar `governingStrength` / `memberLoadFactor` model with true
per-station envelopes (see §5.3). Retire `MEMBER_LOAD_COMBOS`; the diagram combo
selector lists the real project combos plus an "Envelope" entry.

---

## 5. Analysis engine rework (demands)

This is the deep change. Today: closed-form simple-span formulas inside `analyzeMember`.
Target: a linear-elastic beam solve per load case → factored superposition per
combination → per-station envelope → design checks driven by the envelope.

### 5.1 Solver — decision required (§10-D1), recommendation recorded here
**Recommended: a pure-TypeScript direct-stiffness 2D beam solver** (new module, e.g.
`src/engine/beamModel.ts`), because:
- The parent spec's core rule (§2.1) makes TS the source of truth for code-design math,
  and its §2.2 risk note REQUIRES full sectional-design value without the WASM engine.
  Demands feed design checks, so they must not depend on WASM availability.
- `analyzeMember` is synchronous (`useMemo` in `MemberWorkspace`); the WASM engine is an
  async worker. A TS solver keeps the design pipeline synchronous, pure, and unit-testable
  in Node without the WASM artifact (which is exactly what the 24 skipped tests are).
- It is small: 2-DOF-per-node (dy, rz) Euler-Bernoulli beam elements on a shared line,
  consistent fixed-end forces for uniform/tapered/point/moment loads, node at every
  support and load discontinuity, dense symmetric solve — well under 1k lines with tests.
- The existing WASM OpenSees engine becomes the **parity oracle**: Vitest cases (guarded
  like today's WASM tests) assert TS-solver vs. OpenSees agreement on multi-span, partial
  trapezoid, point-moment, and overhang models.

`engine/statics.ts` stays for closed-form spot checks and as test references; do not
grow it into the general solver.

### 5.2 Per-case solves — MUST
- Build ONE structural model per member (nodes at supports, load breakpoints, and a
  station grid fine enough for smooth diagrams — SHOULD target stations every L/100 or
  at least 50 points, plus exact breakpoints; today's ~33 points is the floor).
- Solve each load case that carries loads (self-weight rides the Dead case) — linearity
  lets combinations be factored superpositions of per-case results; never re-solve per
  combo.
- Each solve returns, per station: V, M, and deflection Δ, plus rotation θ and support
  reactions. Report solver status; singular/unstable → the §3.3 stability error.

### 5.3 Envelopes & the design-demand contract — MUST
- For each strength combo: `R_combo(x) = Σ factor_type · R_case(x)`. Envelope:
  per-station min and max across enabled strength combos, with the governing combo id
  recorded per station (so the UI/report can say *which* combination governs where).
- Design checks change contract from single scalars to envelope-derived demands:
  - **Flexure:** check φMn against `max M⁺` (and see §5.5 for `max |M⁻|`).
  - **Shear:** evaluate at each support face + `d` away on each side of every support,
    and at every station: utilization from the envelope `|Vu(x)|` with the **concurrent**
    `Mu(x)` from the same governing combination (Vci/Vcw and Vu·d/Mu terms need
    concurrent pairs, not independent maxima).
  - **Torsion:** unchanged inputs for now (torsion loading is not in scope; `Tu` remains
    the user-supplied design parameter it is today).
  - **Deflection/camber:** service-combo deflections from the solver (max |Δ| and its
    location) replace the closed-form `5wL⁴/384EI` family; PCI multipliers and camber
    logic keep their current structure but consume solver deflections for the applied-load
    terms. Span/depth and L/Δ checks use the governing span (max support-to-support
    distance) — record that definition in the check output.
  - **Service stresses (§24.5):** evaluate top/bottom fiber stresses at every station
    from envelope service moments (transfer stage unchanged). Governing station reported.
- `analyzeMember`'s public result shape grows an `envelope` block (per-station arrays +
  governing metadata). Existing single-value fields (`Mu`, `Vu`, …) remain, now sourced
  from the envelope, so downstream cards keep working during the transition.

### 5.4 FEA path alignment — MUST
- New builder `buildMemberModel(design)` in `src/fea/feaBuilders.ts` mapping the §3
  loads/supports to `FeaModelInput` (partial/tapered → `FeaElementPartialLoadSchema`,
  point → `FeaElementPointLoadSchema`, moment → nodal `mz` at a mesh node, supports →
  `FeaSupportSchema`). `useMemberDiagrams` switches from `buildSimpleBeam` to it, and the
  diagram data source becomes the same per-case/per-combo results the checks use (one
  source of truth; whether diagrams come from the TS solver or the WASM solve is an
  implementation detail — they must agree within tolerance).
- **Eigen-fallback gap:** `fea/src/fea_solver.cpp` ignores point/partial element loads.
  Either (a) block fallback for models containing them and surface "engine unavailable",
  or (b) extend the oracle. (a) is acceptable for this increment; silent wrong answers
  are not.
- 3D view moment overlay and reactions readouts pick up the multi-support results
  (`summarizeReactions` is already multi-support-aware).

### 5.5 Negative moment & flexure — decision required (§10-D2)
Interior supports and overhangs produce negative moments; the power-formula engine
analyzes one compression face. Recommended v-this-increment behavior: run the flexure
check twice when `min M < 0` — once as-is for `max M⁺`, once with the section and layer
depths flipped for `max |M⁻|` — and report both φMn⁺ and φMn⁻ rows. If the owner defers
flipped-section analysis, the fallback MUST still surface `max |M⁻|` with an explicit
"negative bending not checked" warning — never silently check midspan only.

### 5.6 Sustained vs. total load — SHOULD
Long-term deflection multipliers need the sustained fraction. Default: D-type cases
sustained, L/Lr/S/R/W/E not; expose a per-case "sustained" toggle later if needed.

---

## 6. Item 5 — Diagram inspector (click-to-expand + slider)

### 6.1 Base diagrams — MUST
- Raise the in-card legibility floor regardless of the modal: peak/cursor labels ≥ 11px
  effective, `tabular-nums`, and a visible affordance ("Click to inspect" hint / expand
  icon) on each `ForceDiagram` and `StressDiagram`.

### 6.2 Expanded inspector — MUST
- Clicking a diagram (distinct from the existing drag-to-scrub gesture — an explicit
  expand button in the diagram header plus click-anywhere-on-plot are both acceptable;
  do not break scrubbing) opens a large modal for that quantity.
- **Modal primitive:** hand-rolled (no new Radix dependency): `createPortal`, fixed
  scrim (`bg-black/50`), `bg-card`/`bg-popover` panel using the existing oklch tokens,
  Escape and scrim-click to close, focus trap, `role="dialog"` + `aria-modal`, WCAG AA.
  (Owner may overrule to shadcn/Radix per §10-D4.)
- **Chart:** reuse `buildDiagramGeometry` with large dimensions (it already accepts
  arbitrary W/H/pad — e.g. ~900×420 responsive), and add what the small charts lack:
  x-axis station ticks (ft), y-axis ticks + gridlines + unit label (copy the
  `MomentCurvatureChart` tick pattern), zero axis, min/max annotations with values, and
  support position markers along the baseline.
- **Position slider:** an `<input type="range">` (precedent: `Member3DView`) bound to the
  same 0..1 cursor fraction as pointer scrubbing on the large chart; keyboard arrows step
  fine (0.1 ft or one station) with Shift for coarse. Cursor line + dot on the chart.
- **Readout at the cursor (the "data rich" part):** x (ft); V (kip); M (kip-ft); Δ (in);
  θ/slope (rad — requires extracting `rz` in `assembleBeamDiagram`, currently dy-only);
  N (kip, always shown here); top/bottom fiber stress at x when prestress data exists;
  nearest governing info (which combination governs at x once §5.3 lands). Layout: the
  `<dl>` metrics-grid pattern from `MomentCurvatureChart`.
- **Combination context:** the modal has its own combo selector (same options as the
  card, including Envelope once available) and shows the active combo in the title.
- Reactions table (per support: position, R, M where fixed) visible in the moment/shear
  inspectors.

### 6.3 Sequencing — SHOULD
The inspector is buildable against today's single-combo data (ship early for immediate
relief), then enriched when §5 envelopes land (envelope bands + governing-combo readout).
The envelope view SHOULD render min/max curves as a band with the governing combo name
following the cursor.

### 6.4 Out of scope
Zoom/pan inside the modal, image export, and mobile-specific layouts — note as future
work, don't build now.

---

## 7. UI specification (items 2–4)

All in `MemberWorkspace.tsx` (splitting into subcomponents is encouraged — the file is
already large). Copy the reinforcement-layer array editor pattern (add/remove rows).

- **Loads editor (replaces the four scalar fields):** a table of load rows; columns:
  kind icon, load case (select), parameters (kind-specific: w | w1/w2 | P | M), position
  fields (xStart/xEnd or x, ft), delete/duplicate. "Add load" menu offers the four kinds.
  Self-weight shows as a computed read-only first row. Inline zod validation messages.
- **Supports editor:** rows of {position (ft), fixity toggles dx/dy/rz}, add/remove;
  presets ("Simple span", "Cantilever", "Add interior support") for one-click setups;
  the §3.3 stability error renders here.
- **Load cases manager:** small list editor (name, type); protected seeded Dead case.
- **Combinations manager:** table of combos (name, kind, factor chips, enabled toggle);
  built-ins read-only with "duplicate"; custom combos fully editable with per-type factor
  inputs. Live preview of the combo string ("1.2D + 1.6L + 0.5S").
- **Member schematic — SHOULD:** a small SVG elevation above the loads editor showing
  span, supports (pin/roller/fixed glyphs), and load arrows/blocks with case colors —
  the single most effective validation aid for positioned loads. (The 3D view and force
  diagrams MUST at minimum show support positions.)
- Everything keyboard-operable; labels + units on every field; no layout regression to
  the existing results column.

---

## 8. Report, store, and tests

- **Report (`generateReport.ts`) — MUST:** add a load schedule (kind, case, position(s),
  magnitude(s)), the load-case list, a combination table (name, factors, enabled), the
  support layout, and per-check the governing combination and station. Replace the
  hardcoded `'Mu (1.2D+1.6L)'` label and the single `Loads (SD / L)` row.
- **Store:** CRUD actions for loads/supports (rides `setDesign`) and for project-level
  cases/combos (new project-patch actions); all set the dirty flag; analysis stays
  derived (no recompute wiring needed).
- **Tests — MUST:**
  - TS beam solver vs. textbook closed forms: simple span uniform (wL²/8, 5wL⁴/384EI),
    point at midspan (PL/4), partial uniform, trapezoid, applied moment, two equal
    continuous spans under uniform load (M_support = −wL²/8, R_center = 1.25wL),
    propped cantilever, overhang, and cantilever tip deflection.
  - TS solver vs. WASM OpenSees parity on the same set (skippable without the artifact,
    like today's FEA tests).
  - Combination envelope: hand-checked two-case example with governing-combo switching
    along the span; wind sign reversal captured.
  - Migration v4→v5 round-trip; legacy scalar loads produce identical demands.
  - `designChecks/*` updated for the envelope contract; existing expectations preserved
    where the model is the same simple span (the default member's numbers MUST NOT drift).
  - Playwright: add a load of each kind, move a support, add an interior support, create
    a custom combo, open the diagram inspector and scrub the slider.
- Baseline gate stays: `cd tessera && npm ci && npm test && npm run build` green, plus
  the wasm CI job.

---

## 9. Phased implementation plan

Each phase = one feature branch + draft PR, engine-first, merged green (house workflow).

- **Phase A — Prestress presentation (item 1).** §2 entirely: qty/unitArea, size picker,
  Flexure-card display, default seed, report row. Small, independent, immediate.
- **Phase B — Diagram inspector v1 (item 5).** §6 against current single-combo data:
  modal, large chart with axes/ticks, slider, readout (V/M/Δ/N + stresses; slope needs
  the small `rz` extraction). Independent of C–E.
- **Phase C — Schema v5 + engine core (items 2–4 foundations).** §3 + §4 schemas, seeds,
  migration; TS direct-stiffness solver + per-case/per-combo/envelope engine with the
  full test battery; `analyzeMember` demand rework (§5.3, §5.5); FEA builder alignment +
  parity tests (§5.4). Largest phase; no UI yet beyond keeping current fields working
  through migration.
- **Phase D — Loads/supports/combos UI.** §7 editors + schematic; retire the scalar
  fields; diagram combo selector switches to real combos.
- **Phase E — Enrichment & report.** Envelope bands + governing-combo readout in the
  inspector (§6.3); report sections (§8); Playwright flows.

Dependencies: A and B anytime; D needs C; E needs C+D. If effort must be cut, cut E's
envelope-band visualization last-in — never cut C's tests.

---

## 10. Decisions for the owner to ratify (do not proceed past the affected phase without an answer)

| # | Decision | Options | Recommendation |
|---|----------|---------|----------------|
| D1 | Demand solver | (a) pure-TS direct-stiffness solver, WASM as parity oracle; (b) route design demands through the async WASM engine | **(a)** — keeps design checks synchronous, pure, testable, and independent of WASM availability (parent spec §2.1/§2.2) |
| D2 | Negative-moment flexure | (a) flipped-section φMn⁻ check now; (b) report `max \|M⁻\|` + explicit "not checked" warning, flip later | **(a)** if schedule allows; (b) is the only acceptable fallback |
| D3 | Combination factors keyed by | (a) load-case **type**; (b) individual case id | **(a)** — matches how ACI/ASCE combos are written; renames survive |
| D4 | Modal primitive | (a) hand-rolled portal dialog; (b) add @radix-ui/react-dialog (+slider) via shadcn | **(a)** — zero new deps, matches the hand-rolled house style |
| D5 | Default example seed | (a) relabel today's steel as "10 × 1/2″" (numbers unchanged); (b) redesign the default member entirely | **(a)** — keeps every existing test/report expectation stable |

Record ratifications by editing this table (mirror the parent spec's §14 practice), then
append any new questions raised during implementation.

---

*End of spec. §10 first; everything downstream depends on those answers.*
