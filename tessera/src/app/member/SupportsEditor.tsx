/**
 * Supports editor (spec §7 / §3.3): rows of {position (ft), dx/dy/rz fixity
 * toggles} with add/remove, one-click presets (simple span, cantilever, add
 * interior support), and the §3.3 stability validation rendered inline —
 * unstable configurations never reach the solver.
 */
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { defaultSupports, type Support } from '@/design/memberDesign';

function FixityToggle({
  label,
  checked,
  onChange,
  title,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
}) {
  return (
    <label className="inline-flex items-center gap-1 text-xs" title={title}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="font-mono">{label}</span>
    </label>
  );
}

/** Short name for a fixity combination, e.g. Pin / Roller / Fixed. */
export function supportKindLabel(s: Pick<Support, 'dx' | 'dy' | 'rz'>): string {
  if (s.dx && s.dy && s.rz) return 'Fixed';
  if (s.dy && s.rz) return 'Fixed (no dx)';
  if (s.dx && s.dy) return 'Pin';
  if (s.dy) return 'Roller';
  if (s.rz) return 'Rotational';
  if (s.dx) return 'Axial only';
  return 'Free';
}

export function SupportsEditor({
  supports,
  L,
  errors,
  stability,
  onChange,
}: {
  supports: Support[];
  /** Member length (ft). */
  L: number;
  /** Per-support validation messages keyed by support id. */
  errors: Map<string, string>;
  /** §3.3 stability error, or null when the layout is stable. */
  stability: string | null;
  onChange: (supports: Support[]) => void;
}) {
  const update = (i: number, patch: Partial<Support>) =>
    onChange(supports.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const remove = (i: number) => onChange(supports.filter((_, idx) => idx !== i));
  const addInterior = () => {
    // Middle of the largest dy-support gap (or mid-member when < 2 supports).
    const dys = supports
      .filter((s) => s.dy)
      .map((s) => s.position)
      .sort((a, b) => a - b);
    let pos = L / 2;
    if (dys.length >= 2) {
      let best = 0;
      for (let i = 1; i < dys.length; i++) {
        if (dys[i] - dys[i - 1] > best) {
          best = dys[i] - dys[i - 1];
          pos = (dys[i] + dys[i - 1]) / 2;
        }
      }
    }
    onChange(
      [...supports, { id: crypto.randomUUID(), position: +pos.toFixed(3), dx: false, dy: true, rz: false }].sort(
        (a, b) => a.position - b.position,
      ),
    );
  };

  return (
    <div className="space-y-2">
      {supports.map((s, i) => {
        const err = errors.get(s.id);
        return (
          <div key={s.id} className={`rounded-lg border p-2 ${err ? 'border-destructive/60' : ''}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="w-16 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {supportKindLabel(s)}
              </span>
              <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
                at
                <span className="relative">
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    className={`h-7 w-[5.5rem] pr-6 text-xs ${err ? 'border-destructive' : ''}`}
                    value={s.position}
                    aria-label={`Support ${i + 1} position`}
                    aria-invalid={!!err || undefined}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      update(i, { position: Number.isFinite(v) ? v : 0 });
                    }}
                  />
                  <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
                    ft
                  </span>
                </span>
              </label>
              <FixityToggle label="dx" checked={s.dx} onChange={(v) => update(i, { dx: v })} title="Axial restraint" />
              <FixityToggle label="dy" checked={s.dy} onChange={(v) => update(i, { dy: v })} title="Vertical restraint" />
              <FixityToggle label="rz" checked={s.rz} onChange={(v) => update(i, { rz: v })} title="Rotational restraint (fixed end)" />
              <span className="ml-auto">
                <Button size="icon" variant="ghost" aria-label={`Remove support ${i + 1}`} onClick={() => remove(i)}>
                  <Trash2 />
                </Button>
              </span>
            </div>
            {err && (
              <p className="mt-1 text-[11px] text-destructive" role="alert">
                {err}
              </p>
            )}
          </div>
        );
      })}

      {stability && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
          Unstable member: {stability} Results are suppressed until the support set restrains rigid-body motion.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <span className="text-xs text-muted-foreground">Presets:</span>
        <Button size="sm" variant="outline" onClick={() => onChange(defaultSupports(L))}>
          Simple span
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => onChange([{ id: crypto.randomUUID(), position: 0, dx: true, dy: true, rz: true }])}
        >
          Cantilever
        </Button>
        <Button size="sm" variant="outline" onClick={addInterior}>
          <Plus /> Interior support
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Positions are ft from end I; supports need not sit at the member ends (move them inward for overhangs).
        Pin = dx+dy, roller = dy, fixed = dx+dy+rz.
      </p>
    </div>
  );
}
