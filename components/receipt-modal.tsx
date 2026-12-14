'use client';
import { useState } from 'react';
import { Bluetooth, ClipboardPenLine, MessageCircle, Printer, X } from 'lucide-react';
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

  function shareOnWhatsApp() {
    const phone = (payload.customerPhone || '').replace(/\D/g, '');
    const destination = phone ? `https://wa.me/${phone.startsWith('0') ? `92${phone.slice(1)}` : phone}` : 'https://wa.me/';
    const text = [
      `${payload.shop.shopName} receipt #${payload.sale.receipt_number}`,
      ...payload.items.map((item) => `${item.name} — ${item.qty} ${item.unit || ''} — ${item.lineTotal}`),
      `Total: ${money(payload.sale.total, payload.shop.currency)}`,
      `Payment: ${payload.sale.payment_method}`,
    ].join('\n');
    window.open(`${destination}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  }

  return (
    <div className="modal print-overlay" onClick={onClose}>
      <div className="receipt-modal" onClick={(e) => e.stopPropagation()}>
        <button className="close no-print" type="button" onClick={onClose}><X /></button>
        <div className="receipt-sheet" id="framex-printable-receipt">
          {logoUrl && <img src={logoUrl} alt={payload.shop.shopName} className="receipt-logo" />}
          <h3>{payload.shop.shopName}</h3>
          {payload.shop.shopAddress && <p className="receipt-shop-detail">{payload.shop.shopAddress}</p>}
          {payload.shop.shopPhone && <p className="receipt-shop-detail">Ph: {payload.shop.shopPhone}</p>}
          <div className="receipt-rule" />
          <div className="receipt-meta">
            <span>BILL NO: #{payload.sale.receipt_number}</span>
            <span>STAFF: CASHIER</span>
            <span>DATE & TIME: {new Date(payload.sale.created_at).toLocaleString()}</span>
            <span>METHOD: {payload.sale.payment_method}</span>
          </div>
          <p className="receipt-customer"><span>Customer: {payload.customerName || 'Walk-in customer'}</span><span>{payload.customerPhone || ''}</span></p>
          <div className="receipt-rule" />
          <div className="receipt-columns receipt-column-head"><span>Item</span><span>Qty</span><span>Price</span><span>Total</span></div>
          <div className="receipt-rule" />
          <div className="receipt-items">
            {payload.items.map((item, idx) => (
              <div key={idx} className="receipt-columns receipt-item">
                <span>{item.name}</span>
                <span className="receipt-qty-unit">{item.qty} {item.unit || ''}</span>
                <span>{item.unitPrice.toLocaleString()}{item.rateUnit ? `/${item.rateUnit}` : ''}</span>
                <b>{item.lineTotal.toLocaleString()}</b>
              </div>
            ))}
          </div>
          <div className="receipt-rule" />
          <div className="receipt-totals">
            <div><span>Total items:</span><span>{payload.items.reduce((sum, item) => sum + item.qty, 0)}</span></div>
            <div><span>Subtotal:</span><span>{money(payload.sale.subtotal, payload.shop.currency)}</span></div>
            {payload.sale.discount > 0 && (
              <div><span>Discount:</span><span>- {money(payload.sale.discount, payload.shop.currency)}</span></div>
            )}
            {payload.sale.tax > 0 && (
              <div><span>Tax:</span><span>{money(payload.sale.tax, payload.shop.currency)}</span></div>
            )}
            <div className="receipt-grand"><b>Total:</b><b>{money(payload.sale.total, payload.shop.currency)}</b></div>
            <div><span>PAYMENT</span><span>{payload.sale.payment_method}</span></div>
            {payload.sale.credit_amount > 0 && (
              <div><span>Credit (Khata)</span><span>{money(payload.sale.credit_amount, payload.shop.currency)}</span></div>
            )}
          </div>
          <div className="receipt-rule" />
          <p className="receipt-foot">{payload.shop.receiptFooter}</p>
          <p className="receipt-powered">Software made by FrameX</p>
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
          <button type="button" className="bt-btn" onClick={shareOnWhatsApp} title="Send receipt on WhatsApp">
            <MessageCircle size={16} /> WhatsApp
          </button>
        </div>
      </div>
    </div>
  );
}
