import { useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ForceDiagram } from '@/components/diagrams/ForceDiagram';
import { StressDiagram } from '@/components/diagrams/StressDiagram';
import { DiagramInspector, type InspectorQuantity } from '@/components/diagrams/DiagramInspector';
import type { DiagramPoint } from '@/fea/feaDiagrams';
import type { MemberBeamResults } from '@/engine/analyzeMember';
import { memberStressStations } from '@/engine/designChecks/serviceStresses';

/**
 * Prestress + section data needed to overlay service fiber-stress diagrams on
 * the solved moments. Optional — omit it (e.g. non-prestressed) and the card
 * shows only V/M/Δ.
 */
export interface MemberStressInputs {
  props: { A: number; Ig: number; yt: number; yb: number };
  /** Prestress force at transfer / after losses (kip). */
  Pi: number;
  Pe: number;
  /** Tendon eccentricity below the centroid (in). */
  e: number;
  /** Allowable stress magnitudes (ksi). */
  transferCompression: number;
  transferTension: number;
  serviceCompression: number;
  serviceTension: number;
}

/** The pseudo-combo id for the strength envelope view (§4.3). */
export const ENVELOPE_ID = 'envelope';

const toPoints = (x: number[], values: number[], k = 1): DiagramPoint[] =>
  x.map((xi, i) => ({ x: xi, value: values[i] * k }));

/** Per-station max-magnitude series across the enabled strength combos. */
function envelopeSeries(beam: MemberBeamResults, key: 'V' | 'M' | 'defl'): number[] {
  if (key === 'M') {
    return beam.envelope.Mmax.map((hi, i) => (Math.abs(hi) >= Math.abs(beam.envelope.Mmin[i]) ? hi : beam.envelope.Mmin[i]));
  }
  if (key === 'V') {
    return beam.envelope.Vmax.map((hi, i) => (Math.abs(hi) >= Math.abs(beam.envelope.Vmin[i]) ? hi : beam.envelope.Vmin[i]));
  }
  const strength = beam.combos.filter((c) => c.kind === 'strength' && c.enabled);
  return beam.x.map((_, i) => {
    let best = 0;
    for (const c of strength) if (Math.abs(c.defl[i]) > Math.abs(best)) best = c.defl[i];
    return best;
  });
}

/**
 * Shear, moment & deflection diagrams for the designed member, from the
 * pure-TS beam solve behind the design checks (one source of truth, §5.4):
 * per-station results of the selected project load combination, or the
 * strength envelope. Interactive: hover/drag any plot to read V, M, Δ at a
 * station via a synced cursor; click a plot to open the full-size inspector.
 */
