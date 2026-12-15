import type { CartLine, ProductBatch } from './types';

export type DiscountType = 'flat' | 'percent';

export function roundMoney(value: number) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function computeCartTotals(
  cart: Pick<CartLine, 'price' | 'purchase' | 'qty'>[],
  options: {
    discountType?: DiscountType;
    discountValue?: number;
    taxEnabled?: boolean;
    taxRate?: number;
  } = {},
) {
  const subtotal = roundMoney(cart.reduce((sum, line) => sum + line.price * line.qty, 0));
  const rawDiscount = Math.max(0, Number(options.discountValue) || 0);
  const discount = options.discountType === 'percent'
    ? roundMoney(Math.min(subtotal, (subtotal * Math.min(100, rawDiscount)) / 100))
    : roundMoney(Math.min(subtotal, rawDiscount));
  const taxable = Math.max(0, subtotal - discount);
  const taxRate = options.taxEnabled ? Math.max(0, Number(options.taxRate) || 0) : 0;
  const tax = roundMoney((taxable * taxRate) / 100);
  const total = roundMoney(taxable + tax);
  const grossProfit = roundMoney(cart.reduce((sum, line) => sum + (line.price - line.purchase) * line.qty, 0));
  const profit = roundMoney(grossProfit - discount);
  const itemCount = cart.reduce((sum, line) => sum + line.qty, 0);

  return { subtotal, discount, tax, total, profit, itemCount };
}

export function computeCashChange(payableAmount: number, cashGivenInput: number) {
  const due = Math.max(0, roundMoney(payableAmount));
  const given = Math.max(0, roundMoney(cashGivenInput));
  if (given <= 0) {
    return { cashGiven: 0, changeDue: 0, shortBy: 0 };
  }
  if (given >= due) {
    return { cashGiven: given, changeDue: roundMoney(given - due), shortBy: 0 };
  }
  return { cashGiven: given, changeDue: 0, shortBy: roundMoney(due - given) };
}

/**
 * Pure FEFO (First-Expired, First-Out) preview allocator matching the PostgreSQL
 * `deduct_product_batches_fefo` ordering (`expiry_date asc nulls last, received_at asc`).
 */
export function allocateBatchesFefo<T extends Pick<ProductBatch, 'id' | 'remaining_quantity' | 'expiry_date' | 'received_at'>>(
  batches: T[],
  quantity: number,
) {
  const sorted = [...batches]
    .filter((b) => b.remaining_quantity > 0)
    .sort((a, b) => {
      if (a.expiry_date && b.expiry_date) {
        if (a.expiry_date !== b.expiry_date) return a.expiry_date.localeCompare(b.expiry_date);
      } else if (a.expiry_date && !b.expiry_date) {
        return -1;
      } else if (!a.expiry_date && b.expiry_date) {
        return 1;
      }
      return a.received_at.localeCompare(b.received_at);
    });

  let remaining = Math.max(0, quantity);
  const allocations: { batchId: string; taken: number }[] = [];
  for (const batch of sorted) {
    if (remaining <= 0) break;
    const take = Math.min(batch.remaining_quantity, remaining);
    allocations.push({ batchId: batch.id, taken: take });
    remaining = roundMoney(remaining - take);
  }
  return { allocations, unallocated: remaining };
}
