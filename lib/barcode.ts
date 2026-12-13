export function computeEan13CheckDigit(first12: string): string {
  const digits = first12.replace(/\D/g, '');
  if (digits.length !== 12) throw new Error('EAN-13 base must have 12 digits');
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const n = Number(digits[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  const mod = sum % 10;
  return String(mod === 0 ? 0 : 10 - mod);
}

export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  return computeEan13CheckDigit(code.slice(0, 12)) === code[12];
}

/**
 * Generates a unique GS1 in-store EAN-13 barcode (prefix 200) with a valid check digit.
 */
export function generateEan13Barcode(existing?: Iterable<string | null | undefined>): string {
  const taken = new Set<string>();
  if (existing) {
    for (const item of existing) {
      if (item) taken.add(item.trim());
    }
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const body = String(Math.floor(100_000_000 + Math.random() * 900_000_000));
    const base12 = `200${body}`;
    const full = `${base12}${computeEan13CheckDigit(base12)}`;
    if (!taken.has(full)) return full;
  }
  const fallback12 = `200${String(Date.now()).slice(-9)}`;
  return `${fallback12}${computeEan13CheckDigit(fallback12)}`;
}
