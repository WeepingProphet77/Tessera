import { useEffect, useRef, useState } from 'react';
import { Palette, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * Live controls for the holographic ("holo") theme. Writes three CSS variables
 * (--holo-hue / --holo-glow / --holo-grid) and a `.holo-no-motion` class onto
 * <html>, and persists the choice to localStorage. A tiny inline script in
 * index.html applies the saved values before first paint to avoid a flash.
 */

type Accent = 'cyan' | 'amber' | 'green' | 'red';

const HUES: Record<Accent, number> = { cyan: 205, amber: 75, green: 155, red: 25 };
const ACCENTS: { id: Accent; label: string }[] = [
  { id: 'cyan', label: 'Cyan' },
  { id: 'amber', label: 'Amber' },
  { id: 'green', label: 'Green' },
  { id: 'red', label: 'Red Alert' },
];

export interface HoloSettings {
  accent: Accent;
  glow: number; // 0 – 1.5 glow-intensity multiplier
  grid: number; // 0 – 1.5 ambient (grid + scanlines + light-pools) multiplier
  motion: boolean;
}

const DEFAULTS: HoloSettings = { accent: 'cyan', glow: 1, grid: 1, motion: true };
const STORAGE_KEY = 'tessera-holo-theme';

function loadSettings(): HoloSettings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<HoloSettings>) };
  } catch {
    return DEFAULTS;
  }
}

function applySettings(s: HoloSettings) {
  const root = document.documentElement;
  root.style.setProperty('--holo-hue', String(HUES[s.accent]));
  root.style.setProperty('--holo-glow', String(s.glow));
  root.style.setProperty('--holo-grid', String(s.grid));
  root.classList.toggle('holo-no-motion', !s.motion);
}

export function ThemeControls() {
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<HoloSettings>(loadSettings);
  const ref = useRef<HTMLDivElement>(null);

  // Apply + persist whenever settings change.
  useEffect(() => {
    applySettings(settings);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    } catch {
      /* storage unavailable — the live styles still apply for this session */
    }
  }, [settings]);

  // Close the popover on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const update = (patch: Partial<HoloSettings>) => setSettings((prev) => ({ ...prev, ...patch }));

  return (
    <div ref={ref} className="relative">
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="Holographic theme"
      >
        <Palette /> Theme
      </Button>

      {open && (
        <div
          className="holo-panel absolute right-0 top-full z-50 mt-2 w-64 rounded-xl bg-popover p-4 text-popover-foreground"
          role="dialog"
          aria-label="Holographic theme settings"
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="holo-text text-sm font-semibold tracking-tight">Holo Console</span>
            <button
              type="button"
              onClick={() => update(DEFAULTS)}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
              title="Reset to defaults"
            >
              <RotateCcw className="size-3" /> Reset
            </button>
          </div>

          {/* Accent hue */}
          <div className="mb-4">
            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Accent
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {ACCENTS.map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => update({ accent: id })}
                  aria-pressed={settings.accent === id}
                  className={
                    'flex items-center justify-center gap-1.5 rounded-md border px-2 py-1.5 text-xs transition-colors ' +
                    (settings.accent === id
                      ? 'border-primary bg-primary/15 text-foreground'
                      : 'border-input text-muted-foreground hover:text-foreground')
                  }
                >
                  <span
                    className="size-2.5 rounded-full"
                    style={{
                      backgroundColor: `oklch(0.8 0.13 ${HUES[id]})`,
                      boxShadow: `0 0 8px oklch(0.8 0.13 ${HUES[id]} / 0.8)`,
                    }}
                  />
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Glow intensity */}
          <SliderRow
            label="Glow"
            value={settings.glow}
            onChange={(v) => update({ glow: v })}
          />

          {/* Ambient (grid + scanlines) */}
          <SliderRow
            label="Ambient"
            value={settings.grid}
            onChange={(v) => update({ grid: v })}
          />

          {/* Motion toggle */}
          <div className="mt-3 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              Motion
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.motion}
              onClick={() => update({ motion: !settings.motion })}
              className={
                'relative h-5 w-9 rounded-full border transition-colors ' +
                (settings.motion ? 'border-primary bg-primary/30' : 'border-input bg-muted')
              }
            >
              <span
                className={
                  'absolute top-1/2 size-3.5 -translate-y-1/2 rounded-full bg-primary transition-all ' +
                  (settings.motion ? 'left-[18px]' : 'left-0.5 bg-muted-foreground')
                }
              />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SliderRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums text-foreground">{Math.round((value / 1.5) * 100)}%</span>
      </div>
      <input
        type="range"
        min={0}
        max={1.5}
        step={0.1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-input accent-primary"
        aria-label={label}
      />
    </div>
  );
}
