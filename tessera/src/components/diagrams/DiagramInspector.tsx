/**
 * Expanded diagram inspector (spec §6.2): a large modal view of one member
 * diagram with real axes (station ticks in ft, value ticks + gridlines + unit),
 * min/max annotations, support markers, a position slider synced with pointer
 * scrubbing, and a data-rich readout at the cursor (x, V, M, Δ, θ, N, and the
 * top/bottom fiber stresses when prestress data exists), plus the support
 * reactions table for the force quantities.
 *
 * Built on the same solved diagram data as the small cards; demands (V/M/Δ/θ/N)
 * scale by the selected gravity combination, fiber stresses stay at service.
 */
import { useMemo, useState } from 'react';
import { Modal } from '@/components/ui/modal';
import { buildDiagramGeometry } from './forceDiagramGeometry';
import { interpolateDiagram, type DiagramPoint, type SupportReaction } from '@/fea/feaDiagrams';
import type { AssembledBeam } from '@/fea/feaDiagrams';
import type { StressStation } from '@/engine/designChecks/serviceStresses';
import { MEMBER_LOAD_COMBOS, memberLoadFactor } from '@/engine/loadCombinations';
import type { MemberStressInputs } from '@/components/results/MemberForceDiagrams';

export type InspectorQuantity = 'shear' | 'moment' | 'deflection' | 'transfer' | 'service';

const QUANTITY_META: Record<
  InspectorQuantity,
  { title: string; unit: string; digits: number; colorClass: string }
> = {
  shear: { title: 'Shear V', unit: 'kip', digits: 2, colorClass: 'text-sky-600 dark:text-sky-400' },
  moment: { title: 'Moment M', unit: 'kip-ft', digits: 2, colorClass: 'text-primary' },
  deflection: { title: 'Deflection Δ', unit: 'in', digits: 3, colorClass: 'text-emerald-600 dark:text-emerald-400' },
  transfer: { title: 'Fiber stresses — transfer (Pi, self-wt)', unit: 'ksi', digits: 3, colorClass: 'text-primary' },
  service: { title: 'Fiber stresses — service (Pe, total)', unit: 'ksi', digits: 3, colorClass: 'text-primary' },
};

const W = 900;
const H = 420;
const PAD = 56;

const scaleValues = (pts: DiagramPoint[], k: number): DiagramPoint[] =>
  pts.map((p) => ({ x: p.x, value: p.value * k }));

/** A 'nice' 1/2/5 step so tick labels land on round numbers. */
function niceStep(rough: number): number {
  if (!(rough > 0)) return 1;
  const mag = 10 ** Math.floor(Math.log10(rough));
  for (const m of [1, 2, 5, 10]) if (rough <= m * mag) return m * mag;
  return 10 * mag;
}