export function MemberForceDiagrams({
  beam,
  stress,
}: {
  beam: MemberBeamResults;
  /** Optional prestress/section data → adds service fiber-stress diagrams. */
  stress?: MemberStressInputs;
}) {
  const [cursorXFrac, setCursorXFrac] = useState<number | null>(null);
  const [comboId, setComboId] = useState('combo-service-dl');
  const [inspect, setInspect] = useState<InspectorQuantity | null>(null);

  const combo = comboId === ENVELOPE_ID ? null : beam.combos.find((c) => c.id === comboId) ?? beam.combos[0];
  const length = beam.x.length ? beam.x[beam.x.length - 1] : 0;
  const supportsX = beam.supports.map((s) => s.position);

  const series = useMemo(() => {
    const V = combo ? combo.V : envelopeSeries(beam, 'V');
    const M = combo ? combo.M : envelopeSeries(beam, 'M');
    const defl = combo ? combo.defl : envelopeSeries(beam, 'defl');
    return {
      V: toPoints(beam.x, V),
      Mft: toPoints(beam.x, M, 1 / 12),
      defl: toPoints(beam.x, defl),
    };
  }, [beam, combo]);

  // Fiber-stress stations from the per-case service moment fields (§24.5).
  const stressDist = useMemo(
    () =>
      stress
        ? memberStressStations({
            props: stress.props,
            Pi: stress.Pi,
            Pe: stress.Pe,
            e: stress.e,
            x: beam.x,
            Mg: beam.service.Mg,
            Mtotal: beam.service.Mtotal,
          })
        : null,
    [stress, beam],
  );

  // Live readout at the cursor station (member coords are inches).
  const valueAt = (pts: DiagramPoint[], x: number): number => {
    if (pts.length === 0) return 0;
    if (x <= pts[0].x) return pts[0].value;
    for (let i = 1; i < pts.length; i++) {
      if (x <= pts[i].x) {
        const t = pts[i].x === pts[i - 1].x ? 0 : (x - pts[i - 1].x) / (pts[i].x - pts[i - 1].x);
        return pts[i - 1].value + t * (pts[i].value - pts[i - 1].value);
      }
    }
    return pts[pts.length - 1].value;
  };
  const readout =
    cursorXFrac != null && length > 0
      ? (() => {
          const x = cursorXFrac * length;
          return {
            xFt: x / 12,
            V: valueAt(series.V, x),
            Mft: valueAt(series.Mft, x),
            defl: valueAt(series.defl, x),
          };
        })()
      : null;

  // Reactions: the selected combo's, or the envelope max |R| per support.
  const reactions = useMemo(() => {
    if (combo) return combo.reactions;
    const strength = beam.combos.filter((c) => c.kind === 'strength' && c.enabled);
    if (strength.length === 0) return [];
    return strength[0].reactions.map((r0, i) => {
      let R = 0;
      let M = 0;
      for (const c of strength) {
        if (Math.abs(c.reactions[i].R) > Math.abs(R)) R = c.reactions[i].R;
        if (Math.abs(c.reactions[i].M) > Math.abs(M)) M = c.reactions[i].M;
      }
      return { position: r0.position, R, M };
    });
  }, [beam, combo]);

  if (beam.x.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Shear, moment &amp; deflection</CardTitle>
        <CardDescription>
          Per-station elastic solve of the member model (all load cases, factored superposition per
          combination). Pick a combination or the strength envelope; the service fiber stresses
          below always use unfactored service moments. Hover or drag a plot to read values; click a
          plot (or its ⤢ button) to open the full-size inspector.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {/* load-combination selector (§4.3: real combos + Envelope) */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="text-muted-foreground" htmlFor="diagram-combo">
              Load combination:
            </label>
            <select
              id="diagram-combo"
              className="rounded-md border bg-card px-2 py-1 font-mono"
              value={comboId}
              onChange={(e) => setComboId(e.target.value)}
            >
              <option value={ENVELOPE_ID}>Envelope (strength)</option>
              {beam.combos.map((c) => (
                <option key={c.id} value={c.id} disabled={!c.enabled && c.kind === 'strength'}>
                  {c.name}
                  {!c.enabled ? ' (disabled)' : ''}
                </option>
              ))}
            </select>
            {!combo && <span className="text-muted-foreground">max-magnitude curves across enabled strength combos</span>}
          </div>

          {/* live cursor readout */}
          <div className="flex min-h-[1.5rem] flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums">
            {readout ? (
              <>
                <span className="text-muted-foreground">x = {readout.xFt.toFixed(2)} ft</span>
                <span className="text-sky-600 dark:text-sky-400">V = {readout.V.toFixed(2)} kip</span>
                <span className="text-primary">M = {readout.Mft.toFixed(2)} kip-ft</span>
                <span className="text-emerald-600 dark:text-emerald-400">Δ = {readout.defl.toFixed(3)} in</span>
              </>
            ) : (
              <span className="text-muted-foreground">Hover a diagram to read V, M, Δ at a station.</span>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <ForceDiagram
              title="Shear V"
              unit="kip"
              digits={1}
              points={series.V}
              length={length}
              supportsX={supportsX}
              colorClass="text-sky-600 dark:text-sky-400"
              cursorXFrac={cursorXFrac}
              onHover={setCursorXFrac}
              onExpand={() => setInspect('shear')}
            />
            <ForceDiagram
              title="Moment M"
              unit="kip-ft"
              digits={1}
              points={series.Mft}
              length={length}
              supportsX={supportsX}
              colorClass="text-primary"
              cursorXFrac={cursorXFrac}
              onHover={setCursorXFrac}
              onExpand={() => setInspect('moment')}
            />
            <ForceDiagram
              title="Deflection Δ"
              unit="in"
              digits={3}
              points={series.defl}
              length={length}
              supportsX={supportsX}
              colorClass="text-emerald-600 dark:text-emerald-400"
              cursorXFrac={cursorXFrac}
              onHover={setCursorXFrac}
              onExpand={() => setInspect('deflection')}
            />
          </div>

          {/* support reactions */}
          {reactions.length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs">
              {reactions.map((r) => (
                <div key={r.position} className="rounded-md border bg-card px-3 py-1.5">
                  <span className="text-muted-foreground">Support @ {(r.position / 12).toFixed(1)} ft</span>{' '}
                  <span className="font-mono font-semibold tabular-nums">Rᵧ = {r.R.toFixed(2)} kip</span>
                  {Math.abs(r.M) > 1e-6 && (
                    <span className="ml-2 font-mono tabular-nums text-muted-foreground">M = {(r.M / 12).toFixed(2)} kip-ft</span>
                  )}
                </div>
              ))}
              {!combo && <span className="self-center text-muted-foreground">envelope max |R| per support</span>}
            </div>
          )}

          {/* service fiber stresses vs. allowables (ACI 318-19 §24.5) */}
          {stress && stressDist && (
            <div className="space-y-2 border-t pt-4">
              <div className="text-[11px] uppercase tracking-wide text-muted-foreground">
                Service fiber stresses (compression +) — top & bottom along the span vs. ACI §24.5 limits
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <StressDiagram
                  title="Transfer (Pi, self-wt)"
                  stations={stressDist.transfer}
                  length={length}
                  compLimit={stress.transferCompression}
                  tenLimit={stress.transferTension}
                  compLabel={`≤ ${stress.transferCompression.toFixed(2)} ksi`}
                  tenLabel={`≥ −${stress.transferTension.toFixed(2)} ksi`}
                  cursorXFrac={cursorXFrac}
                  onHover={setCursorXFrac}
                  onExpand={() => setInspect('transfer')}
                />
                <StressDiagram
                  title="Service (Pe, total load)"
                  stations={stressDist.service}
                  length={length}
                  compLimit={stress.serviceCompression}
                  tenLimit={stress.serviceTension}
                  compLabel={`≤ ${stress.serviceCompression.toFixed(2)} ksi`}
                  tenLabel={`≥ −${stress.serviceTension.toFixed(2)} ksi`}
                  cursorXFrac={cursorXFrac}
                  onHover={setCursorXFrac}
                  onExpand={() => setInspect('service')}
                />
              </div>
            </div>
          )}

          {/* expanded inspector (spec §6.2) */}
          {inspect && (
            <DiagramInspector
              open
              onClose={() => setInspect(null)}
              quantity={inspect}
              beam={beam}
              initialComboId={comboId}
              stress={stress}
              stressDist={stressDist}
            />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
