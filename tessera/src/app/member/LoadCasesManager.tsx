/**
 * Project load-cases manager (spec §7 / §3.1): a small list editor of
 * {name, type} rows. The seeded Dead case is protected (undeletable — it
 * carries computed self-weight); deleting a case that member loads reference
 * prompts to cascade-delete those loads (never silently dropped).
 */
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { DEAD_CASE_ID, LOAD_CASE_TYPES, type LoadCase, type LoadCaseType } from '@/schema/loads';

export function LoadCasesManager({
  cases,
  onChange,
  countLoadsForCase,
  removeCase,
}: {
  cases: LoadCase[];
  onChange: (cases: LoadCase[]) => void;
  /** Member loads (all members) referencing a case — drives the delete prompt. */
  countLoadsForCase: (id: string) => number;
  /** Store-side delete with cascade (returns loads removed, −1 if protected). */
  removeCase: (id: string) => number;
}) {
  const update = (i: number, patch: Partial<LoadCase>) =>
    onChange(cases.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  const add = () =>
    onChange([...cases, { id: crypto.randomUUID(), name: `Case ${cases.length + 1}`, type: 'L' }]);
  const remove = (c: LoadCase) => {
    if (c.id === DEAD_CASE_ID) return;
    const n = countLoadsForCase(c.id);
    if (n > 0) {
      const ok = window.confirm(
        `${n} load${n === 1 ? '' : 's'} reference${n === 1 ? 's' : ''} “${c.name}”. Delete the case AND those loads? (Reassign the loads to another case first to keep them.)`,
      );
      if (!ok) return;
    }
    removeCase(c.id);
  };

  return (
    <div className="space-y-2">
      {cases.map((c, i) => {
        const isProtected = c.id === DEAD_CASE_ID;
        return (
          <div key={c.id} className="flex items-center gap-2">
            <Input
              className="h-7 flex-1 text-xs"
              value={c.name}
              aria-label={`Case ${i + 1} name`}
              onChange={(e) => update(i, { name: e.target.value })}
            />
            <Select
              className="h-7 w-24 text-xs"
              aria-label={`Case ${i + 1} type`}
              value={c.type}
              onChange={(e) => update(i, { type: e.target.value as LoadCaseType })}
              disabled={isProtected}
            >
              {LOAD_CASE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
            {isProtected ? (
              <span className="w-8 text-center text-[10px] uppercase text-muted-foreground" title="Protected: carries computed self-weight">
                self-wt
              </span>
            ) : (
              <Button size="icon" variant="ghost" aria-label={`Delete case ${c.name}`} onClick={() => remove(c)}>
                <Trash2 />
              </Button>
            )}
          </div>
        );
      })}
      <Button size="sm" variant="outline" onClick={add}>
        <Plus /> Add case
      </Button>
      <p className="text-[11px] text-muted-foreground">
        Combination factors key off the case <em>type</em> (D, L, Lr, S, R, W, E, …) — renaming a case never
        breaks combinations. Self-weight is computed and rides the protected Dead case.
      </p>
    </div>
  );
}
