import type { Sale } from './types';

export type ReturnItemSummary = {
  sale_id: string;
  product_name?: string;
  quantity: number;
  returnedItemCount?: number;
  line_refund: number;
  returned_profit: number;
};

export function summarizeSalesWithReturns(sales: Sale[], returnItems: ReturnItemSummary[] = []) {
  const returnedQtyBySale = new Map<string, number>();
  const returnedProfitBySale = new Map<string, number>();

  for (const item of returnItems) {
    const countDelta = item.returnedItemCount ?? Number(item.quantity || 0);
    returnedQtyBySale.set(item.sale_id, (returnedQtyBySale.get(item.sale_id) ?? 0) + countDelta);
    returnedProfitBySale.set(item.sale_id, (returnedProfitBySale.get(item.sale_id) ?? 0) + Number(item.returned_profit || 0));
  }

  let grossSales = 0;
  let totalReturns = 0;
  let netSales = 0;
  let netProfit = 0;
  let activeBills = 0;
  let returnedOrders = 0;
  let partialReturnedOrders = 0;
  let netItems = 0;
  let returnedItems = 0;

  for (const sale of sales) {
    const total = Number(sale.total || 0);
    const returned = Math.min(total, Number(sale.returned_amount || 0));
    const netSale = Math.max(0, total - returned);
    const isFullReturn = sale.status === 'returned' || (total > 0 && netSale === 0);

    grossSales += total;
    totalReturns += returned;
    netSales += netSale;

    if (isFullReturn) {
      returnedOrders += 1;
      returnedItems += Number(sale.item_count || 0);
    } else {
      activeBills += 1;
      if (sale.status === 'partial_return' || returned > 0) {
        partialReturnedOrders += 1;
      }

      const returnedQty = returnedQtyBySale.get(sale.id) ?? 0;
      returnedItems += returnedQty;
      netItems += Math.max(0, Number(sale.item_count || 0) - returnedQty);

      if (returnedProfitBySale.has(sale.id)) {
        netProfit += Number(sale.profit || 0) - (returnedProfitBySale.get(sale.id) ?? 0);
      } else if (total > 0 && returned > 0) {
        netProfit += Number(sale.profit || 0) * Math.max(0, 1 - returned / total);
      } else {
        netProfit += Number(sale.profit || 0);
      }
    }
  }

  return {
    grossSales: round2(grossSales),
    totalReturns: round2(totalReturns),
    netSales: round2(netSales),
    netProfit: round2(netProfit),
    activeBills,
    returnedOrders,
    partialReturnedOrders,
    netItems: round3(netItems),
    returnedItems: round3(returnedItems),
  };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function round3(n: number) {
  return Math.round(n * 1000) / 1000;
}
