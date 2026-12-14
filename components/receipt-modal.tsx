'use client';
import { useState } from 'react';
import { Bluetooth, ClipboardPenLine, Printer, X } from 'lucide-react';
import { money } from '../lib/format';
import { getConnectedPrinterName, isWebBluetoothSupported, printViaBluetooth, type ReceiptPayload } from '../lib/printer';

export function ReceiptModal({
  payload,
  logoUrl,
  onClose,
  onReuseAsNewBill,
}: {
  payload: ReceiptPayload;
  logoUrl?: string | null;
  onClose: () => void;
  onReuseAsNewBill?: () => void;
}) {
  const [btStatus, setBtStatus] = useState(getConnectedPrinterName() ? `Connected: ${getConnectedPrinterName()}` : '');
  const [busy, setBusy] = useState(false);

  async function handleBluetoothPrint() {
    setBusy(true);
    setBtStatus('');
    try {
      await printViaBluetooth(payload);
      setBtStatus(`Printed to ${getConnectedPrinterName()}`);
    } catch (err) {
      setBtStatus(err instanceof Error ? err.message : 'Bluetooth print failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal print-overlay" onClick={onClose}>
      <div className="receipt-modal" onClick={(e) => e.stopPropagation()}>
        <button className="close no-print" type="button" onClick={onClose}><X /></button>
        <div className="receipt-sheet" id="framex-printable-receipt">
          {logoUrl && <img src={logoUrl} alt={payload.shop.shopName} className="receipt-logo" />}
          <h3>{payload.shop.shopName}</h3>
          {payload.shop.shopAddress && <p>{payload.shop.shopAddress}</p>}
          {payload.shop.shopPhone && <p>Tel: {payload.shop.shopPhone}</p>}
          <hr />
          <div className="receipt-meta">
            <span>Receipt #{payload.sale.receipt_number}</span>
            <span>{new Date(payload.sale.created_at).toLocaleString()}</span>
          </div>
          {payload.customerName && <p className="receipt-customer">Customer: {payload.customerName}</p>}
          <hr />
          <div className="receipt-items">
            {payload.items.map((item, idx) => (
              <div key={idx} className="receipt-item">
                <span>{item.name} <small>({item.qty} × {money(item.unitPrice, payload.shop.currency)})</small></span>
                <b>{money(item.lineTotal, payload.shop.currency)}</b>
              </div>
            ))}
          </div>
          <hr />
          <div className="receipt-totals">
            <div><span>Subtotal</span><span>{money(payload.sale.subtotal, payload.shop.currency)}</span></div>
            {payload.sale.discount > 0 && (
              <div><span>Discount</span><span>-{money(payload.sale.discount, payload.shop.currency)}</span></div>
            )}
            {payload.sale.tax > 0 && (
              <div><span>Tax</span><span>{money(payload.sale.tax, payload.shop.currency)}</span></div>
            )}
            <div className="receipt-grand"><b>Total</b><b>{money(payload.sale.total, payload.shop.currency)}</b></div>
            <div><span>Payment</span><span>{payload.sale.payment_method}</span></div>
            {payload.sale.credit_amount > 0 && (
              <div><span>Credit (Khata)</span><span>{money(payload.sale.credit_amount, payload.shop.currency)}</span></div>
            )}
          </div>
          <hr />
          <p className="receipt-foot">{payload.shop.receiptFooter}</p>
          <p className="receipt-foot"><small>Powered by FrameX POS</small></p>
        </div>

        {btStatus && <p className="pos-message no-print" style={{ marginTop: 10 }}>{btStatus}</p>}

        <div className="receipt-actions no-print">
          {onReuseAsNewBill && (
            <button type="button" className="bt-btn" onClick={onReuseAsNewBill} title="Copy items into a new editable bill">
              <ClipboardPenLine size={16} /> Edit as new bill
            </button>
          )}
          <button type="button" className="green" onClick={() => window.print()}>
            <Printer size={16} /> Print / PDF
          </button>
          <button
            type="button"
            className="bt-btn"
            disabled={busy || !isWebBluetoothSupported()}
            onClick={handleBluetoothPrint}
            title={isWebBluetoothSupported() ? 'Print via Bluetooth ESC/POS' : 'Requires Chrome/Edge Web Bluetooth'}
          >
            <Bluetooth size={16} /> {busy ? 'Printing…' : 'Bluetooth'}
          </button>
        </div>
      </div>
    </div>
  );
}
