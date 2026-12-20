'use client';
import { ChangeEvent, FormEvent, useState } from 'react';
import { Bluetooth, Upload } from 'lucide-react';
import { connectBluetoothPrinter, getConnectedPrinterName, isWebBluetoothSupported, printBluetoothTestPage } from '../lib/printer';
import { validateImageFile } from '../lib/shop';
import { supabase } from '../lib/supabase/client';
import type { ShopContext } from '../lib/types';

export function SettingsPanel({
  shop,
  onSaved,
  onSignOut,
}: {
  shop: ShopContext;
  onSaved: () => Promise<void> | void;
  onSignOut: () => Promise<void> | void;
}) {
  const [form, setForm] = useState({
    name: shop.shopName,
    address: shop.shopAddress ?? '',
    phone: shop.shopPhone ?? '',
    taxEnabled: shop.taxEnabled,
    taxRate: String(shop.taxRate ?? 0),
    receiptFooter: shop.receiptFooter,
    logoUrl: shop.logoUrl ?? '',
  });
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [printerName, setPrinterName] = useState(getConnectedPrinterName());
  const [gunScanner, setGunScanner] = useState(() => typeof window !== 'undefined' && localStorage.getItem('framex_gun_scanner') === 'enabled');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwMessage, setPwMessage] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage('');

    let logoUrl = form.logoUrl || null;
    if (logoFile) {
      const validationError = validateImageFile(logoFile);
      if (validationError) {
        setBusy(false);
        setMessage(validationError);
        return;
      }
      const safe = logoFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${shop.shopId}/logo-${crypto.randomUUID()}-${safe}`;
      const upload = await supabase.storage.from('shop-assets').upload(path, logoFile, { upsert: true });
      if (upload.error) {
        setBusy(false);
        setMessage(`Logo upload failed: ${upload.error.message}`);
        return;
      }
      const { data: pub } = supabase.storage.from('shop-assets').getPublicUrl(path);
      logoUrl = pub.publicUrl;
    }

    const { error } = await supabase
      .from('shops')
      .update({
        name: form.name.trim(),
        address: form.address.trim() || null,
        phone: form.phone.trim() || null,
        tax_enabled: form.taxEnabled,
        tax_rate: Math.max(0, Math.min(100, Number(form.taxRate) || 0)),
        receipt_footer: form.receiptFooter.trim() || 'Thank you for shopping with us!',
        logo_url: logoUrl,
      })
      .eq('id', shop.shopId);

    setBusy(false);
    if (error) {
      setMessage(error.message);
      return;
    }
    setLogoFile(null);
    setMessage('Shop settings saved.');
    await onSaved();
  }

  async function connectPrinter() {
    try {
      const name = await connectBluetoothPrinter();
      setPrinterName(name);
      setMessage(`Connected to Bluetooth printer: ${name}`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not connect Bluetooth printer.');
    }
  }

  async function testPrinter() {
    try {
      setMessage('Sending test receipt…');
      await printBluetoothTestPage(shop.shopName);
      setMessage(`Test receipt sent to ${getConnectedPrinterName()}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Test print failed.');
    }
  }

  function toggleGunScanner(enabled: boolean) {
    setGunScanner(enabled);
    localStorage.setItem('framex_gun_scanner', enabled ? 'enabled' : 'disabled');
    setMessage(enabled ? 'Gun barcode scanner mode enabled. Connect a USB/Bluetooth keyboard-wedge scanner; scan codes into the POS search field.' : 'Gun barcode scanner mode disabled.');
  }

  async function updatePassword(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    if (newPassword.length < 6) {
      setPwMessage('Password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwMessage('Passwords do not match.');
      return;
    }
    setBusy(true);
    setPwMessage('');
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    setBusy(false);
    if (error) {
      setPwMessage(error.message);
      return;
    }
    setNewPassword('');
    setConfirmPassword('');
    setPwMessage('Password updated.');
  }

  return (
    <div className="panel-split">
      <section className="table-card">
        <p className="eyebrow">SHOP PROFILE & TAX</p>
        <h2 style={{ margin: '6px 0 16px', fontSize: 18 }}>Store, GST / Tax & Receipt</h2>
        {message && <p className="pos-message" style={{ marginBottom: 12 }}>{message}</p>}
        <form className="stack-form" onSubmit={save}>
          <label>Shop name
            <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <div className="two-col">
            <label>Address
              <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </label>
            <label>Phone
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </label>
          </div>
          <label className="check-label">
            <input type="checkbox" checked={form.taxEnabled} onChange={(e) => setForm({ ...form, taxEnabled: e.target.checked })} />
            <span>Enable sales tax / GST on POS bills</span>
          </label>
          {form.taxEnabled && (
            <label>Tax rate (%)
              <input type="number" min="0" max="100" step="0.01" value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: e.target.value })} />
            </label>
          )}
          <label>Receipt footer message
            <input value={form.receiptFooter} onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })} />
          </label>
          <label>
            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Upload size={14} /> Shop logo (appears on sidebar & receipts)</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e: ChangeEvent<HTMLInputElement>) => setLogoFile(e.target.files?.[0] ?? null)} />
          </label>
          {form.logoUrl && (
            <img src={form.logoUrl} alt="Shop logo" style={{ width: 64, height: 64, objectFit: 'contain', borderRadius: 10, border: '1px solid #e3e9f0' }} />
          )}
          <button type="submit" className="green" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
        </form>
      </section>

      <aside className="table-card" style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
        <div>
          <p className="eyebrow">HARDWARE & PRINTER</p>
          <h2 style={{ margin: '6px 0 8px', fontSize: 18 }}>Bluetooth thermal printer</h2>
          <p className="empty-copy" style={{ padding: 0 }}>
            {printerName ? `Connected device: ${printerName}` : 'Choose a printer to show its Bluetooth name. Works only with BLE ESC/POS printers in Chrome or Edge; most classic Bluetooth thermal printers cannot pair from a browser.'}
          </p>
          <button
            type="button"
            className="bt-btn"
            style={{ marginTop: 10 }}
            disabled={!isWebBluetoothSupported()}
            onClick={connectPrinter}
          >
            <Bluetooth size={16} /> {printerName ? 'Reconnect printer' : 'Connect Bluetooth printer'}
          </button>
          {printerName && <button type="button" className="green" style={{ marginTop: 10 }} onClick={testPrinter}><Bluetooth size={16} /> Test print</button>}
          {!isWebBluetoothSupported() && <p className="pos-message" style={{ marginTop: 10 }}>Bluetooth pairing needs Chrome or Edge over HTTPS. It is not available in this browser.</p>}
        </div>
        <hr style={{ border: 0, borderTop: '1px solid #edf1f4', width: '100%' }} />
        <div>
          <p className="eyebrow">BARCODE HARDWARE</p>
          <h2 style={{ margin: '6px 0 8px', fontSize: 18 }}>Gun barcode scanner</h2>
          <p className="empty-copy" style={{ padding: 0 }}>USB and Bluetooth gun scanners work as a keyboard. Pair/connect the scanner to the phone, tablet, or computer, then scan directly into POS search.</p>
          <label className="check-label"><input type="checkbox" checked={gunScanner} onChange={(e) => toggleGunScanner(e.target.checked)} /><span>Enable gun scanner mode</span></label>
        </div>
        <hr style={{ border: 0, borderTop: '1px solid #edf1f4', width: '100%' }} />
        <div>
          <p className="eyebrow">ACCOUNT</p>
          <p style={{ margin: '6px 0' }}><b>{shop.ownerName}</b></p>
          <p className="empty-copy" style={{ padding: '0 0 10px' }}>{shop.ownerEmail}</p>
          <form className="stack-form" onSubmit={updatePassword} style={{ marginBottom: 14 }}>
            <label>New password
              <input type="password" minLength={6} placeholder="At least 6 characters" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            </label>
            <label>Confirm password
              <input type="password" minLength={6} placeholder="Re-enter password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
            </label>
            {pwMessage && <p className="pos-message" style={{ margin: 0 }}>{pwMessage}</p>}
            <button type="submit" className="bt-btn" disabled={busy}>Change password</button>
          </form>
          <button className="green" type="button" onClick={onSignOut}>Sign out</button>
        </div>
      </aside>
    </div>
  );
}
