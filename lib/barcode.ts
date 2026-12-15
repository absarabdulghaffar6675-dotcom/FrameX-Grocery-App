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

// GS1 EAN-13 encoding tables (L = odd parity, G = even parity, R = right-hand)
const EAN_L = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011',
];
const EAN_G = [
  '0100111', '0110011', '0011011', '0100001', '0011101',
  '0111001', '0000101', '0010001', '0001001', '0010111',
];
const EAN_R = [
  '1110010', '1100110', '1101100', '1000010', '1011100',
  '1001110', '1010000', '1000100', '1001000', '1110100',
];
const EAN_PARITY = [
  'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
  'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL',
];

export function encodeEan13Bits(code: string): string {
  if (!isValidEan13(code)) throw new Error('Invalid EAN-13 code');
  const first = Number(code[0]);
  const parity = EAN_PARITY[first];
  let bits = '101';
  for (let i = 1; i <= 6; i += 1) {
    const d = Number(code[i]);
    bits += parity[i - 1] === 'L' ? EAN_L[d] : EAN_G[d];
  }
  bits += '01010';
  for (let i = 7; i <= 12; i += 1) {
    bits += EAN_R[Number(code[i])];
  }
  bits += '101';
  return bits;
}

// ISO/IEC 15417 Code 128 patterns (indices 0..106)
const CODE128_PATTERNS = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100', '10001001100',
  '10011001000', '10011000100', '10001100100', '11001001000', '11001000100', '11000100100',
  '10110011100', '10011011100', '10011001110', '10111001100', '10011101100', '10011100110',
  '11001110010', '11001011100', '11001001110', '11011100100', '11001110100', '11101101110',
  '11101001100', '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
  '11011011000', '11011000110', '11000110110', '10100011000', '10001011000', '10001000110',
  '10110001000', '10001101000', '10001100010', '11010001000', '11000101000', '11000100010',
  '10110111000', '10110001110', '10001101110', '10111011000', '10111000110', '10001110110',
  '11101110110', '11010001110', '11000101110', '11011101000', '11011100010', '11011101110',
  '11101011000', '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
  '11101111010', '11001000010', '11110001010', '10100110000', '10100001100', '10010110000',
  '10010000110', '10000101100', '10000100110', '10110010000', '10110000100', '10011010000',
  '10011000010', '10000110100', '10000110010', '11000010010', '11001010000', '11110111010',
  '11000010100', '10001111010', '10100111100', '10010111100', '10010011110', '10111100100',
  '10011110100', '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
  '11011110110', '11110110110', '10101111000', '10100011110', '10001011110', '10111101000',
  '10111100010', '11110101000', '11110100010', '10111011110', '10111101110', '11101011110',
  '11110101110', '11010000100', '11010010000', '11010011100', '1100011101011',
];

export function encodeCode128BBits(value: string): string {
  const clean = value.trim() || 'FRAMEX';
  const startB = 104;
  let checksum = startB;
  let bits = CODE128_PATTERNS[startB];

  for (let i = 0; i < clean.length; i += 1) {
    const charCode = clean.charCodeAt(i);
    const codeValue = charCode >= 32 && charCode <= 126 ? charCode - 32 : 0;
    checksum += codeValue * (i + 1);
    bits += CODE128_PATTERNS[codeValue];
  }

  bits += CODE128_PATTERNS[checksum % 103];
  bits += CODE128_PATTERNS[106];
  return bits;
}

/**
 * Encodes a product barcode as standard EAN-13 (when valid 13-digit EAN) or Code 128B.
 * Returns contiguous dark bar runs { x, w } plus total module width including quiet zones.
 */
export function encodeBarcodeRuns(raw: string): {
  format: 'EAN-13' | 'CODE-128';
  totalWidth: number;
  bars: { x: number; w: number }[];
} {
  const code = raw.trim();
  const useEan = isValidEan13(code);
  const bits = useEan ? encodeEan13Bits(code) : encodeCode128BBits(code || 'FRAMEX');
  const quietZone = 10;
  const bars: { x: number; w: number }[] = [];

  let i = 0;
  while (i < bits.length) {
    if (bits[i] === '1') {
      const start = i;
      while (i < bits.length && bits[i] === '1') i += 1;
      bars.push({ x: quietZone + start, w: i - start });
    } else {
      i += 1;
    }
  }

  return {
    format: useEan ? 'EAN-13' : 'CODE-128',
    totalWidth: bits.length + quietZone * 2,
    bars,
  };
}
