import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allocateBatchesFefo, computeCartTotals } from '../lib/pos-math.ts';
import { buildCsv, buildExcelWorkbookXml, escapeCsvCell } from '../lib/export.ts';
import { buildEscPosReceiptBytes } from '../lib/printer.ts';
import { generateEan13Barcode, isValidEan13 } from '../lib/barcode.ts';

const root = process.cwd();

describe('POS billing math', () => {
  it('computes subtotal, flat discount, tax, total, and profit accurately', () => {
    const res = computeCartTotals(
      [
        { price: 250, purchase: 200, qty: 2 },
        { price: 100, purchase: 70, qty: 1 },
      ],
      { discountType: 'flat', discountValue: 50, taxEnabled: true, taxRate: 10 },
    );
    assert.equal(res.subtotal, 600);
    assert.equal(res.discount, 50);
    assert.equal(res.tax, 55); // 10% of 550
    assert.equal(res.total, 605);
    assert.equal(res.profit, 80); // (100 + 30) - 50
    assert.equal(res.itemCount, 3);
  });

  it('caps percent discounts at 100% and never produces negative totals', () => {
    const res = computeCartTotals(
      [{ price: 120, purchase: 90, qty: 2 }],
      { discountType: 'percent', discountValue: 150, taxEnabled: false, taxRate: 18 },
    );
    assert.equal(res.subtotal, 240);
    assert.equal(res.discount, 240);
    assert.equal(res.tax, 0);
    assert.equal(res.total, 0);
  });

  it('generates valid unique EAN-13 barcodes', () => {
    const first = generateEan13Barcode();
    const second = generateEan13Barcode([first]);
    assert.equal(isValidEan13(first), true);
    assert.equal(isValidEan13(second), true);
    assert.notEqual(first, second);
  });
});

describe('FEFO batch allocation', () => {
  it('allocates earliest-expiring batches before later or non-expiring batches', () => {
    const { allocations, unallocated } = allocateBatchesFefo(
      [
        { id: 'no-exp', remaining_quantity: 10, expiry_date: null, received_at: '2026-01-01T00:00:00Z' },
        { id: 'later', remaining_quantity: 5, expiry_date: '2026-12-30', received_at: '2026-01-02T00:00:00Z' },
        { id: 'soonest', remaining_quantity: 4, expiry_date: '2026-11-15', received_at: '2026-01-05T00:00:00Z' },
      ],
      7,
    );
    assert.equal(unallocated, 0);
    assert.deepEqual(allocations, [
      { batchId: 'soonest', taken: 4 },
      { batchId: 'later', taken: 3 },
    ]);
  });
});

describe('Export & ESC/POS receipt formatting', () => {
  it('neutralizes CSV formula injection and builds multi-sheet Excel XML', () => {
    assert.equal(escapeCsvCell('=CMD()'), "'=CMD()");
    const csv = buildCsv(['Name', 'Amount'], [['=SUM(A1)', 500]]);
    assert.match(csv, /'=SUM\(A1\),500/);

    const xml = buildExcelWorkbookXml([
      { name: 'Sales', headers: ['Receipt', 'Total'], rows: [['FX-000001', 1200]] },
      { name: 'Expenses', headers: ['Title', 'Amount'], rows: [['Power', 400]] },
    ]);
    assert.match(xml, /<Worksheet ss:Name="Sales">/);
    assert.match(xml, /<Worksheet ss:Name="Expenses">/);
    assert.match(xml, /FX-000001/);
  });

  it('formats ESC/POS receipt bytes with init and cut commands', () => {
    const bytes = buildEscPosReceiptBytes({
      shop: {
        shopName: 'Al-Madina Mart',
        shopAddress: 'Lahore',
        shopPhone: '03001234567',
        currency: 'PKR',
        receiptFooter: 'Come again!',
      },
      sale: {
        receipt_number: 'FX-000012',
        created_at: '2026-12-13T10:00:00Z',
        subtotal: 500,
        discount: 50,
        tax: 0,
        total: 450,
        payment_method: 'Cash',
        credit_amount: 0,
        paid_amount: 450,
      },
      items: [{ name: 'Milk 1L', qty: 2, unitPrice: 250, lineTotal: 500 }],
    });
    assert.equal(bytes[0], 0x1b);
    assert.equal(bytes[1], 0x40);
    const text = new TextDecoder().decode(bytes);
    assert.match(text, /AL-MADINA MART/);
    assert.match(text, /FX-000012/);
    assert.match(text, /Come again!/);
  });
});

describe('Security, RLS, and PWA checks', () => {
  it('contains no service-role secret in client-side source directories', () => {
    const dirs = ['app', 'components', 'lib'];
    for (const dir of dirs) {
      const stack = [path.join(root, dir)];
      while (stack.length) {
        const current = stack.pop()!;
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) stack.push(full);
          else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
            const content = fs.readFileSync(full, 'utf8');
            assert.equal(/SERVICE_ROLE/i.test(content), false, `Found service role reference in ${full}`);
          }
        }
      }
    }
  });

  it('enables RLS on every public table across migrations', () => {
    const migDir = path.join(root, 'supabase', 'migrations');
    const sql = fs
      .readdirSync(migDir)
      .sort()
      .map((f) => fs.readFileSync(path.join(migDir, f), 'utf8'))
      .join('\n');

    const tables = [...sql.matchAll(/create table(?: if not exists)? public\.([a-z0-9_]+)/gi)].map((m) => m[1]);
    assert.ok(tables.length >= 10, 'Expected all core and production tables in migrations');
    for (const table of tables) {
      const rlsRegex = new RegExp(`alter table public\\.${table} enable row level security`, 'i');
      assert.ok(rlsRegex.test(sql), `Missing RLS enablement for public.${table}`);
    }
  });

  it('includes valid PWA manifest and service worker', () => {
    const manifestRaw = fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as { name: string; display: string; start_url: string };
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.ok(fs.existsSync(path.join(root, 'public', 'sw.js')));
  });
});
