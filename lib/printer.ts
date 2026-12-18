import { money } from './format.ts';
import type { Sale, ShopContext } from './types';

export type ReceiptPayload = {
  shop: Pick<ShopContext, 'shopName' | 'shopAddress' | 'shopPhone' | 'currency' | 'receiptFooter'>;
  sale: Pick<Sale, 'receipt_number' | 'created_at' | 'subtotal' | 'discount' | 'tax' | 'total' | 'payment_method' | 'credit_amount' | 'paid_amount'> & {
    id?: string;
    offline?: boolean;
    status?: Sale['status'];
    customer_id?: string | null;
    profit?: number;
    item_count?: number;
    returned_amount?: number;
  };
  items: { name: string; qty: number; returnedQty?: number; unit?: string; rateUnit?: string; unitPrice: number; lineTotal: number }[];
  customerName?: string | null;
  customerPhone?: string | null;
  cashGiven?: number;
  changeDue?: number;
};

export function summarizeReceiptItem(item: ReceiptPayload['items'][number]) {
  const returnedQty = Math.min(item.qty, Math.max(0, Number(item.returnedQty ?? 0)));
  const netQty = Math.max(0, Number((item.qty - returnedQty).toFixed(3)));
  const refundedAmount = returnedQty > 0
    ? Math.min(item.lineTotal, Math.round(item.unitPrice * returnedQty * 100) / 100)
    : 0;
  const netLineTotal = netQty <= 0
    ? 0
    : Math.max(0, Math.round((item.lineTotal - refundedAmount) * 100) / 100);
  return {
    returnedQty,
    netQty,
    refundedAmount,
    netLineTotal,
    fullyReturned: returnedQty > 0 && netQty <= 0,
    partiallyReturned: returnedQty > 0 && netQty > 0,
  };
}

type BluetoothLikeCharacteristic = {
  properties: { write?: boolean; writeWithoutResponse?: boolean; writeWithResponse?: boolean };
  writeValue?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
};

let connectedCharacteristic: BluetoothLikeCharacteristic | null = null;
let connectedPrinterName = '';

function sanitizeEscPosText(value: string): string {
  return value
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–]/g, '-')
    .replace(/×/g, 'x')
    .replace(/₨/g, 'Rs.')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function formatQtyNum(n: number): string {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(3)).toString();
}

function formatPriceNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

