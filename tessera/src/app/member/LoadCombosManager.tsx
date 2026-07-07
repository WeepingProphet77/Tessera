/**
 * Load-combinations manager (spec §7 / §4): a table of combos — name, kind,
 * factor chips, enabled toggle. Built-ins (ACI 318-19 §5.3) are read-only with
 * "duplicate to customize"; custom combos are fully editable with per-type
 * factor inputs and a live preview of the combo string ("1.2D + 1.6L + 0.5S").
 */
import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { comboFactorString, LOAD_CASE_TYPES, type LoadCombo } from '@/schema/loads';

/** Case types offered factor inputs (custom cases use type 'custom'). */
const FACTOR_TYPES = LOAD_CASE_TYPES;

export function LoadCombosManager({
  combos,
  onChange,
}: {
  combos: LoadCombo[];
  onChange: (combos: LoadCombo[]) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);

  const update = (i: number, patch: Partial<LoadCombo>) =>
    onChange(combos.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  const duplicate = (i: number) => {
    const src = combos[i];
    const copy: LoadCombo = {
      ...src,
      id: crypto.randomUUID(),
      name: `${src.name.replace(/:.*$/, '')} (custom)`,
      builtin: false,
      factors: { ...src.factors },
    };
    onChange([...combos.slice(0, i + 1), copy, ...combos.slice(i + 1)]);
    setOpenId(copy.id);
  };
  const remove = (i: number) => onChange(combos.filter((_, idx) => idx !== i));
  const add = () => {
    const combo: LoadCombo = {
      id: crypto.randomUUID(),
      name: `Custom ${combos.filter((c) => !c.builtin).length + 1}`,
      kind: 'strength',
      factors: { D: 1.2, L: 1.6 },
      builtin: false,
      enabled: true,
    };
    onChange([...combos, combo]);
    setOpenId(combo.id);
  };

  return (
    <div className="space-y-1.5">
      {combos.map((c, i) => {
        const open = openId === c.id;
        return (
          <div key={c.id} className="rounded-lg border">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1.5">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-left text-xs font-medium"
                onClick={() => setOpenId(open ? null : c.id)}
                aria-expanded={open}
                aria-label={`${open ? 'Collapse' : 'Expand'} ${c.name}`}
              >
                {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span className="max-w-[14rem] truncate">{c.name}</span>
              </button>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                  c.kind === 'strength' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                }`}
              >
                {c.kind}
              </span>
              {c.builtin && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">built-in</span>}
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{comboFactorString(c.factors)}</span>
              <span className="ml-auto flex items-center gap-1">
                <label className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" title="Disabled combos are excluded from the envelope">
                  <input
                    type="checkbox"
                    checked={c.enabled}
                    onChange={(e) => update(i, { enabled: e.target.checked })}
                    aria-label={`${c.name} enabled`}
                  />
                  on
                </label>
                <Button size="icon" variant="ghost" aria-label={`Duplicate ${c.name}`} title="Duplicate to customize" onClick={() => duplicate(i)}>
                  <Copy />
                </Button>
                {!c.builtin && (
                  <Button size="icon" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => remove(i)}>
                    <Trash2 />
                  </Button>
                )}
              </span>
            </div>

            {open && (
              <div className="space-y-2 border-t px-2 py-2">
                {c.clause && <p className="text-[11px] text-muted-foreground">{c.clause}</p>}
                {c.builtin ? (
                  <p className="text-[11px] text-muted-foreground">
                    Built-in combinations are read-only — duplicate to customize. Disabling removes it from the envelope.
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        className="h-7 w-56 text-xs"
                        value={c.name}
                        aria-label="Combination name"
                        onChange={(e) => update(i, { name: e.target.value })}
                      />
                      <Select
                        className="h-7 w-28 text-xs"
                        aria-label="Combination kind"
                        value={c.kind}
                        onChange={(e) => update(i, { kind: e.target.value as LoadCombo['kind'] })}
                      >
                        <option value="strength">strength</option>
                        <option value="service">service</option>
                      </Select>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                      {FACTOR_TYPES.map((t) => (
                        <label key={t} className="text-[10px] text-muted-foreground">
                          <span className="block text-center font-mono">{t}</span>
                          <Input
                            type="number"
                            inputMode="decimal"
                            step="any"
                            className="h-7 px-1 text-center text-xs"
                            value={c.factors[t] ?? 0}
                            aria-label={`Factor on ${t}`}
                            onChange={(e) => {
                              const v = parseFloat(e.target.value);
                              const factors = { ...c.factors };
                              if (Number.isFinite(v) && v !== 0) factors[t] = v;
                              else delete factors[t];
                              update(i, { factors });
                            }}
                          />
                        </label>
                      ))}
                    </div>
                    <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      = {comboFactorString(c.factors)}
                    </p>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
      <Button size="sm" variant="outline" onClick={add}>
        <Plus /> Add custom combination
      </Button>
    </div>
  );
}
