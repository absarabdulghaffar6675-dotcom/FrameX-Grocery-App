import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allocateBatchesFefo, computeCartTotals, computeCashChange } from '../lib/pos-math.ts';
import { buildCsv, buildExcelWorkbookXml, escapeCsvCell } from '../lib/export.ts';
import { buildEscPosReceiptBytes } from '../lib/printer.ts';
import { encodeBarcodeRuns, generateEan13Barcode, isValidEan13 } from '../lib/barcode.ts';
import { summarizeSalesWithReturns } from '../lib/sales-summary.ts';
import { checkDualUnitAutoPromote, countBillLineItems, formatDualStock, localIsoDate, resolveDualUnit, shortUnitLabel } from '../lib/format.ts';
import {
  computeNextReceiptNumber,
  enqueueOfflineSale,
  loadOfflineSalesAsSales,
  loadOfflineSnapshot,
  loadQueuedSales,
  parseReceiptSeq,
  queuedSaleToSale,
  saveOfflineSnapshot,
} from '../lib/offline-queue.ts';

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

  it('generates valid unique EAN-13 barcodes and encodes scannable SVG runs', () => {
    const first = generateEan13Barcode();
    const second = generateEan13Barcode([first]);
    assert.equal(isValidEan13(first), true);
    assert.equal(isValidEan13(second), true);
    assert.notEqual(first, second);

    const ean = encodeBarcodeRuns('8961014018233');
    assert.equal(ean.format, 'EAN-13');
    assert.equal(ean.totalWidth, 115); // 95 EAN-13 modules + 20 quiet zone
    assert.ok(ean.bars.length > 20);

    const sku = encodeBarcodeRuns('SKU-1042');
    assert.equal(sku.format, 'CODE-128');
    assert.ok(sku.totalWidth > 50);
    assert.ok(sku.bars.length > 10);
  });

  it('deducts full and partial returns from sales, profit, items, and order count', () => {
    const summary = summarizeSalesWithReturns(
      [
        {
          id: 's1', receipt_number: 'FX-000001', subtotal: 500, discount: 0, tax: 0, total: 500, profit: 100, item_count: 2,
          payment_method: 'Cash', customer_id: null, credit_amount: 0, paid_amount: 500, returned_amount: 500, status: 'returned', created_at: '2026-12-15T00:00:00Z',
        },
        {
          id: 's2', receipt_number: 'FX-000002', subtotal: 400, discount: 0, tax: 0, total: 400, profit: 80, item_count: 4,
          payment_method: 'Cash', customer_id: null, credit_amount: 0, paid_amount: 400, returned_amount: 100, status: 'partial_return', created_at: '2026-12-15T01:00:00Z',
        },
        {
          id: 's3', receipt_number: 'FX-000003', subtotal: 200, discount: 0, tax: 0, total: 200, profit: 50, item_count: 1,
          payment_method: 'Card', customer_id: null, credit_amount: 0, paid_amount: 200, returned_amount: 0, status: 'completed', created_at: '2026-12-15T02:00:00Z',
        },
      ],
      [
        { sale_id: 's2', product_name: 'Sugar', quantity: 1, line_refund: 100, returned_profit: 20 },
      ],
    );
    assert.equal(summary.activeBills, 2); // s1 (full return) is deducted
    assert.equal(summary.returnedOrders, 1);
    assert.equal(summary.partialReturnedOrders, 1);
    assert.equal(summary.netSales, 500); // 300 + 200
    assert.equal(summary.totalReturns, 600); // 500 + 100
    assert.equal(summary.netProfit, 110); // (80 - 20) + 50
    assert.equal(summary.netItems, 4); // (4 - 1) + 1
  });

  it('computes cash tendered change back and short amounts accurately', () => {
    assert.deepEqual(computeCashChange(250, 1000), { cashGiven: 1000, changeDue: 750, shortBy: 0 });
    assert.deepEqual(computeCashChange(250, 250), { cashGiven: 250, changeDue: 0, shortBy: 0 });
    assert.deepEqual(computeCashChange(250, 200), { cashGiven: 200, changeDue: 0, shortBy: 50 });
    assert.deepEqual(computeCashChange(250, 0), { cashGiven: 0, changeDue: 0, shortBy: 0 });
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

  it('formats ESC/POS receipt bytes with init, ASCII sanitization, returns, and cut commands', () => {
    const bytes = buildEscPosReceiptBytes({
      shop: {
        shopName: 'Al-Madina Mart’s',
        shopAddress: 'Lahore — Main',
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
        returned_amount: 100,
        payment_method: 'Cash',
        credit_amount: 0,
        paid_amount: 450,
      },
      items: [{ name: 'Milk 1L', qty: 1.5, unit: 'liter', rateUnit: 'L', unitPrice: 250, lineTotal: 375 }],
      cashGiven: 1000,
      changeDue: 650,
    });
    assert.equal(bytes[0], 0x1b);
    assert.equal(bytes[1], 0x40);
    const text = new TextDecoder().decode(bytes);
    assert.match(text, /AL-MADINA MART'S/);
    assert.match(text, /FX-000012/);
    assert.match(text, /1\.5 liter x 250\/L/);
    assert.match(text, /Returned/);
    assert.match(text, /Net Total/);
    assert.match(text, /Cash Given/);
    assert.match(text, /Change Back/);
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

  it('configures 14-day trial and cascade delete foreign keys in migration 010', () => {
    const sql010 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '010_trial_cascade_and_admin_cleanup.sql'), 'utf8');
    assert.match(sql010, /interval '14 days'/i);
    assert.match(sql010, /is_trial/i);
    assert.match(sql010, /references public\.profiles\(id\) on delete cascade/i);
    assert.match(sql010, /references public\.shops\(id\) on delete cascade/i);
    assert.match(sql010, /references public\.sales\(id\) on delete cascade/i);

    const sql011 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '011_require_signup_before_login.sql'), 'utf8');
    assert.match(sql011, /is_setup_complete/i);
    assert.match(sql011, /cleanup_incomplete_google_user/i);
  });

  it('isolates offline snapshots and queued receipts per user and shop, with sequential receipt numbers', () => {
    const store = new Map<string, string>();
    store.set('framex_offline_snapshot_v1', JSON.stringify({ shop: { shopName: 'Leaked Shop' } }));
    store.set('framex_offline_sales_queue_v1', JSON.stringify([{ receiptNumber: 'OFF-999' }]));

    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };

    const g = globalThis as unknown as { window?: unknown; localStorage?: typeof mockStorage };
    const prevWindow = g.window;
    const prevStorage = g.localStorage;
    g.window = {};
    g.localStorage = mockStorage;

    try {
      saveOfflineSnapshot({
        userId: 'user-a',
        shop: {
          userId: 'user-a', shopId: 'shop-a', shopName: 'Alpha Mart', shopAddress: 'Street 1',
          shopPhone: '03001112222', currency: 'PKR', ownerName: 'Ali', ownerEmail: 'ali@example.com',
          taxEnabled: false, taxRate: 0, receiptFooter: 'Thanks', logoUrl: null,
        },
        products: [],
        categories: [],
        customers: [],
        lastReceiptSeq: 48,
      });

      assert.equal(store.has('framex_offline_snapshot_v1'), false);
      assert.equal(store.has('framex_offline_sales_queue_v1'), false);
      assert.equal(loadOfflineSnapshot('user-a')?.shop.shopName, 'Alpha Mart');
      assert.equal(loadOfflineSnapshot('user-b'), null);

      const nextNo1 = computeNextReceiptNumber(48, []);
      assert.equal(nextNo1, 'FX-000049');
      assert.equal(parseReceiptSeq(nextNo1), 49);

      enqueueOfflineSale({
        localId: 'loc-1',
        shopId: 'shop-a',
        receiptNumber: nextNo1,
        createdAt: '2026-12-17T10:00:00Z',
        items: [{ product_id: 'p1', product_name: 'Rice', quantity: 2, display_qty: 2, unit: 'kg', unit_price: 250, purchase_price: 200, line_total: 500 }],
        paymentMethod: 'Cash',
        discount: 0,
        tax: 0,
        customerId: null,
        customerName: 'Bilal',
        customerPhone: '03001234567',
        creditAmount: 0,
        cashGiven: 1000,
        changeDue: 500,
        subtotal: 500,
        total: 500,
        profit: 100,
        itemCount: 2,
      });

      const nextNo2 = computeNextReceiptNumber(48, loadQueuedSales('shop-a'));
      assert.equal(nextNo2, 'FX-000050');
      assert.equal(loadQueuedSales('shop-b').length, 0);

      const savedOffline = loadOfflineSalesAsSales('shop-a');
      assert.equal(savedOffline.length, 1);
      assert.equal(savedOffline[0].receipt_number, 'FX-000049');
      assert.equal(savedOffline[0].cashGiven, 1000);
      assert.equal(savedOffline[0].changeDue, 500);
      assert.equal(savedOffline[0].items?.[0].product_name, 'Rice');
    } finally {
      g.window = prevWindow;
      g.localStorage = prevStorage;
    }
  });

  it('hardens RLS privileges, RPC subscription checks, batch returns, and HTTP security headers', () => {
    const sql016 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '016_security_hardening_and_bugfixes.sql'), 'utf8');
    assert.match(sql016, /revoke insert, update, delete on public\.sales from authenticated/i);
    assert.match(sql016, /revoke execute on function public\.deduct_product_batches_fefo/i);
    assert.match(sql016, /protect_customer_balance/i);
    assert.match(sql016, /shop_subscription_is_active/i);
    assert.match(sql016, /file_size_limit = 5242880/i);

    const nextCfg = fs.readFileSync(path.join(root, 'next.config.ts'), 'utf8');
    assert.match(nextCfg, /Content-Security-Policy/);
    assert.match(nextCfg, /X-Frame-Options/);
    assert.match(nextCfg, /X-Content-Type-Options/);
  });

  it('resolves dual-unit prices, formats split carton/piece stock cleanly, and checks 017 migration', () => {
    assert.equal(shortUnitLabel('gram'), 'g');
    assert.equal(shortUnitLabel('milliliter'), 'ml');
    assert.equal(shortUnitLabel('liter'), 'L');
    assert.equal(shortUnitLabel('carton'), 'carton');

    const dual = resolveDualUnit({
      unit: 'carton',
      secondary_unit: 'piece',
      unit_conversion: 12,
      secondary_sale_price: 100,
      secondary_wholesale_price: 92,
    });
    assert.ok(dual);
    assert.equal(dual.primaryUnit, 'carton');
    assert.equal(dual.secondaryUnit, 'piece');
    assert.equal(dual.conversion, 12);
    assert.equal(dual.secondarySalePrice, 100);
    assert.equal(dual.secondaryWholesalePrice, 92);

    assert.equal(checkDualUnitAutoPromote(18, 'piece', 'carton', 'piece', 18), 1);
    assert.equal(checkDualUnitAutoPromote(36, 'piece', 'carton', 'piece', 18), 2);
    assert.equal(checkDualUnitAutoPromote(17, 'piece', 'carton', 'piece', 18), null);
    assert.equal(checkDualUnitAutoPromote(19, 'piece', 'carton', 'piece', 18), null);
    assert.equal(checkDualUnitAutoPromote(1000, 'gram', 'kg', 'gram', 1000), null);

    const fallbackDual = resolveDualUnit({
      unit: 'carton',
      secondary_unit: 'piece',
      unit_conversion: 12,
      secondary_sale_price: null,
    });
    assert.ok(fallbackDual);
    assert.equal(fallbackDual.secondarySalePrice, null);

    assert.equal(formatDualStock(4.5, 'carton', 'piece', 12), '4 carton, 6 piece');
    // 11/12 repeating binary fraction (5/12 -> 0.416666...) must round cleanly without losing a piece
    assert.equal(formatDualStock(5 / 12, 'carton', 'piece', 12), '5 piece');
    assert.equal(formatDualStock(11 / 12, 'carton', 'piece', 12), '11 piece');
    assert.equal(formatDualStock(1 - 1 / 12 + 0.000001, 'carton', 'piece', 12), '11 piece');
    assert.equal(formatDualStock(0, 'carton', 'piece', 12), 'Sold out');
    assert.equal(formatDualStock(2.5, 'kg'), '2.5 kg');

    const sql017 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '017_dual_units.sql'), 'utf8');
    assert.match(sql017, /secondary_unit text/i);
    assert.match(sql017, /unit_conversion numeric\(12,4\)/i);
    assert.match(sql017, /secondary_sale_price numeric\(12,2\)/i);
    assert.match(sql017, /stock_quantity \+ 0\.0001 < v_qty/i);
    assert.match(sql017, /display_unit_price/i);

    const sql018 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '018_secondary_wholesale.sql'), 'utf8');
    assert.match(sql018, /secondary_wholesale_price numeric\(12,2\)/i);

    const sql019 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '019_edit_sale_returns.sql'), 'utf8');
    assert.match(sql019, /insert into public\.sale_returns/i);
    assert.match(sql019, /insert into public\.sale_return_items/i);
    assert.match(sql019, /returned_amount = round\(v_total_return_refund, 2\)/i);
    assert.match(sql019, /partial_return/i);

    const sql020 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '020_audit_hardening.sql'), 'utf8');
    assert.match(sql020, /drop function if exists public\.complete_sale/i);
    assert.match(sql020, /drop function if exists public\.edit_sale/i);
    assert.match(sql020, /protect_customer_insert_and_delete/i);
    assert.match(sql020, /products_non_negative_stock_chk/i);
    assert.match(sql020, /Invalid refund method/i);
  });

  it('formats local dates without UTC drift and counts weighted/dual-unit bill items accurately', () => {
    const earlyMorningLocal = new Date(2026, 11, 21, 0, 15, 0);
    assert.equal(localIsoDate(earlyMorningLocal), '2026-12-21');

    // Weighted loose items (e.g. Rs. 58 = 0.012 kg Dall Chana) count as 1 item
    assert.equal(countBillLineItems('kg', 0.012), 1);
    assert.equal(countBillLineItems('gram', 250), 1);
    assert.equal(countBillLineItems('liter', 1.5), 1);
    assert.equal(countBillLineItems('carton', 0.25, 3, 'piece'), 3);

    const offlineSale = queuedSaleToSale({
      localId: 'loc-dual',
      shopId: 'shop-1',
      receiptNumber: 'FX-000100',
      createdAt: '2026-12-21T00:15:00Z',
      items: [
        {
          product_id: 'p1',
          product_name: 'Juice Carton',
          quantity: 0.25,
          display_qty: 3,
          display_unit: 'piece',
          display_unit_price: 100,
          unit_price: 1200,
          purchase_price: 900,
          line_total: 300,
        },
        {
          product_id: 'p2',
          product_name: 'Dall Chana',
          quantity: 0.012,
          unit: 'kg',
          unit_price: 400,
          purchase_price: 300,
          line_total: 58,
        },
      ],
      paymentMethod: 'Cash',
      discount: 0,
      tax: 0,
      customerId: null,
      creditAmount: 0,
      subtotal: 358,
      total: 358,
      profit: 90,
      itemCount: 4,
    });
    assert.equal(offlineSale.item_count, 4);

    const sql021 = fs.readFileSync(path.join(root, 'supabase', 'migrations', '021_fix_item_count.sql'), 'utf8');
    assert.match(sql021, /in \('kg', 'gram', 'liter', 'milliliter'\)/i);
    assert.match(sql021, /update public\.sales s/i);
  });
});
