/**
 * Standard reinforcement size catalog (spec §2.1).
 *
 * Strand sizes are 7-wire prestressing strand nominal areas (in²) per
 * ASTM A416; bar sizes are ASTM A615 deformed bars #3–#11. Selecting a size in
 * the layer editor fills the row's `unitArea`; the row's effective steel area is
 * `qty × unitArea`. A 'custom' choice leaves `unitArea` editable.
 */
export interface ReinfSize {
  id: string;
  /** Display label, e.g. '1/2″' or '#5'. */
  label: string;
  /** Area of ONE strand/bar (in²). */
  unitArea: number;
}

/** 7-wire prestressing strand sizes (nominal area, in²). */
export const STRAND_SIZES: ReinfSize[] = [
  { id: 'strand-3/8', label: '3/8″', unitArea: 0.085 },
  { id: 'strand-7/16', label: '7/16″', unitArea: 0.115 },
  { id: 'strand-1/2', label: '1/2″', unitArea: 0.153 },
  { id: 'strand-1/2S', label: '1/2″ special', unitArea: 0.167 },
  { id: 'strand-0.6', label: '0.6″', unitArea: 0.217 },
];

/** ASTM deformed bar sizes #3–#11 (nominal area, in²). */
export const BAR_SIZES: ReinfSize[] = [
  { id: 'bar-3', label: '#3', unitArea: 0.11 },
  { id: 'bar-4', label: '#4', unitArea: 0.2 },
  { id: 'bar-5', label: '#5', unitArea: 0.31 },
  { id: 'bar-6', label: '#6', unitArea: 0.44 },
  { id: 'bar-7', label: '#7', unitArea: 0.6 },
  { id: 'bar-8', label: '#8', unitArea: 0.79 },
  { id: 'bar-9', label: '#9', unitArea: 1.0 },
  { id: 'bar-10', label: '#10', unitArea: 1.27 },
  { id: 'bar-11', label: '#11', unitArea: 1.56 },
];

/** Catalog for a layer kind ('strand' → strand sizes, 'mild' → bar sizes). */
export function sizesForKind(kind: 'mild' | 'strand'): ReinfSize[] {
  return kind === 'strand' ? STRAND_SIZES : BAR_SIZES;
}

/** Look up a size by id across both catalogs. */
export function sizeById(id: string | undefined): ReinfSize | undefined {
  if (!id) return undefined;
  return STRAND_SIZES.find((s) => s.id === id) ?? BAR_SIZES.find((s) => s.id === id);
}

/**
 * Display label for a row's unit size: the catalog label when `sizeId` matches,
 * otherwise the unit area itself (custom size), otherwise null (legacy lumped
 * row with no per-unit data).
 */
export function sizeLabel(row: { sizeId?: string; unitArea?: number }): string | null {
  const cat = sizeById(row.sizeId);
  if (cat) return cat.label;
  if (row.unitArea != null) return `${row.unitArea} in²`;
  return null;
}
