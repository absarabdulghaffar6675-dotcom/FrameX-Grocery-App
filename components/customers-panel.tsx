'use client';
import { FormEvent, useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { money } from '../lib/format';
import { loadCustomerLedger } from '../lib/shop';
import { supabase } from '../lib/supabase/client';
import type { Customer, CustomerLedgerEntry } from '../lib/types';

export function CustomersPanel({
  shopId,
  currency,
  customers,
  onChange,
}: {
  shopId: string;
  currency: string;
  customers: Customer[];
  onChange: () => Promise<void> | void;
}) {
  const [query, setQuery] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', address: '', creditLimit: '0' });
  const [selected, setSelected] = useState<Customer | null>(null);
  const [ledger, setLedger] = useState<CustomerLedgerEntry[]>([]);
  const [payAmount, setPayAmount] = useState('');
  const [payNote, setPayNote] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return customers;
    return customers.filter((c) => `${c.name} ${c.phone ?? ''} ${c.address ?? ''}`.toLowerCase().includes(needle));
  }, [customers, query]);

  const totalReceivable = useMemo(
    () => customers.reduce((sum, c) => sum + Math.max(0, c.balance), 0),
    [customers],
  );

  async function selectCustomer(customer: Customer) {
    setSelected(customer);
    setPayAmount(customer.balance > 0 ? String(customer.balance) : '');
    setPayNote('');
    setLedger(await loadCustomerLedger(customer.id));
  }

  async function createCustomer(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !shopId) return;
    setBusy(true);
    setMessage('');
    const { error } = await supabase.from('customers').insert({
      shop_id: shopId,
      name: form.name.trim(),
      phone: form.phone.trim() || null,
      address: form.address.trim() || null,
      credit_limit: Number(form.creditLimit) || 0,
    });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setForm({ name: '', phone: '', address: '', creditLimit: '0' });
    setMessage('Customer added.');
    await onChange();
  }

  async function recordPayment(e: FormEvent) {
    e.preventDefault();
    if (!supabase || !selected) return;
    const amount = Number(payAmount);
    if (!amount || amount <= 0) {
      setMessage('Enter a payment amount greater than zero.');
      return;
    }
    setBusy(true);
    setMessage('');
    const { data, error } = await supabase.rpc('record_customer_payment', {
      p_customer_id: selected.id,
      p_amount: amount,
      p_note: payNote.trim() || null,
    });
    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    const updated = data as Customer;
    setSelected({ ...updated, balance: Number(updated.balance), credit_limit: Number(updated.credit_limit) });
    setPayAmount('');
    setPayNote('');
    setMessage('Payment recorded in khata ledger.');
    setLedger(await loadCustomerLedger(selected.id));
    await onChange();
  }

  async function deleteCustomer(customer: Customer) {
    if (!supabase || !confirm(`Delete ${customer.name}? This is only available when their balance is settled.`)) return;
    if (customer.balance !== 0) {
      setMessage('Settle this customer’s balance before deleting the account.');
      return;
    }
    const { error } = await supabase.from('customers').delete().eq('id', customer.id);
    if (error) { setMessage(error.message); return; }
    if (selected?.id === customer.id) { setSelected(null); setLedger([]); }
    setMessage('Customer deleted.');
    await onChange();
  }

  return (
    <div className="panel-split">
      <section className="table-card">
        <div className="card-title" style={{ marginBottom: 14 }}>
          <div>
            <b>Customers & Khata</b>
            <small>Total credit receivable: {money(totalReceivable, currency)}</small>
          </div>
          <input
            className="inline-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search customer or phone…"
          />
        </div>
        {message && <p className="pos-message" style={{ marginBottom: 12 }}>{message}</p>}
        {visible.length ? visible.map((c) => (
          <div
            key={c.id}
            className={`ledger-row ${selected?.id === c.id ? 'chosen-row' : ''}`}
            onClick={() => selectCustomer(c)}
          >
            <div>
              <b>{c.name}</b>
              <small>{c.phone || 'No phone'}{c.credit_limit > 0 ? ` · Limit ${money(c.credit_limit, currency)}` : ''}</small>
            </div>
            <b className={c.balance > 0 ? 'due-amt' : 'ok-amt'}>
              {c.balance > 0 ? `Due ${money(c.balance, currency)}` : c.balance < 0 ? `Adv ${money(Math.abs(c.balance), currency)}` : 'Settled'}
            </b>
            <button className="customer-delete" type="button" title={`Delete ${c.name}`} onClick={(event) => { event.stopPropagation(); deleteCustomer(c); }}><Trash2 size={15} /></button>
          </div>
        )) : <p className="empty-copy">No customers yet. Add a customer to track credit (khata) bills.</p>}

        {selected && (
          <div className="ledger-detail">
            <div className="card-title" style={{ marginBottom: 10 }}>
              <div>
                <b>{selected.name} — Ledger</b>
                <small>Current balance: {money(selected.balance, currency)}</small>
              </div>
            </div>
            <form className="inline-form" onSubmit={recordPayment}>
              <input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="Payment received (Rs.)"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                required
              />
              <input
                placeholder="Note (e.g. Cash received)"
                value={payNote}
                onChange={(e) => setPayNote(e.target.value)}
              />
              <button type="submit" className="green" disabled={busy}>Record payment</button>
            </form>
            <div className="ledger-list">
              {ledger.length ? ledger.map((entry) => (
                <div key={entry.id} className="ledger-entry">
                  <span>
                    <b>{entry.entry_type.replace('_', ' ')}</b>
                    <small>{entry.note || new Date(entry.created_at).toLocaleString()}</small>
                  </span>
                  <span>{new Date(entry.created_at).toLocaleDateString()}</span>
                  <b className={entry.entry_type === 'credit_sale' ? 'due-amt' : 'ok-amt'}>
                    {entry.entry_type === 'credit_sale' ? '+' : '-'}{money(entry.amount, currency)}
                  </b>
                </div>
              )) : <p className="empty-copy">No ledger entries yet for this customer.</p>}
            </div>
          </div>
        )}
      </section>

      <aside className="table-card">
        <p className="eyebrow">NEW KHATA ACCOUNT</p>
        <h2 style={{ margin: '6px 0 14px', fontSize: 18 }}>Add customer</h2>
        <form className="stack-form" onSubmit={createCustomer}>
          <label>Customer name
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Tariq Mahmood" />
          </label>
          <label>Phone number
            <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="03xx-xxxxxxx" />
          </label>
          <label>Address
            <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Street / Block" />
          </label>
          <label>Credit limit (0 = unlimited)
            <input type="number" min="0" step="1" value={form.creditLimit} onChange={(e) => setForm({ ...form, creditLimit: e.target.value })} />
          </label>
          <button type="submit" className="green" disabled={busy}>{busy ? 'Saving…' : 'Add customer'}</button>
        </form>
      </aside>
    </div>
  );
}
