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

  async function shareOnWhatsApp() {
    setBusy(true);
    setBtStatus('');
    try {
      const canvas = document.createElement('canvas');
      const width = 720;
      const rowHeight = 34;
      let logo: HTMLImageElement | null = null;
      if (logoUrl) {
        logo = await new Promise<HTMLImageElement | null>((resolve) => {
          const image = new Image();
          image.crossOrigin = 'anonymous';
          image.onload = () => resolve(image);
          image.onerror = () => resolve(null);
          image.src = logoUrl;
        });
      }
      const headerOffset = logo ? 58 : 0;
      const height = 390 + headerOffset + payload.items.length * rowHeight;
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not create receipt image.');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#101820';
      if (logo) ctx.drawImage(logo, width / 2 - 23, 12, 46, 46);
      ctx.textAlign = 'center';
      ctx.font = '700 26px Arial';
      ctx.fillText(payload.shop.shopName, width / 2, 45 + headerOffset);
      ctx.font = '16px Arial';
      if (payload.shop.shopAddress) ctx.fillText(payload.shop.shopAddress, width / 2, 70 + headerOffset);
      if (payload.shop.shopPhone) ctx.fillText(`Ph: ${payload.shop.shopPhone}`, width / 2, 94 + headerOffset);
      let y = 120 + headerOffset;
      ctx.setLineDash([7, 5]); ctx.beginPath(); ctx.moveTo(28, y); ctx.lineTo(width - 28, y); ctx.stroke(); ctx.setLineDash([]);
      y += 26;
      ctx.textAlign = 'left'; ctx.font = '700 14px Arial';
      ctx.fillText(`BILL NO: #${payload.sale.receipt_number}`, 32, y);
      ctx.textAlign = 'right'; ctx.fillText('STAFF: CASHIER', width - 32, y);
      y += 22;
      ctx.textAlign = 'left'; ctx.font = '14px Arial'; ctx.fillText(`DATE: ${new Date(payload.sale.created_at).toLocaleString()}`, 32, y);
      ctx.textAlign = 'right'; ctx.fillText(`METHOD: ${payload.sale.payment_method}`, width - 32, y);
      y += 22;
      ctx.textAlign = 'left'; ctx.fillText(`Customer: ${payload.customerName || 'Walk-in customer'}`, 32, y);
      ctx.textAlign = 'right'; ctx.fillText(payload.customerPhone || '', width - 32, y);
      y += 24;
      ctx.fillStyle = '#e6ebef'; ctx.fillRect(28, y, width - 56, 25); ctx.fillStyle = '#101820';
      ctx.font = '700 14px Arial'; ctx.textAlign = 'left'; ctx.fillText('Item', 34, y + 17);
      ctx.textAlign = 'right'; ctx.fillText('Qty', 455, y + 17); ctx.fillText('Rate', 570, y + 17); ctx.fillText('Total', width - 34, y + 17);
      y += 49;
      ctx.font = '15px Arial';
      for (const item of payload.items) {
        ctx.textAlign = 'left'; ctx.fillText(item.name.slice(0, 35), 34, y);
        ctx.textAlign = 'right'; ctx.fillText(`${item.qty} ${item.unit || ''}`, 455, y);
        ctx.fillText(`${item.unitPrice}${item.rateUnit ? `/${item.rateUnit}` : ''}`, 570, y);
        ctx.font = '700 15px Arial'; ctx.fillText(String(item.lineTotal), width - 34, y); ctx.font = '15px Arial';
        y += rowHeight;
      }
      y += 4; ctx.setLineDash([7, 5]); ctx.beginPath(); ctx.moveTo(28, y); ctx.lineTo(width - 28, y); ctx.stroke(); ctx.setLineDash([]);
      y += 26;
      ctx.textAlign = 'left'; ctx.font = '14px Arial'; ctx.fillText(`Items: ${payload.items.length}`, 34, y); y += 22;
      ctx.fillText('Subtotal:', 34, y); ctx.textAlign = 'right'; ctx.fillText(money(payload.sale.subtotal, payload.shop.currency), width - 34, y); y += 22;
      if (payload.sale.discount > 0) { ctx.textAlign = 'left'; ctx.fillText('Discount:', 34, y); ctx.textAlign = 'right'; ctx.fillText(`- ${money(payload.sale.discount, payload.shop.currency)}`, width - 34, y); y += 22; }
      ctx.fillStyle = '#ddf2d8'; ctx.fillRect(28, y - 17, width - 56, 30); ctx.fillStyle = '#101820'; ctx.font = '700 20px Arial'; ctx.textAlign = 'left'; ctx.fillText('Total:', 34, y + 5); ctx.textAlign = 'right'; ctx.fillText(money(payload.sale.total, payload.shop.currency), width - 34, y + 5);
      y += 48; ctx.font = '14px Arial'; ctx.textAlign = 'center'; ctx.fillText(payload.shop.receiptFooter || 'Thank you for shopping with us!', width / 2, y);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not prepare the receipt image.');
      const file = new File([blob], `receipt-${payload.sale.receipt_number}.png`, { type: 'image/png' });
      if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
        await navigator.share({ files: [file], title: `Receipt #${payload.sale.receipt_number}`, text: `${payload.shop.shopName} receipt` });
        setBtStatus('Choose WhatsApp from the share sheet to send the full receipt image.');
      } else {
        const url = URL.createObjectURL(file);
        const link = document.createElement('a'); link.href = url; link.download = file.name; link.click(); URL.revokeObjectURL(url);
        setBtStatus('Receipt image downloaded. Attach it in WhatsApp to send it.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setBtStatus(err instanceof Error ? err.message : 'Could not share the receipt image.');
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
            <div><span>Items:</span><span>{payload.items.length}</span></div>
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
            <MessageCircle size={16} /> {busy ? 'Preparing…' : 'WhatsApp image'}
          </button>
        </div>
      </div>
    </div>
  );
}
