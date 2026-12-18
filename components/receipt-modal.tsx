'use client';
import { useState } from 'react';
import { Bluetooth, ClipboardPenLine, MessageCircle, Printer, X } from 'lucide-react';
import { money } from '../lib/format';
import { getConnectedPrinterName, isWebBluetoothSupported, printViaBluetooth, summarizeReceiptItem, type ReceiptPayload } from '../lib/printer';

export function ReceiptModal({
  payload,
  logoUrl,
  onClose,
  onEditBill,
  onReuseAsNewBill,
}: {
  payload: ReceiptPayload;
  logoUrl?: string | null;
  onClose: () => void;
  onEditBill?: () => void;
  onReuseAsNewBill?: () => void;
}) {
  const [btStatus, setBtStatus] = useState(getConnectedPrinterName() ? `Connected: ${getConnectedPrinterName()}` : '');
  const [busy, setBusy] = useState(false);

  const returnedTotal = Number(payload.sale.returned_amount ?? 0);
  const hasReturn = returnedTotal > 0 || payload.items.some((item) => (item.returnedQty ?? 0) > 0);
  const netBillTotal = Math.max(0, payload.sale.total - returnedTotal);
  const activeItemCount = payload.items.filter((item) => summarizeReceiptItem(item).netQty > 0).length;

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
    const suppliedPhone = (payload.customerPhone || '').replace(/\D/g, '');
    if (!suppliedPhone) { setBtStatus('Enter the customer phone number in POS before completing the sale.'); return; }
    const phone = suppliedPhone.startsWith('0') ? `92${suppliedPhone.slice(1)}` : suppliedPhone;
    const itemLines = payload.items.map((item) => {
      const info = summarizeReceiptItem(item);
      if (info.fullyReturned) {
        return `~${item.name}~\nRETURNED (${info.returnedQty} ${item.unit || ''}) = 0`;
      }
      if (info.partiallyReturned) {
        return `${item.name}\n${info.netQty} ${item.unit || ''} (Ret ${info.returnedQty}) × ${item.unitPrice.toLocaleString()}${item.rateUnit ? `/${item.rateUnit}` : ''} = ${info.netLineTotal.toLocaleString()}`;
      }
      return `${item.name}\n${item.qty} ${item.unit || ''} × ${item.unitPrice.toLocaleString()}${item.rateUnit ? `/${item.rateUnit}` : ''} = ${item.lineTotal.toLocaleString()}`;
    });
    const lines = [
      `*${payload.shop.shopName}*`, payload.shop.shopAddress || '', payload.shop.shopPhone ? `Ph: ${payload.shop.shopPhone}` : '',
      '────────────────', `*BILL NO:* #${payload.sale.receipt_number}`, `*DATE:* ${new Date(payload.sale.created_at).toLocaleString()}`, 'STAFF: CASHIER', `Customer: ${payload.customerName || 'Walk-in customer'}`,
      '────────────────', ...itemLines, '────────────────', `Items: ${activeItemCount}`, `Subtotal: ${money(payload.sale.subtotal, payload.shop.currency)}`,
      payload.sale.discount > 0 ? `Discount: - ${money(payload.sale.discount, payload.shop.currency)}` : '',
      payload.sale.tax > 0 ? `Tax: ${money(payload.sale.tax, payload.shop.currency)}` : '',
      hasReturn ? `Original Total: ${money(payload.sale.total, payload.shop.currency)}` : `*TOTAL: ${money(payload.sale.total, payload.shop.currency)}*`,
      hasReturn ? `Returned: - ${money(returnedTotal, payload.shop.currency)}` : '',
      hasReturn ? `*UPDATED BILL TOTAL: ${money(netBillTotal, payload.shop.currency)}*` : '',
      `Payment: ${payload.sale.payment_method}`,
      (payload.cashGiven ?? 0) > 0 ? `Cash Given: ${money(payload.cashGiven!, payload.shop.currency)}` : '',
      (payload.cashGiven ?? 0) > 0 ? `Change Back: ${money(payload.changeDue ?? 0, payload.shop.currency)}` : '',
      payload.sale.credit_amount > 0 ? `Credit (Khata): ${money(payload.sale.credit_amount, payload.shop.currency)}` : '',
      '', payload.shop.receiptFooter || 'Thank you for shopping with us!',
    ].filter(Boolean).join('\n');
    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(lines)}`, '_blank', 'noopener,noreferrer');
    setBtStatus(`WhatsApp opened for ${payload.customerPhone}. Review and press Send.`);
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
          {hasReturn && (
            <div className="receipt-return-banner">
              {netBillTotal <= 0 ? 'FULL RETURN · UPDATED BILL: Rs. 0' : `RETURN ADJUSTED · NOW YOUR BILL: ${money(netBillTotal, payload.shop.currency)}`}
            </div>
          )}
          <div className="receipt-rule" />
          <div className="receipt-columns receipt-column-head"><span>Item</span><span>Qty</span><span>Price</span><span>Total</span></div>
          <div className="receipt-rule" />
          <div className="receipt-items">
            {payload.items.map((item, idx) => {
              const info = summarizeReceiptItem(item);
              return (
                <div key={idx} className={`receipt-columns receipt-item ${info.fullyReturned ? 'is-returned' : info.partiallyReturned ? 'is-partial-return' : ''}`}>
                  <span>
                    <span className={info.fullyReturned ? 'receipt-strike' : ''}>{item.name}</span>
                    {info.fullyReturned && (
                      <small className="receipt-ret-tag">RETURNED ({info.returnedQty} {item.unit || ''})</small>
                    )}
                    {info.partiallyReturned && (
                      <small className="receipt-ret-tag">Returned {info.returnedQty} of {item.qty} {item.unit || ''}</small>
                    )}
                  </span>
                  <span className="receipt-qty-unit">{info.netQty} {item.unit || ''}</span>
                  <span>{item.unitPrice.toLocaleString()}{item.rateUnit ? `/${item.rateUnit}` : ''}</span>
                  <b>{info.netLineTotal.toLocaleString()}</b>
                </div>
              );
            })}
          </div>
          <div className="receipt-rule" />
          <div className="receipt-totals">
            <div><span>Items:</span><span>{activeItemCount}</span></div>
            <div><span>Subtotal:</span><span>{money(payload.sale.subtotal, payload.shop.currency)}</span></div>
            {payload.sale.discount > 0 && (
              <div><span>Discount:</span><span>- {money(payload.sale.discount, payload.shop.currency)}</span></div>
            )}
            {payload.sale.tax > 0 && (
              <div><span>Tax:</span><span>{money(payload.sale.tax, payload.shop.currency)}</span></div>
            )}
            {hasReturn ? (
              <>
                <div><span>Original Total:</span><span>{money(payload.sale.total, payload.shop.currency)}</span></div>
                <div><span>Returned:</span><span>- {money(returnedTotal, payload.shop.currency)}</span></div>
                <div className="receipt-grand"><b>Updated Bill Total:</b><b>{money(netBillTotal, payload.shop.currency)}</b></div>
              </>
            ) : (
              <div className="receipt-grand"><b>Total:</b><b>{money(payload.sale.total, payload.shop.currency)}</b></div>
            )}
            <div><span>PAYMENT</span><span>{payload.sale.payment_method}</span></div>
            {(payload.cashGiven ?? 0) > 0 && (
              <>
                <div><span>Cash Given:</span><span>{money(payload.cashGiven!, payload.shop.currency)}</span></div>
                <div><span>Change Back:</span><b>{money(payload.changeDue ?? 0, payload.shop.currency)}</b></div>
              </>
            )}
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
          <button type="button" className="green receipt-print-btn" onClick={() => window.print()}>
            <Printer size={15} /> Print / PDF
          </button>
          <div className="receipt-secondary-actions">
            <button
              type="button"
              className="bt-btn"
              disabled={busy || !isWebBluetoothSupported()}
              onClick={handleBluetoothPrint}
              title={isWebBluetoothSupported() ? 'Print via Bluetooth ESC/POS' : 'Requires Chrome/Edge Web Bluetooth'}
            >
              <Bluetooth size={14} /> {busy ? 'Printing…' : 'Bluetooth'}
            </button>
            <button type="button" className="bt-btn wa-btn" onClick={shareOnWhatsApp} title="Send receipt on WhatsApp">
              <MessageCircle size={14} /> WhatsApp
            </button>
            {onEditBill && (
              <button type="button" className="bt-btn" onClick={onEditBill} title="Edit this receipt and adjust inventory">
                <ClipboardPenLine size={14} /> Edit bill
              </button>
            )}
            {!onEditBill && onReuseAsNewBill && (
              <button type="button" className="bt-btn" onClick={onReuseAsNewBill} title="Copy items into a new bill">
                <ClipboardPenLine size={14} /> Reorder
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
