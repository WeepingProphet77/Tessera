/**
 * Member schematic (spec §7): a small SVG elevation above the loads editor —
 * the beam line, support glyphs (pin / roller / fixed), and every load drawn
 * at its position with its case color. The single most effective validation
 * aid for positioned loads.
 */
import type { MemberLoad, Support } from '@/design/memberDesign';
import type { LoadCase } from '@/schema/loads';

const W = 640;
const H = 150;
const PAD = 28;
const BEAM_Y = 92;

/** Case color palette (cycled by case index; stable per project order). */
const CASE_COLORS = ['#3b82f6', '#f59e0b', '#10b981', '#8b5cf6', '#ef4444', '#06b6d4', '#d946ef', '#84cc16'];

export function MemberSchematic({
  L,
  loads,
  supports,
  cases,
  selfWeightKlf,
}: {
  /** Member length (ft). */
  L: number;
  loads: MemberLoad[];
  supports: Support[];
  cases: LoadCase[];
  selfWeightKlf: number;
}) {
  const sx = (xFt: number) => PAD + (L > 0 ? (Math.min(L, Math.max(0, xFt)) / L) * (W - 2 * PAD) : 0);
  const colorOf = (caseId: string) => {
    const i = cases.findIndex((c) => c.id === caseId);
    return CASE_COLORS[(i >= 0 ? i : cases.length) % CASE_COLORS.length];
  };

  // Scale distributed-load block heights by the largest |w| (incl. self-weight).
  const maxW = Math.max(
    selfWeightKlf,
    ...loads.map((ld) =>
      ld.kind === 'uniform' ? Math.abs(ld.w) : ld.kind === 'tapered' ? Math.max(Math.abs(ld.wStart), Math.abs(ld.wEnd)) : 0,
    ),
    1e-9,
  );
  const blockH = (w: number) => 6 + (Math.abs(w) / maxW) * 26;

  const supportGlyph = (s: Support) => {
    const x = sx(s.position);
    if (s.rz) {
      // Fixed: a hatched wall block.
      return (
        <g key={s.id}>
          <rect x={x - 3} y={BEAM_Y - 14} width={6} height={28} className="fill-muted-foreground/80" />
          {[-10, -2, 6].map((dy) => (
            <line key={dy} x1={x - 9} y1={BEAM_Y + dy + 6} x2={x - 3} y2={BEAM_Y + dy} className="stroke-muted-foreground" strokeWidth={1} />
          ))}
        </g>
      );
    }
    const tri = `${x},${BEAM_Y + 2} ${x - 8},${BEAM_Y + 16} ${x + 8},${BEAM_Y + 16}`;
    return (
      <g key={s.id}>
        <polygon points={tri} className="fill-muted-foreground/80" />
        {!s.dx && (
          // Roller: wheels under the triangle.
          <>
            <circle cx={x - 4} cy={BEAM_Y + 20} r={2.5} className="fill-muted-foreground" />
            <circle cx={x + 4} cy={BEAM_Y + 20} r={2.5} className="fill-muted-foreground" />
          </>
        )}
      </g>
    );
  };

  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-md border bg-card" role="img" aria-label="Member elevation schematic">
        {/* beam line */}
        <rect x={sx(0)} y={BEAM_Y - 3} width={sx(L) - sx(0)} height={6} rx={2} className="fill-foreground/70" />

        {/* supports */}
        {supports.map(supportGlyph)}

        {/* distributed / point / moment loads */}
        {loads.map((ld) => {
          const color = colorOf(ld.caseId);
          if (ld.kind === 'uniform' || ld.kind === 'tapered') {
            const w1 = ld.kind === 'uniform' ? ld.w : ld.wStart;
            const w2 = ld.kind === 'uniform' ? ld.w : ld.wEnd;
            const x1 = sx(ld.xStart);
            const x2 = sx(ld.xEnd);
            // Block outline (heights follow |w|; drawn above the beam, uplift dashed).
            const dashed = w1 < 0 || w2 < 0;
            return (
              <g key={ld.id} stroke={color} fill={color}>
                <polygon
                  points={`${x1},${BEAM_Y - 6} ${x1},${BEAM_Y - 6 - blockH(w1)} ${x2},${BEAM_Y - 6 - blockH(w2)} ${x2},${BEAM_Y - 6}`}
                  fillOpacity={0.18}
                  strokeWidth={1}
                  strokeDasharray={dashed ? '3 3' : undefined}
                />
                {[0.15, 0.5, 0.85].map((t) => {
                  const xa = x1 + (x2 - x1) * t;
                  const wa = w1 + (w2 - w1) * t;
                  const ya = BEAM_Y - 6 - blockH(wa);
                  return wa >= 0 ? (
                    <line key={t} x1={xa} y1={ya} x2={xa} y2={BEAM_Y - 7} strokeWidth={1} markerEnd="url(#load-arrow)" />
                  ) : (
                    <line key={t} x1={xa} y1={BEAM_Y - 7} x2={xa} y2={ya - 8} strokeWidth={1} markerEnd="url(#load-arrow)" />
                  );
                })}
              </g>
            );
          }
          if (ld.kind === 'point') {
            const x = sx(ld.x);
            const up = ld.P < 0;
            return (
              <g key={ld.id} stroke={color} fill={color}>
                <line x1={x} y1={up ? BEAM_Y - 8 : BEAM_Y - 40} x2={x} y2={up ? BEAM_Y - 40 : BEAM_Y - 8} strokeWidth={2} markerEnd="url(#load-arrow)" />
                <text x={x + 4} y={BEAM_Y - 42} fontSize={10} stroke="none">
                  {Math.abs(ld.P)}k{up ? '↑' : ''}
                </text>
              </g>
            );
          }
          // moment: circular arrow (CCW positive)
          const x = sx(ld.x);
          const ccw = ld.M >= 0;
          return (
            <g key={ld.id} stroke={color} fill="none">
              <path
                d={ccw ? `M ${x + 9} ${BEAM_Y - 22} A 10 10 0 1 0 ${x + 9} ${BEAM_Y - 34}` : `M ${x - 9} ${BEAM_Y - 22} A 10 10 0 1 1 ${x - 9} ${BEAM_Y - 34}`}
                strokeWidth={2}
                markerEnd="url(#load-arrow)"
              />
              <text x={x + 12} y={BEAM_Y - 36} fontSize={10} fill={color} stroke="none">
                {Math.abs(ld.M)}k-ft
              </text>
            </g>
          );
        })}

        {/* station labels */}
        <text x={sx(0)} y={H - 8} fontSize={10} textAnchor="middle" fill="var(--muted-foreground)">
          0
        </text>
        <text x={sx(L)} y={H - 8} fontSize={10} textAnchor="middle" fill="var(--muted-foreground)">
          {L} ft
        </text>
        {supports.map((s) =>
          s.position > 0.001 && s.position < L - 0.001 ? (
            <text key={s.id} x={sx(s.position)} y={H - 8} fontSize={10} textAnchor="middle" fill="var(--muted-foreground)">
              {+s.position.toFixed(2)}
            </text>
          ) : null,
        )}

        <defs>
          <marker id="load-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto" markerUnits="userSpaceOnUse">
            <path d="M0,0 L6,3 L0,6 z" fill="context-stroke" />
          </marker>
        </defs>
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
        {cases
          .filter((c) => loads.some((ld) => ld.caseId === c.id))
          .map((c) => (
            <span key={c.id} className="inline-flex items-center gap-1">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ background: colorOf(c.id) }} />
              {c.name}
            </span>
          ))}
      </figcaption>
    </figure>
  );
}
