'use client';

import { Printer, X } from 'lucide-react';
import { encodeBarcodeRuns } from '../lib/barcode';
import { money } from '../lib/format';
import type { Product } from '../lib/types';

export function BarcodeLabelModal({ product, currency, onClose }: { product: Product; currency: string; onClose: () => void }) {
  const code = (product.barcode || '').trim();
  const encoded = code ? encodeBarcodeRuns(code) : null;

  return (
    <div className="modal print-overlay" onClick={onClose}>
      <div className="barcode-label-modal" onClick={(event) => event.stopPropagation()}>
        <button className="close no-print" type="button" onClick={onClose}><X /></button>
        <p className="eyebrow no-print">PRODUCT BARCODE LABEL</p>
        <div id="framex-printable-label" className="barcode-label">
          <b>{product.name}</b>
          <span className="label-price">{money(product.sale_price, currency)} / {product.unit}</span>
          {encoded ? (
            <svg
              className="barcode-svg"
              viewBox={`0 0 ${encoded.totalWidth} 52`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`Scannable ${encoded.format} barcode for ${code}`}
            >
              <rect x="0" y="0" width={encoded.totalWidth} height="52" fill="#ffffff" />
              {encoded.bars.map((bar, idx) => (
                <rect key={idx} x={bar.x} y="2" width={bar.w} height="48" fill="#000000" />
              ))}
            </svg>
          ) : (
            <p className="pos-message">This product has no barcode. Edit the product and click Auto to generate one.</p>
          )}
          <small>{code || 'No barcode'}</small>
        </div>
        <button type="button" className="green no-print" disabled={!encoded} onClick={() => window.print()}>
          <Printer size={16} /> Print label
        </button>
        <p className="label-help no-print">
          {encoded ? `${encoded.format} scannable label — prints cleanly on thermal label or A4 printers.` : 'Add or auto-generate a barcode on this product first.'}
        </p>
      </div>
    </div>
  );
}
