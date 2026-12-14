'use client';

import { Printer, X } from 'lucide-react';
import { money } from '../lib/format';
import type { Product } from '../lib/types';

function bars(value: string) {
  return Array.from(value || 'FRAME X').map((char, index) => ({
    id: `${char}-${index}`,
    width: 1 + (char.charCodeAt(0) % 4),
    dark: index % 3 !== 1,
  }));
}

export function BarcodeLabelModal({ product, currency, onClose }: { product: Product; currency: string; onClose: () => void }) {
  const code = product.barcode || 'No barcode';
  return <div className="modal print-overlay" onClick={onClose}>
    <div className="barcode-label-modal" onClick={(event) => event.stopPropagation()}>
      <button className="close no-print" type="button" onClick={onClose}><X /></button>
      <p className="eyebrow no-print">PRODUCT BARCODE LABEL</p>
      <div id="framex-printable-label" className="barcode-label">
        <b>{product.name}</b>
        <span className="label-price">{money(product.sale_price, currency)} / {product.unit}</span>
        <div className="barcode-bars" aria-label={code}>{bars(code).map((bar) => <i key={bar.id} className={bar.dark ? '' : 'gap'} style={{ width: bar.width }} />)}</div>
        <small>{code}</small>
      </div>
      <button type="button" className="green no-print" onClick={() => window.print()}><Printer size={16} /> Print label</button>
      <p className="label-help no-print">Choose your thermal-label printer in the print dialog. The label includes product name, barcode, price and unit.</p>
    </div>
  </div>;
}
