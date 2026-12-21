export type Category = { id: string; name: string; parent_id?: string | null };

export type Product = {
  id: string;
  name: string;
  barcode: string | null;
  brand?: string | null;
  sale_price: number;
  wholesale_price: number;
  purchase_price: number;
  stock_quantity: number;
  minimum_stock: number;
  unit: string;
  secondary_unit?: string | null;
  unit_conversion?: number | null;
  secondary_sale_price?: number | null;
  secondary_wholesale_price?: number | null;
  category_id: string | null;
  category_name: string | null;
  parent_category_name?: string | null;
  subcategory_name?: string | null;
  image_url: string | null;
  expiry_date?: string | null;
};

export type ProductBatch = {
  id: string;
  product_id: string;
  product_name?: string;
  batch_number: string;
  quantity: number;
  remaining_quantity: number;
  purchase_price: number;
  expiry_date: string | null;
  received_at: string;
};

export type StockMovement = {
  id: string;
  product_id: string;
  product_name?: string;
  quantity: number;
  reason: 'sale' | 'restock' | 'adjustment' | 'return';
  note: string | null;
  created_at: string;
};

export type CartLine = {
  id: string;
  name: string;
  price: number;
  purchase: number;
  wholesale_price?: number;
  retail_price?: number;
  rate_mode?: 'retail' | 'wholesale' | 'custom';
  qty: number;
  stock: number;
  unit: string;
  primary_unit?: string;
  secondary_unit?: string | null;
  unit_conversion?: number;
  secondary_sale_price?: number | null;
  secondary_wholesale_price?: number | null;
  tone: string;
  image_url?: string | null;
};

export type Customer = {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  balance: number;
  credit_limit: number;
  created_at: string;
};

export type CustomerLedgerEntry = {
  id: string;
  customer_id: string;
  sale_id: string | null;
  entry_type: 'credit_sale' | 'payment' | 'return_credit' | 'adjustment';
  amount: number;
  note: string | null;
  created_at: string;
};

export type HeldBill = {
  id: string;
  label: string;
  customer_id: string | null;
  items: CartLine[];
  discount: number;
  note: string | null;
  created_at: string;
};

export type SaleItem = {
  id: string;
  sale_id: string;
  product_id: string | null;
  product_name: string;
  quantity: number;
  unit_price: number;
  purchase_price: number;
  line_total: number;
  returned_qty?: number;
  display_qty?: number | null;
  display_unit?: string | null;
  display_unit_price?: number | null;
};

export type Sale = {
  id: string;
  receipt_number: string;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  profit: number;
  item_count: number;
  payment_method: string;
  customer_id: string | null;
  credit_amount: number;
  paid_amount: number;
  returned_amount: number;
  status: 'completed' | 'partial_return' | 'returned';
  created_at: string;
  offline?: boolean;
  items?: SaleItem[];
  customerName?: string | null;
  customerPhone?: string | null;
  cashGiven?: number;
  changeDue?: number;
};

export type Expense = {
  id: string;
  title: string;
  category: string;
  amount: number;
  expense_date: string;
  note: string | null;
  created_at: string;
};

export type ShopContext = {
  userId: string;
  shopId: string;
  shopName: string;
  shopAddress: string | null;
  shopPhone: string | null;
  currency: string;
  ownerName: string;
  ownerEmail: string | null;
  taxEnabled: boolean;
  taxRate: number;
  receiptFooter: string;
  logoUrl: string | null;
  isTrial?: boolean;
  trialDaysLeft?: number;
  subscriptionExpiresAt?: string | null;
};

export type DashboardData = {
  todaySales: number;
  todayProfit: number;
  todayBills: number;
  todayItems: number;
  todayReturns: number;
  todayReturnedBills: number;
  todayPartialReturns: number;
  yesterdaySales: number;
  weekSales: number;
  weekBars: number[];
  lowStock: Product[];
  expiringBatches: ProductBatch[];
  recentBills: Sale[];
  topProducts: { name: string; sold: number; revenue: number }[];
};

export type QueuedSaleItem = {
  product_id: string;
  product_name: string;
  quantity: number;
  display_qty?: number;
  display_unit?: string;
  display_unit_price?: number;
  is_metric_fraction?: boolean;
  unit?: string;
  rate_unit?: string;
  unit_price: number;
  purchase_price: number;
  line_total?: number;
};

export type QueuedSale = {
  localId: string;
  shopId: string;
  receiptNumber: string;
  createdAt: string;
  items: QueuedSaleItem[];
  paymentMethod: string;
  discount: number;
  tax: number;
  customerId: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  creditAmount: number;
  cashGiven?: number;
  changeDue?: number;
  subtotal: number;
  total: number;
  profit: number;
  itemCount?: number;
};