export function DiagramInspector({
  open,
  onClose,
  quantity,
  diagram,
  reactions,
  loads,
  initialComboId,
  stress,
  stressDist,
}: {
  open: boolean;
  onClose: () => void;
  quantity: InspectorQuantity;
  /** Solved member diagrams (in, kip, kip-in, rad). */
  diagram: AssembledBeam;
  reactions: SupportReaction[];
  /** Dead/live components (kip/in) → enables the combination selector. */
  loads?: { dead: number; live: number };
  initialComboId?: string;
  /** Prestress/section data (fiber-stress readout + stress charts). */
  stress?: MemberStressInputs;
  stressDist?: { transfer: StressStation[]; service: StressStation[] } | null;
}) {
  const [comboId, setComboId] = useState(initialComboId ?? 'service');
  const [cursorFrac, setCursorFrac] = useState(0.5);

  const combo = MEMBER_LOAD_COMBOS.find((c) => c.id === comboId) ?? MEMBER_LOAD_COMBOS[0];
  const factor = loads ? memberLoadFactor(combo.combination, loads.dead, loads.live) : 1;
  const meta = QUANTITY_META[quantity];
  const isStress = quantity === 'transfer' || quantity === 'service';
  const L = diagram.length;
  const lengthFt = L / 12;

  // Display-unit series for the plotted quantity (stress stages keep service level).
  const series = useMemo(() => {
    switch (quantity) {
      case 'shear':
        return scaleValues(diagram.shear, factor);
      case 'moment':
        return scaleValues(diagram.moment, factor / 12);
      case 'deflection':
        return scaleValues(diagram.deflection, factor);
      default:
        return [];
    }
  }, [quantity, diagram, factor]);

  const x = cursorFrac * L;
  const readout = {
    xFt: x / 12,
    V: interpolateDiagram(diagram.shear, x) * factor,
    Mft: (interpolateDiagram(diagram.moment, x) / 12) * factor,
    defl: interpolateDiagram(diagram.deflection, x) * factor,
    theta: interpolateDiagram(diagram.rotation, x) * factor,
    N: interpolateDiagram(diagram.axial, x) * factor,
  };
  const stressAt = (stations: StressStation[] | undefined) =>
    stations && stations.length
      ? {
          top: interpolateDiagram(stations.map((s) => ({ x: s.x, value: s.top })), x),
          bottom: interpolateDiagram(stations.map((s) => ({ x: s.x, value: s.bottom })), x),
        }
      : null;
  const transferAt = stressAt(stressDist?.transfer);
  const serviceAt = stressAt(stressDist?.service);

  // x-axis ticks on round ft stations.
  const xStepFt = niceStep(lengthFt / 8);
  const xTicksFt: number[] = [];
  for (let t = 0; t <= lengthFt + 1e-9; t += xStepFt) xTicksFt.push(t);
  if (xTicksFt[xTicksFt.length - 1] < lengthFt - 1e-9) xTicksFt.push(lengthFt);

  const supportsX = reactions.map((r) => r.x);

  const handlePointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    setCursorFrac(Math.min(1, Math.max(0, (px - PAD) / (W - 2 * PAD))));
  };

  // Fine keyboard step ≈ one station (or 0.1 ft, whichever is coarser); Shift ×10.
  const fineStep = Math.max(0.1 / Math.max(lengthFt, 0.1), 1 / 400);
  const onSliderKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!e.shiftKey) return;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    setCursorFrac((f) => Math.min(1, Math.max(0, f + dir * fineStep * 10)));
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span>
          {meta.title}
          <span className="ml-2 font-normal text-muted-foreground">
            {isStress ? 'service level (unfactored)' : combo.label}
          </span>
        </span>
      }
    >
      <div className="space-y-4">
        {/* combination selector (demands only; stresses stay at service) */}
        {loads && !isStress && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Load combination:</span>
            <div className="inline-flex overflow-hidden rounded-md border">
              {MEMBER_LOAD_COMBOS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setComboId(c.id)}
                  title={c.clause}
                  className={`px-2.5 py-1 font-mono transition-colors ${
                    c.id === comboId ? 'bg-primary text-primary-foreground' : 'bg-card hover:bg-muted'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {!combo.service && <span className="text-muted-foreground">factored ×{factor.toFixed(2)}</span>}
          </div>
        )}

        {isStress && stressDist ? (
          <StressInspectorChart
            stations={quantity === 'transfer' ? stressDist.transfer : stressDist.service}
            length={L}
            compLimit={quantity === 'transfer' ? stress?.transferCompression ?? 0 : stress?.serviceCompression ?? 0}
            tenLimit={quantity === 'transfer' ? stress?.transferTension ?? 0 : stress?.serviceTension ?? 0}
            xTicksFt={xTicksFt}
            supportsX={supportsX}
            cursorFrac={cursorFrac}
            onPointer={handlePointer}
          />
        ) : (
          <ForceInspectorChart
            points={series}
            length={L}
            unit={meta.unit}
            digits={meta.digits}
            colorClass={meta.colorClass}
            xTicksFt={xTicksFt}
            supportsX={supportsX}
            cursorFrac={cursorFrac}
            onPointer={handlePointer}
          />
        )}

        {/* position slider */}
        <div className="flex items-center gap-3">
          <span className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">0 ft</span>
          <input
            type="range"
            className="w-full accent-[var(--primary)]"
            min={0}
            max={1}
            step={fineStep}
            value={cursorFrac}
            onChange={(e) => setCursorFrac(parseFloat(e.target.value))}
            onKeyDown={onSliderKey}
            aria-label="Station along the span"
          />
          <span className="whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
            {lengthFt.toFixed(1)} ft
          </span>
        </div>

        {/* readout at the cursor */}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border bg-muted/30 p-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
          <ReadoutItem label="Station x" value={`${readout.xFt.toFixed(2)} ft`} />
          <ReadoutItem label="Shear V" value={`${readout.V.toFixed(2)} kip`} className="text-sky-600 dark:text-sky-400" />
          <ReadoutItem label="Moment M" value={`${readout.Mft.toFixed(2)} kip-ft`} className="text-primary" />
          <ReadoutItem label="Deflection Δ" value={`${readout.defl.toFixed(3)} in`} className="text-emerald-600 dark:text-emerald-400" />
          <ReadoutItem label="Slope θ" value={`${readout.theta.toExponential(3)} rad`} />
          <ReadoutItem label="Axial N" value={`${readout.N.toFixed(2)} kip`} />
          {transferAt && (
            <ReadoutItem
              label="Transfer top / bot"
              value={`${transferAt.top.toFixed(3)} / ${transferAt.bottom.toFixed(3)} ksi`}
            />
          )}
          {serviceAt && (
            <ReadoutItem
              label="Service top / bot"
              value={`${serviceAt.top.toFixed(3)} / ${serviceAt.bottom.toFixed(3)} ksi`}
            />
          )}
        </dl>

        {/* support reactions (force quantities) */}
        {!isStress && reactions.length > 0 && (
          <div>
            <div className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">Support reactions</div>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="py-1 pr-4 font-medium">Support</th>
                  <th className="py-1 pr-4 font-medium">Position</th>
                  <th className="py-1 pr-4 font-medium">Rᵧ</th>
                  <th className="py-1 font-medium">M (fixed)</th>
                </tr>
              </thead>
              <tbody className="font-mono tabular-nums">
                {reactions.map((r, i) => (
                  <tr key={r.nodeId} className="border-b border-border/50">
                    <td className="py-1 pr-4">{i + 1}</td>
                    <td className="py-1 pr-4">{(r.x / 12).toFixed(2)} ft</td>
                    <td className="py-1 pr-4">{(r.fy * factor).toFixed(2)} kip</td>
                    <td className="py-1">{Math.abs(r.mz) > 1e-6 ? `${((r.mz / 12) * factor).toFixed(2)} kip-ft` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}

function ReadoutItem({ label, value, className = '' }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

/** Support glyph: a small triangle sitting under the baseline. */
function SupportMarker({ px, y }: { px: number; y: number }) {
  return (
    <polygon
      points={`${px},${y} ${px - 7},${y + 12} ${px + 7},${y + 12}`}
      className="fill-muted-foreground/70"
      aria-hidden
    />
  );
}

function ForceInspectorChart({
  points,
  length,
  unit,
  digits,
  colorClass,
  xTicksFt,
  supportsX,
  cursorFrac,
  onPointer,
}: {
  points: DiagramPoint[];
  length: number;
  unit: string;
  digits: number;
  colorClass: string;
  xTicksFt: number[];
  supportsX: number[];
  cursorFrac: number;
  onPointer: (e: React.PointerEvent<SVGSVGElement>) => void;
}) {
  const g = buildDiagramGeometry(points, length, W, H, PAD);
  const maxAbs = Math.max(1e-12, ...points.map((p) => Math.abs(p.value)));
  const yTicks = [-maxAbs, -maxAbs / 2, 0, maxAbs / 2, maxAbs];

  let minPt = points[0];
  let maxPt = points[0];
  for (const p of points) {
    if (!minPt || p.value < minPt.value) minPt = p;
    if (!maxPt || p.value > maxPt.value) maxPt = p;
  }

  const cursorX = cursorFrac * length;
  const cursorV = interpolateDiagram(points, cursorX);

  const annotate = (p: DiagramPoint, above: boolean) =>
    Math.abs(p.value) > 1e-9 && (
      <g key={above ? 'max' : 'min'}>
        <circle cx={g.scaleX(p.x)} cy={g.scaleY(p.value)} r={3.5} className="fill-current" />
        <text
          x={Math.min(Math.max(g.scaleX(p.x) + 8, PAD), W - PAD)}
          y={g.scaleY(p.value) + (above ? -8 : 14)}
          textAnchor={g.scaleX(p.x) > W - 140 ? 'end' : 'start'}
          className="fill-current font-mono text-[12px]"
        >
          {above ? 'max' : 'min'} {p.value.toFixed(digits)} {unit} @ {(p.x / 12).toFixed(1)} ft
        </text>
      </g>
    );

  return (
    <div className={colorClass}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none rounded-md border bg-card"
        role="img"
        aria-label="Expanded diagram"
        onPointerMove={(e) => e.buttons > 0 && onPointer(e)}
        onPointerDown={onPointer}
      >
        {/* gridlines + ticks */}
        {xTicksFt.map((t) => (
          <g key={`x${t}`}>
            <line x1={g.scaleX(t * 12)} y1={PAD} x2={g.scaleX(t * 12)} y2={H - PAD} stroke="var(--border)" strokeWidth={0.5} />
            <text x={g.scaleX(t * 12)} y={H - PAD + 18} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">
              {+t.toFixed(2)}
            </text>
          </g>
        ))}
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={PAD} y1={g.scaleY(t)} x2={W - PAD} y2={g.scaleY(t)} stroke="var(--border)" strokeWidth={0.5} />
            <text x={PAD - 8} y={g.scaleY(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted-foreground)">
              {Math.abs(t) >= 1000 ? t.toFixed(0) : +t.toFixed(digits)}
            </text>
          </g>
        ))}
        <text x={W / 2} y={H - 10} textAnchor="middle" fontSize={12} fill="var(--muted-foreground)">
          Station x (ft)
        </text>
        <text x={16} y={H / 2} textAnchor="middle" fontSize={12} fill="var(--muted-foreground)" transform={`rotate(-90, 16, ${H / 2})`}>
          {unit}
        </text>

        {/* zero axis */}
        <line x1={PAD} y1={g.baselineY} x2={W - PAD} y2={g.baselineY} stroke="var(--foreground)" strokeWidth={1.2} />

        <path d={g.area} className="fill-current opacity-15" />
        <path d={g.line} className="stroke-current" strokeWidth={2} fill="none" />

        {/* min/max annotations */}
        {maxPt && annotate(maxPt, true)}
        {minPt && minPt !== maxPt && annotate(minPt, false)}

        {/* support markers */}
        {supportsX.map((sx) => (
          <SupportMarker key={sx} px={g.scaleX(sx)} y={g.baselineY} />
        ))}

        {/* cursor */}
        <line x1={g.scaleX(cursorX)} y1={PAD / 2} x2={g.scaleX(cursorX)} y2={H - PAD + 6} className="stroke-current opacity-40" strokeWidth={1} strokeDasharray="4 4" />
        <circle cx={g.scaleX(cursorX)} cy={g.scaleY(cursorV)} r={4.5} className="fill-current" />
        <text
          x={Math.min(Math.max(g.scaleX(cursorX) + 8, PAD), W - PAD)}
          y={g.scaleY(cursorV) < g.baselineY ? g.scaleY(cursorV) - 10 : g.scaleY(cursorV) + 18}
          textAnchor={g.scaleX(cursorX) > W - 120 ? 'end' : 'start'}
          className="fill-current font-mono text-[12px]"
        >
          {cursorV.toFixed(digits)} {unit}
        </text>
      </svg>
    </div>
  );
}

function StressInspectorChart({
  stations,
  length,
  compLimit,
  tenLimit,
  xTicksFt,
  supportsX,
  cursorFrac,
  onPointer,
}: {
  stations: StressStation[];
  length: number;
  compLimit: number;
  tenLimit: number;
  xTicksFt: number[];
  supportsX: number[];
  cursorFrac: number;
  onPointer: (e: React.PointerEvent<SVGSVGElement>) => void;
}) {
  const top = stations.map((p) => ({ x: p.x, value: p.top }));
  const bottom = stations.map((p) => ({ x: p.x, value: p.bottom }));
  const vals = [...top, ...bottom].map((p) => p.value).concat([compLimit, -tenLimit, 0]);
  const hi = Math.max(...vals);
  const lo = Math.min(...vals);
  const padV = (hi - lo) * 0.1 || 1;
  const dHi = hi + padV;
  const dLo = lo - padV;

  const sx = (x: number) => (length > 0 ? PAD + (x / length) * (W - 2 * PAD) : PAD);
  const sy = (v: number) => PAD + ((dHi - v) / (dHi - dLo)) * (H - 2 * PAD);
  const path = (pts: DiagramPoint[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)} ${sy(p.value).toFixed(1)}`).join(' ');

  const nY = 6;
  const yTicks = Array.from({ length: nY + 1 }, (_, i) => dLo + ((dHi - dLo) * i) / nY);
  const cursorX = cursorFrac * length;
  const curTop = interpolateDiagram(top, cursorX);
  const curBot = interpolateDiagram(bottom, cursorX);

  return (
    <div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none rounded-md border bg-card"
        role="img"
        aria-label="Expanded fiber-stress diagram"
        onPointerMove={(e) => e.buttons > 0 && onPointer(e)}
        onPointerDown={onPointer}
      >
        {xTicksFt.map((t) => (
          <g key={`x${t}`}>
            <line x1={sx(t * 12)} y1={PAD} x2={sx(t * 12)} y2={H - PAD} stroke="var(--border)" strokeWidth={0.5} />
            <text x={sx(t * 12)} y={H - PAD + 18} textAnchor="middle" fontSize={11} fill="var(--muted-foreground)">
              {+t.toFixed(2)}
            </text>
          </g>
        ))}
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={PAD} y1={sy(t)} x2={W - PAD} y2={sy(t)} stroke="var(--border)" strokeWidth={0.5} />
            <text x={PAD - 8} y={sy(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted-foreground)">
              {t.toFixed(2)}
            </text>
          </g>
        ))}
        <text x={W / 2} y={H - 10} textAnchor="middle" fontSize={12} fill="var(--muted-foreground)">
          Station x (ft)
        </text>
        <text x={16} y={H / 2} textAnchor="middle" fontSize={12} fill="var(--muted-foreground)" transform={`rotate(-90, 16, ${H / 2})`}>
          ksi (compression +)
        </text>

        {/* zero axis + allowable limits */}
        <line x1={PAD} y1={sy(0)} x2={W - PAD} y2={sy(0)} stroke="var(--foreground)" strokeWidth={1.2} />
        <line x1={PAD} y1={sy(compLimit)} x2={W - PAD} y2={sy(compLimit)} className="stroke-red-500/70" strokeWidth={1} strokeDasharray="5 4" />
        <text x={W - PAD} y={sy(compLimit) - 5} textAnchor="end" fontSize={11} className="fill-red-500/90">
          ≤ {compLimit.toFixed(2)} ksi (compression)
        </text>
        <line x1={PAD} y1={sy(-tenLimit)} x2={W - PAD} y2={sy(-tenLimit)} className="stroke-red-500/70" strokeWidth={1} strokeDasharray="5 4" />
        <text x={W - PAD} y={sy(-tenLimit) + 14} textAnchor="end" fontSize={11} className="fill-red-500/90">
          ≥ −{tenLimit.toFixed(2)} ksi (tension)
        </text>

        <path d={path(top)} className="stroke-sky-600 dark:stroke-sky-400" strokeWidth={2} fill="none" />
        <path d={path(bottom)} className="stroke-primary" strokeWidth={2} fill="none" />

        {supportsX.map((s) => (
          <SupportMarker key={s} px={sx(s)} y={H - PAD} />
        ))}

        {/* cursor */}
        <line x1={sx(cursorX)} y1={PAD / 2} x2={sx(cursorX)} y2={H - PAD + 6} className="stroke-muted-foreground/50" strokeWidth={1} strokeDasharray="4 4" />
        <circle cx={sx(cursorX)} cy={sy(curTop)} r={4} className="fill-sky-600 dark:fill-sky-400" />
        <circle cx={sx(cursorX)} cy={sy(curBot)} r={4} className="fill-primary" />

        {/* legend */}
        <text x={PAD} y={PAD - 8} fontSize={12} className="fill-sky-600 dark:fill-sky-400">
          ■ top fiber {curTop.toFixed(3)} ksi
        </text>
        <text x={PAD + 200} y={PAD - 8} fontSize={12} className="fill-primary">
          ■ bottom fiber {curBot.toFixed(3)} ksi
        </text>
      </svg>
    </div>
  );
}
