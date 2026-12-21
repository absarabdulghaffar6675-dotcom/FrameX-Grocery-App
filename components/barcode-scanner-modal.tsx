'use client';
import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, Flashlight, Focus, ImagePlus, Volume2, X } from 'lucide-react';
import { playScanBeep, unlockScanAudio } from '../lib/barcode-reader';
import { decodeBarcodeImageWithRetry, useBarcodeCamera } from '../lib/use-barcode-camera';

export type ScanOutcome = {
  ok: boolean;
  label: string;
  unknownCode?: string;
};

const ZOOM_LEVELS = [1, 2, 3] as const;

export function BarcodeScannerModal({
  onScan,
  onClose,
  onUnknownCode,
  defaultContinuous = true,
  title = 'Barcode scanner',
}: {
  onScan: (barcode: string) => ScanOutcome;
  onClose: () => void;
  onUnknownCode?: (code: string) => void;
  defaultContinuous?: boolean;
  title?: string;
}) {
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const continuousRef = useRef(defaultContinuous);

  const [manual, setManual] = useState('');
  const [continuous, setContinuous] = useState(defaultContinuous);
  const [lastResult, setLastResult] = useState<ScanOutcome | null>(null);

  useEffect(() => { onScanRef.current = onScan; }, [onScan]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { continuousRef.current = continuous; }, [continuous]);
  useEffect(() => { unlockScanAudio(); }, []);

  const handleDecoded = useCallback((rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;
    const now = Date.now();
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1300) return;
    lastScanRef.current = { code, at: now };

    const res = onScanRef.current(code);
    setLastResult(res);
    if (res.ok) {
      playScanBeep();
      if (!continuousRef.current) {
        onCloseRef.current();
      }
    }
  }, []);

  const {
    videoRef,
    cameraActive,
    cameraError,
    zoom,
    cssVideoScale,
    torchSupported,
    torchOn,
    focusSupported,
    refocusing,
    applyCameraZoom,
    toggleTorch,
    triggerRefocus,
  } = useBarcodeCamera({ enabled: true, onDecoded: handleDecoded });

  function submitManual(e: FormEvent) {
    e.preventDefault();
    const code = manual.trim();
    if (!code) return;
    lastScanRef.current = { code: '', at: 0 };
    handleDecoded(code);
    setManual('');
  }

  async function scanPhotoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const code = await decodeBarcodeImageWithRetry(url);
      lastScanRef.current = { code: '', at: 0 };
      handleDecoded(code);
    } catch {
      setLastResult({ ok: false, label: 'Could not detect a barcode in that photo. Hold 15cm back in good light.' });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return (
    <div className="modal">
      <div className="scan-modal" style={{ width: 'min(480px, 100%)' }}>
        <button className="close" type="button" onClick={onClose}><X /></button>
        <Camera size={28} />
        <h2>{title}</h2>
        <div className="scan-toggle">
          <label>
            <input type="checkbox" checked={continuous} onChange={(e) => setContinuous(e.target.checked)} />
            <span>Continuous scan mode</span>
          </label>
          <Volume2 size={15} />
        </div>

        <div
          className={`scan-frame ${refocusing ? 'is-refocusing' : ''}`}
          style={{ overflow: 'hidden', cursor: cameraActive ? 'pointer' : 'default' }}
          onClick={() => { if (cameraActive) triggerRefocus(); }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              display: cameraActive ? 'block' : 'none',
              transform: cssVideoScale > 1 ? `scale(${cssVideoScale})` : undefined,
            }}
          />
          {!cameraActive && <span style={{ padding: '0 18px' }}>{cameraError || 'Starting camera…'}</span>}
          {cameraActive && (
            <div className="zoom-badge" onClick={(e) => e.stopPropagation()}>
              {ZOOM_LEVELS.map((z) => (
                <button key={z} type="button" className={zoom === z ? 'active' : ''} onClick={() => applyCameraZoom(z)}>
                  {z}x
                </button>
              ))}
            </div>
          )}
          <span /><span /><span /><span />
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
          {cameraActive && focusSupported && (
            <button type="button" className="bt-btn" onClick={triggerRefocus}>
              <Focus size={15} /> {refocusing ? 'Focusing…' : 'Refocus'}
            </button>
          )}
          {cameraActive && torchSupported && (
            <button type="button" className={`bt-btn ${torchOn ? 'torch-on' : ''}`} onClick={toggleTorch}>
              <Flashlight size={15} /> {torchOn ? 'Flash on' : 'Flash'}
            </button>
          )}
          <label className="bt-btn" style={{ cursor: 'pointer' }}>
            <ImagePlus size={15} /> Scan from photo
            <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={scanPhotoFile} />
          </label>
        </div>

        {lastResult && (
          <div style={{ marginBottom: 10 }}>
            <p className={lastResult.ok ? 'scan-hit' : 'pos-message'} style={{ margin: 0 }}>
              <CheckCircle2 size={14} /> {lastResult.label}
            </p>
            {!lastResult.ok && lastResult.unknownCode && onUnknownCode && (
              <button
                type="button"
                className="green wide"
                style={{ marginTop: 8, padding: '9px 12px', fontSize: 12 }}
                onClick={() => onUnknownCode(lastResult.unknownCode!)}
              >
                + Add new product with barcode {lastResult.unknownCode}
              </button>
            )}
          </div>
        )}

        <form onSubmit={submitManual}>
          <input
            className="search"
            style={{ margin: '8px 0 12px', padding: 12, width: '100%', border: '1px solid #e8edf3', borderRadius: 8 }}
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Scan with USB/Bluetooth or type barcode…"
            autoFocus
          />
          <button className="green wide" type="submit">Apply barcode</button>
        </form>
        <button className="link" type="button" onClick={onClose}>Done scanning</button>
      </div>
    </div>
  );
}
