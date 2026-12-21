export const tones = ['red', 'yellow', 'blue', 'cyan'] as const;

export function money(n: number, currency = 'Rs.') {
  const prefix = currency === 'PKR' ? 'Rs.' : currency;
  return `${prefix} ${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

export function productTone(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash += name.charCodeAt(i);
  return tones[hash % tones.length];
}

export function categoryName(raw: unknown) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    const first = raw[0] as { name?: string } | undefined;
    return first?.name ?? null;
  }
  if (typeof raw === 'object' && raw && 'name' in raw) {
    return String((raw as { name?: string }).name ?? '') || null;
  }
  return null;
}

export function startOfDay(date = new Date()) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

export function daysAgo(n: number) {
  const next = startOfDay();
  next.setDate(next.getDate() - n);
  return next;
}

export function daysFromNow(n: number) {
  const next = startOfDay();
  next.setDate(next.getDate() + n);
  return next;
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('') || 'FX';
}

export function localIsoDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function todayIsoDate() {
  return localIsoDate();
}

export function countBillLineItems(
  unit: string | null | undefined,
  quantity: number,
  displayQty?: number | null,
  displayUnit?: string | null,
): number {
  const effectiveUnit = (displayUnit || unit || '').toLowerCase();
  if (['kg', 'gram', 'liter', 'milliliter'].includes(effectiveUnit)) {
    return quantity > 0 ? 1 : 0;
  }
  const raw = displayQty != null && displayQty > 0 ? Number(displayQty) : Number(quantity || 0);
  return Math.round(raw * 1000) / 1000;
}

export function shortUnitLabel(unit: string) {
  if (unit === 'gram') return 'g';
  if (unit === 'milliliter') return 'ml';
  if (unit === 'liter') return 'L';
  return unit;
}

export function resolveDualUnit(product: {
  unit: string;
  secondary_unit?: string | null;
  unit_conversion?: number | null;
  secondary_sale_price?: number | null;
  secondary_wholesale_price?: number | null;
}) {
  const conv = Number(product.unit_conversion ?? 1);
  if (product.secondary_unit && Number.isFinite(conv) && conv > 1 && product.secondary_unit !== product.unit) {
    return {
      primaryUnit: product.unit,
      secondaryUnit: product.secondary_unit,
      conversion: conv,
      secondarySalePrice: product.secondary_sale_price != null && Number(product.secondary_sale_price) > 0
        ? Number(product.secondary_sale_price)
        : null,
      secondaryWholesalePrice: product.secondary_wholesale_price != null && Number(product.secondary_wholesale_price) > 0
        ? Number(product.secondary_wholesale_price)
        : null,
    };
  }
  if (product.unit === 'kg') {
    return { primaryUnit: 'kg', secondaryUnit: 'gram', conversion: 1000, secondarySalePrice: null, secondaryWholesalePrice: null };
  }
  if (product.unit === 'liter') {
    return { primaryUnit: 'liter', secondaryUnit: 'milliliter', conversion: 1000, secondarySalePrice: null, secondaryWholesalePrice: null };
  }
  return null;
}

export function isMetricUnitPair(primaryUnit: string, secondaryUnit?: string | null): boolean {
  return (primaryUnit === 'kg' && secondaryUnit === 'gram')
    || (primaryUnit === 'liter' && secondaryUnit === 'milliliter');
}

/**
 * When a cashier adds an exact whole multiple of the conversion rate in a discrete secondary unit
 * (e.g. 18 pieces when 1 carton = 18 pieces), return the corresponding whole primary unit count
 * so the POS cart automatically upgrades the line to the primary unit (e.g. 1 carton).
 */
export function checkDualUnitAutoPromote(
  qty: number,
  currentUnit: string,
  primaryUnit: string,
  secondaryUnit?: string | null,
  conversion?: number | null,
): number | null {
  const conv = Number(conversion ?? 1);
  if (!secondaryUnit || conv <= 1 || currentUnit !== secondaryUnit) return null;
  if (isMetricUnitPair(primaryUnit, secondaryUnit)) return null;
  if (!Number.isFinite(qty) || qty < conv) return null;
  const ratio = qty / conv;
  const wholePrimary = Math.round(ratio);
  if (wholePrimary >= 1 && Math.abs(ratio - wholePrimary) < 0.0001) {
    return wholePrimary;
  }
  return null;
}

export function formatDualStock(
  stockPrimary: number,
  unit: string,
  secondaryUnit?: string | null,
  conversion?: number | null,
): string {
  const qty = Number(stockPrimary || 0);
  if (qty <= 0.00005) return 'Sold out';
  const conv = Number(conversion ?? 1);
  if (secondaryUnit && Number.isFinite(conv) && conv > 1 && secondaryUnit !== unit) {
    const isMetric = secondaryUnit === 'gram' || secondaryUnit === 'milliliter';
    if (isMetric) {
      return `${Number(qty.toFixed(3))} ${unit}`;
    }
    const totalSecondary = Math.round(qty * conv);
    if (totalSecondary <= 0) return 'Sold out';
    const wholePrimary = Math.floor(totalSecondary / conv);
    const remSecondary = Number((totalSecondary - wholePrimary * conv).toFixed(3));
    if (wholePrimary > 0 && remSecondary > 0) return `${wholePrimary} ${unit}, ${remSecondary} ${secondaryUnit}`;
    if (wholePrimary > 0) return `${wholePrimary} ${unit}`;
    return `${remSecondary} ${secondaryUnit}`;
  }
  return `${Number(qty.toFixed(3))} ${unit}`;
}
