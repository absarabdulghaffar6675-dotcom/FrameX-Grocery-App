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

export function todayIsoDate() {
  return new Date().toISOString().slice(0, 10);
}
