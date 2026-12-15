'use client';

import { useState } from 'react';
import { Printer, X } from 'lucide-react';
import { encodeBarcodeRuns } from '../lib/barcode';
import { money } from '../lib/format';
import type { Product } from '../lib/types';

export function BarcodeLabelModal({
  products,
  currency,
  onClose,
}: {
  products: Product[];
  currency: string;
  onClose: () => void;
}) {
  const [copies, setCopies] = useState<Record<string, number>>(() =>
    Object.fromEntries(products.map((p) => [p.id, 1])),
  );

  const printableLabels = products.flatMap((product) => {
    const code = (product.barcode || '').trim();
    if (!code) return [];
    const encoded = encodeBarcodeRuns(code);
    const count = Math.max(1, Math.min(30, copies[product.id] ?? 1));
    return Array.from({ length: count }, (_, idx) => ({
      key: `${product.id}-${idx}`,
      product,
      code,
      encoded,
    }));
  });

  const missingCount = products.filter((p) => !(p.barcode || '').trim()).length;

  return (
    <div className="modal print-overlay" onClick={onClose}>
      <div className="barcode-label-modal multi" onClick={(event) => event.stopPropagation()}>
        <button className="close no-print" type="button" onClick={onClose}><X /></button>
        <p className="eyebrow no-print">
          {products.length > 1 ? `BATCH BARCODE LABELS (${printableLabels.length})` : 'PRODUCT BARCODE LABEL'}
        </p>

        {products.length > 1 && (
          <div className="label-copies-bar no-print">
            {products.map((p) => (
              <div key={p.id} className="label-copy-chip">
                <span>{p.name}</span>
                <input
                  type="number"
                  min="1"
                  max="30"
                  aria-label={`${p.name} label copies`}
                  value={copies[p.id] ?? 1}
                  onChange={(e) => setCopies({ ...copies, [p.id]: Math.max(1, Number(e.target.value) || 1) })}
                />
              </div>
            ))}
          </div>
        )}

        {missingCount > 0 && (
          <p className="pos-message no-print" style={{ marginBottom: 10 }}>
            {missingCount} selected product{missingCount === 1 ? ' has' : 's have'} no barcode — edit and tap Auto to generate one.
          </p>
        )}

        <div id="framex-printable-label" className={printableLabels.length > 1 ? 'barcode-labels-grid' : ''}>
          {printableLabels.length ? printableLabels.map(({ key, product, code, encoded }) => (
            <div key={key} className="barcode-label">
              <b>{product.name}</b>
              <span className="label-price">{money(product.sale_price, currency)} / {product.unit}</span>
              <svg
                className="barcode-svg"
                viewBox={`0 0 ${encoded.totalWidth} 52`}
                preserveAspectRatio="none"
                shapeRendering="crispEdges"
                role="img"
                aria-label={`Scannable ${encoded.format} barcode for ${code}`}
              >
                <rect x="0" y="0" width={encoded.totalWidth} height="52" fill="#ffffff" />
                {encoded.bars.map((bar, idx) => (
                  <rect key={idx} x={bar.x} y="2" width={bar.w} height="48" fill="#000000" />
                ))}
              </svg>
              <small>{code}</small>
            </div>
          )) : (
            <div className="barcode-label">
              <b>{products[0]?.name ?? 'Product'}</b>
              <p className="pos-message">No barcode assigned. Edit the product and tap Auto to generate one.</p>
            </div>
          )}
        </div>

        <div className="no-print" style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 8 }}>
          <button type="button" className="green" disabled={!printableLabels.length} onClick={() => window.print()}>
            <Printer size={15} /> Print {printableLabels.length > 1 ? `${printableLabels.length} labels` : 'label'}
          </button>
        </div>
        <p className="label-help no-print">
          Scannable EAN-13 / Code 128 labels — prints cleanly on thermal label rolls or A4 sheets.
        </p>
      </div>
    </div>
  );
}