async function writeToConnectedPrinter(bytes: Uint8Array) {
  if (!connectedCharacteristic) await connectBluetoothPrinter();
  if (!connectedCharacteristic) throw new Error('Printer is not connected.');

  // Most BLE thermal printers negotiate a 23-byte GATT MTU (20-byte max payload).
  // Larger chunks silently drop bytes or throw GATT length errors on Android/Windows.
  const chunkSize = 20;
  try {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const chunk = bytes.slice(offset, offset + chunkSize);
      if (connectedCharacteristic.properties.writeWithoutResponse && connectedCharacteristic.writeValueWithoutResponse) {
        await connectedCharacteristic.writeValueWithoutResponse(chunk);
        await new Promise((resolve) => setTimeout(resolve, 15));
      } else if (connectedCharacteristic.writeValueWithResponse) {
        await connectedCharacteristic.writeValueWithResponse(chunk);
      } else if (connectedCharacteristic.writeValue) {
        await connectedCharacteristic.writeValue(chunk);
      } else {
        throw new Error('This printer has no supported BLE write method. Use Print / PDF or an ESC/POS BLE printer.');
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (msg.includes('disconnect') || msg.includes('gatt')) {
      connectedCharacteristic = null;
      connectedPrinterName = '';
    }
    throw err;
  }
}

function padLine(left: string, right: string, width = 32) {
  const cleanLeft = sanitizeEscPosText(left).slice(0, Math.max(1, width - right.length - 1));
  const cleanRight = sanitizeEscPosText(right);
  const spaces = Math.max(1, width - cleanLeft.length - cleanRight.length);
  return `${cleanLeft}${' '.repeat(spaces)}${cleanRight}`;
}

export function buildEscPosReceiptBytes(payload: ReceiptPayload): Uint8Array {
  const lines: string[] = [];
  const divider = '-'.repeat(32);

  lines.push(sanitizeEscPosText(payload.shop.shopName.toUpperCase()));
  if (payload.shop.shopAddress) lines.push(sanitizeEscPosText(payload.shop.shopAddress));
  if (payload.shop.shopPhone) lines.push(sanitizeEscPosText(`Tel: ${payload.shop.shopPhone}`));
  lines.push(divider);
  lines.push(`Receipt: #${payload.sale.receipt_number}`);
  lines.push(sanitizeEscPosText(`Date: ${new Date(payload.sale.created_at).toLocaleString()}`));
  if (payload.customerName || payload.customerPhone) {
    lines.push(sanitizeEscPosText(`Customer: ${payload.customerName || 'Walk-in'}${payload.customerPhone ? ` (${payload.customerPhone})` : ''}`));
  }
  lines.push(sanitizeEscPosText(`Pay: ${payload.sale.payment_method}`));
  lines.push(divider);

  for (const item of payload.items) {
    const info = summarizeReceiptItem(item);
    lines.push(sanitizeEscPosText(item.name).slice(0, 32));
    if (info.fullyReturned) {
      lines.push(padLine(`  RETURNED (${formatQtyNum(info.returnedQty)}${item.unit ? ` ${item.unit}` : ''})`, '0'));
    } else {
      const left = `  ${formatQtyNum(info.netQty)}${item.unit ? ` ${item.unit}` : ''} x ${formatPriceNum(item.unitPrice)}${item.rateUnit ? `/${item.rateUnit}` : ''}`;
      lines.push(padLine(left, formatPriceNum(info.netLineTotal)));
      if (info.partiallyReturned) {
        lines.push(sanitizeEscPosText(`  (Returned: ${formatQtyNum(info.returnedQty)}${item.unit ? ` ${item.unit}` : ''})`));
      }
    }
  }

  lines.push(divider);
  lines.push(padLine('Subtotal', money(payload.sale.subtotal, payload.shop.currency)));
  if (payload.sale.discount > 0) {
    lines.push(padLine('Discount', `-${money(payload.sale.discount, payload.shop.currency)}`));
  }
  if (payload.sale.tax > 0) {
    lines.push(padLine('Tax', money(payload.sale.tax, payload.shop.currency)));
  }
  lines.push(padLine('TOTAL', money(payload.sale.total, payload.shop.currency)));
  if ((payload.sale.returned_amount ?? 0) > 0) {
    const returned = Number(payload.sale.returned_amount ?? 0);
    lines.push(padLine('Returned', `-${money(returned, payload.shop.currency)}`));
    lines.push(padLine('Net Total', money(Math.max(0, payload.sale.total - returned), payload.shop.currency)));
  }
  if (payload.sale.credit_amount > 0) {
    lines.push(padLine('Paid', money(payload.sale.paid_amount, payload.shop.currency)));
    lines.push(padLine('Credit (Khata)', money(payload.sale.credit_amount, payload.shop.currency)));
  }
  if ((payload.cashGiven ?? 0) > 0) {
    lines.push(padLine('Cash Given', money(payload.cashGiven!, payload.shop.currency)));
    lines.push(padLine('Change Back', money(payload.changeDue ?? 0, payload.shop.currency)));
  }
  lines.push(divider);
  lines.push(sanitizeEscPosText(payload.shop.receiptFooter || 'Thank you for shopping!'));
  lines.push('Powered by FrameX POS');
  lines.push('\n\n\n');

  const encoder = new TextEncoder();
  const init = new Uint8Array([0x1b, 0x40]); // ESC @
  const body = encoder.encode(lines.join('\n'));
  const cut = new Uint8Array([0x1d, 0x56, 0x41, 0x03]); // GS V A 3

  const out = new Uint8Array(init.length + body.length + cut.length);
  out.set(init, 0);
  out.set(body, init.length);
  out.set(cut, init.length + body.length);
  return out;
}

export function isWebBluetoothSupported() {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export function getConnectedPrinterName() {
  return connectedPrinterName;
}

export async function connectBluetoothPrinter(): Promise<string> {
  if (!isWebBluetoothSupported()) {
    throw new Error('Web Bluetooth is not supported in this browser. Use Chrome/Edge on Android or desktop, or use Print Receipt.');
  }
  const nav = navigator as unknown as {
    bluetooth: {
      requestDevice: (opts: unknown) => Promise<{
        name?: string;
        addEventListener?: (event: string, cb: () => void) => void;
        gatt?: {
          connect: () => Promise<{
            getPrimaryServices: () => Promise<{
              getCharacteristics: () => Promise<BluetoothLikeCharacteristic[]>;
            }[]>;
          }>;
        };
      }>;
    };
  };

  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: [
      '000018f0-0000-1000-8000-00805f9b34fb',
      '0000ffe0-0000-1000-8000-00805f9b34fb',
      '0000ff00-0000-1000-8000-00805f9b34fb',
      '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    ],
  });

  if (!device.gatt) {
    throw new Error(`“${device.name || 'Selected device'}” is not a BLE printer. Browser Bluetooth cannot use classic Bluetooth printers; use Print / PDF or a BLE ESC/POS model.`);
  }

  device.addEventListener?.('gattserverdisconnected', () => {
    connectedCharacteristic = null;
    connectedPrinterName = '';
  });

  const server = await device.gatt.connect();
  const services = await server.getPrimaryServices();

  for (const service of services) {
    const chars = await service.getCharacteristics();
    const writable = chars.find((c) => c.properties.writeWithoutResponse || c.properties.writeWithResponse || c.properties.write);
    if (writable) {
      connectedCharacteristic = writable;
      connectedPrinterName = device.name?.trim() || 'Bluetooth printer (device name unavailable)';
      return connectedPrinterName;
    }
  }

  throw new Error(`“${device.name || 'Selected device'}” connected but has no writable BLE print channel. It may be a classic Bluetooth or unsupported printer. Use Print / PDF or a BLE ESC/POS printer.`);
}

export async function printViaBluetooth(payload: ReceiptPayload) {
  await writeToConnectedPrinter(buildEscPosReceiptBytes(payload));
}

export async function printBluetoothTestPage(shopName: string) {
  const encoder = new TextEncoder();
  const content = [
    '\x1b\x40',
    sanitizeEscPosText(shopName.toUpperCase()),
    'FrameX Bluetooth printer test',
    '--------------------------------',
    'Product name          Qty x Rate',
    'Sample Item           2 x 100',
    '--------------------------------',
    'If this prints clearly, receipts',
    'will include item name, quantity,',
    'rate and total automatically.',
    '\n\n\n\x1d\x56\x41\x03',
  ].join('\n');
  await writeToConnectedPrinter(encoder.encode(content));
}
