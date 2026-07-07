/**
 * Member loads editor (spec §7): a table of load rows — kind, load case,
 * kind-specific magnitudes, positions (ft), duplicate/remove — replacing the
 * old four scalar load fields. Computed self-weight shows as a read-only first
 * row on the protected Dead case. Inline validation messages come from
 * `memberModelErrors` (zod ranges + span bounds).
 */
import { ArrowDown, CornerRightDown, MoveDown, RotateCw, Copy, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import type { MemberLoad } from '@/design/memberDesign';
import type { LoadCase } from '@/schema/loads';
import { DEAD_CASE_ID } from '@/schema/loads';

const KIND_META: Record<MemberLoad['kind'], { label: string; icon: React.ReactNode }> = {
  uniform: { label: 'Uniform', icon: <MoveDown className="h-3.5 w-3.5" aria-hidden /> },
  tapered: { label: 'Tapered', icon: <CornerRightDown className="h-3.5 w-3.5" aria-hidden /> },
  point: { label: 'Point', icon: <ArrowDown className="h-3.5 w-3.5" aria-hidden /> },
  moment: { label: 'Moment', icon: <RotateCw className="h-3.5 w-3.5" aria-hidden /> },
};

function newLoad(kind: MemberLoad['kind'], L: number, caseId: string): MemberLoad {
  const id = crypto.randomUUID();
  switch (kind) {
    case 'uniform':
      return { id, caseId, kind, w: 0.1, xStart: 0, xEnd: L };
    case 'tapered':
      return { id, caseId, kind, wStart: 0, wEnd: 0.1, xStart: 0, xEnd: L };
    case 'point':
      return { id, caseId, kind, P: 5, x: L / 2 };
    case 'moment':
      return { id, caseId, kind, M: 10, x: L / 2 };
  }
}

function NumCell({
  label,
  value,
  onChange,
  suffix,
  invalid,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  suffix: string;
  invalid?: boolean;
}) {
  return (
    <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
      <span className="whitespace-nowrap">{label}</span>
      <span className="relative">
        <Input
          type="number"
          inputMode="decimal"
          step="any"
          className={`h-7 w-[5.5rem] pr-7 text-xs ${invalid ? 'border-destructive' : ''}`}
          value={value}
          aria-label={label}
          aria-invalid={invalid || undefined}
          onChange={(e) => {
            const v = parseFloat(e.target.value);
            onChange(Number.isFinite(v) ? v : 0);
          }}
        />
        <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
          {suffix}
        </span>
      </span>
    </label>
  );
}

export function LoadsEditor({
  loads,
  L,
  cases,
  selfWeightKlf,
  errors,
  onChange,
}: {
  loads: MemberLoad[];
  /** Member length (ft). */
  L: number;
  cases: LoadCase[];
  /** Computed self-weight (klf) shown as the read-only first row. */
  selfWeightKlf: number;
  /** Per-load validation messages keyed by load id. */
  errors: Map<string, string>;
  onChange: (loads: MemberLoad[]) => void;
}) {
  const defaultCase = cases.find((c) => c.type === 'L') ?? cases[0];
  const update = (i: number, patch: Partial<MemberLoad>) =>
    onChange(loads.map((ld, idx) => (idx === i ? ({ ...ld, ...patch } as MemberLoad) : ld)));
  const add = (kind: MemberLoad['kind']) => onChange([...loads, newLoad(kind, L, defaultCase?.id ?? DEAD_CASE_ID)]);
  const duplicate = (i: number) => {
    const copy = { ...loads[i], id: crypto.randomUUID() };
    onChange([...loads.slice(0, i + 1), copy, ...loads.slice(i + 1)]);
  };
  const remove = (i: number) => onChange(loads.filter((_, idx) => idx !== i));

  const caseSelect = (ld: MemberLoad, i: number) => (
    <Select
      className="h-7 max-w-[9.5rem] text-xs"
      aria-label="Load case"
      value={ld.caseId}
      onChange={(e) => update(i, { caseId: e.target.value })}
    >
      {cases.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name} ({c.type})
        </option>
      ))}
      {!cases.some((c) => c.id === ld.caseId) && <option value={ld.caseId}>{ld.caseId} (missing)</option>}
    </Select>
  );

  return (
    <div className="space-y-2">
      {/* computed self-weight — read-only (§3.1) */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed bg-muted/30 px-3 py-2 text-xs">
        <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
          <MoveDown className="h-3.5 w-3.5" aria-hidden /> Self-weight
        </span>
        <span className="font-mono tabular-nums">{selfWeightKlf.toFixed(3)} klf</span>
        <span className="text-muted-foreground">· Dead (D) · full span · computed from section × unit weight</span>
      </div>

      {loads.map((ld, i) => {
        const err = errors.get(ld.id);
        return (
          <div key={ld.id} className={`rounded-lg border p-2 ${err ? 'border-destructive/60' : ''}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="inline-flex w-20 items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {KIND_META[ld.kind].icon}
                {KIND_META[ld.kind].label}
              </span>
              {caseSelect(ld, i)}
              {ld.kind === 'uniform' && (
                <>
                  <NumCell label="w" value={ld.w} suffix="klf" onChange={(v) => update(i, { w: v })} />
                  <NumCell label="from" value={ld.xStart} suffix="ft" invalid={!!err} onChange={(v) => update(i, { xStart: v })} />
                  <NumCell label="to" value={ld.xEnd} suffix="ft" invalid={!!err} onChange={(v) => update(i, { xEnd: v })} />
                </>
              )}
              {ld.kind === 'tapered' && (
                <>
                  <NumCell label="w₁" value={ld.wStart} suffix="klf" onChange={(v) => update(i, { wStart: v })} />
                  <NumCell label="w₂" value={ld.wEnd} suffix="klf" onChange={(v) => update(i, { wEnd: v })} />
                  <NumCell label="from" value={ld.xStart} suffix="ft" invalid={!!err} onChange={(v) => update(i, { xStart: v })} />
                  <NumCell label="to" value={ld.xEnd} suffix="ft" invalid={!!err} onChange={(v) => update(i, { xEnd: v })} />
                </>
              )}
              {ld.kind === 'point' && (
                <>
                  <NumCell label="P" value={ld.P} suffix="kip" onChange={(v) => update(i, { P: v })} />
                  <NumCell label="at" value={ld.x} suffix="ft" invalid={!!err} onChange={(v) => update(i, { x: v })} />
                </>
              )}
              {ld.kind === 'moment' && (
                <>
                  <NumCell label="M" value={ld.M} suffix="kip-ft" onChange={(v) => update(i, { M: v })} />
                  <NumCell label="at" value={ld.x} suffix="ft" invalid={!!err} onChange={(v) => update(i, { x: v })} />
                </>
              )}
              <span className="ml-auto flex items-center">
                <Button size="icon" variant="ghost" aria-label={`Duplicate load ${i + 1}`} onClick={() => duplicate(i)}>
                  <Copy />
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Remove load ${i + 1}`} onClick={() => remove(i)}>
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

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <span className="text-xs text-muted-foreground">Add load:</span>
        {(Object.keys(KIND_META) as MemberLoad['kind'][]).map((kind) => (
          <Button key={kind} size="sm" variant="outline" onClick={() => add(kind)}>
            <Plus /> {KIND_META[kind].label}
          </Button>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        w/P are gravity-positive (down; negative = uplift), M is CCW-positive; positions are ft from end I.
      </p>
    </div>
  );
}
