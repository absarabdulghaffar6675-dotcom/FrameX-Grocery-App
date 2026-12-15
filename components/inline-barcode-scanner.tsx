'use client';
import { ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, CheckCircle2, Focus, Flashlight, ImagePlus, PlusCircle } from 'lucide-react';
import { playScanBeep } from '../lib/barcode-reader';
import { decodeBarcodeImageWithRetry, useBarcodeCamera } from '../lib/use-barcode-camera';

export type InlineScanOutcome = {
  ok: boolean;
  label: string;
  unknownCode?: string;
};

const ZOOM_LEVELS = [1, 2, 3] as const;

export function InlineBarcodeScanner({
  onScan,
  onQuickAddBarcode,
}: {
  onScan: (barcode: string) => InlineScanOutcome;
  onQuickAddBarcode?: (code: string) => void;
}) {
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onScanRef = useRef(onScan);

  const [enabled, setEnabled] = useState(true);
  const [lastResult, setLastResult] = useState<InlineScanOutcome | null>(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const handleDecoded = useCallback((rawCode: string) => {
    const code = rawCode.trim();
    if (!code) return;
    const now = Date.now();
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1400) return;
    lastScanRef.current = { code, at: now };

    const res = onScanRef.current(code);
    setLastResult(res);
    if (res.ok) playScanBeep();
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
  } = useBarcodeCamera({ enabled, onDecoded: handleDecoded });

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
      setLastResult({
        ok: false,
        label: 'Could not read barcode from photo. Hold 15cm back in good light.',
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return (
    <div className="inline-scanner">
      <div
        className={`inline-scanner-view ${refocusing ? 'is-refocusing' : ''}`}
        onClick={() => { if (cameraActive && enabled) triggerRefocus(); }}
        title={cameraActive ? 'Tap to refocus camera' : undefined}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          style={{
            display: cameraActive && enabled ? 'block' : 'none',
            transform: cssVideoScale > 1 ? `scale(${cssVideoScale})` : undefined,
          }}
        />
        {(!cameraActive || !enabled) && (
          <div className="inline-scanner-placeholder">
            <Camera size={22} />
            <span>{!enabled ? 'Camera paused' : cameraError || 'Starting camera scanner…'}</span>
          </div>
        )}
        {cameraActive && enabled && <div className="scan-laser" />}
        {cameraActive && enabled && (
          <div className="zoom-badge" onClick={(e) => e.stopPropagation()}>
            {ZOOM_LEVELS.map((z) => (
              <button
                key={z}
                type="button"
                className={zoom === z ? 'active' : ''}
                onClick={() => applyCameraZoom(z)}
              >
                {z}x
              </button>
            ))}
          </div>
        )}
        <span className="corner tl" /><span className="corner tr" /><span className="corner bl" /><span className="corner br" />
      </div>

      <div className="inline-scanner-info">
        <div className="inline-scanner-head">
          <div>
            <b>Live camera scanner</b>
            <small>
              {cameraActive && enabled
                ? 'Small barcode? Hold ~15cm away, use 2x/3x zoom & tap video to refocus'
                : 'Continuous scan ready'}
            </small>
          </div>
          <div className="inline-scanner-actions">
            {cameraActive && enabled && focusSupported && (
              <button type="button" className="bt-btn" onClick={triggerRefocus} title="Refocus camera">
                <Focus size={14} /> {refocusing ? 'Focusing…' : 'Focus'}
              </button>
            )}
            {cameraActive && enabled && torchSupported && (
              <button
                type="button"
                className={`bt-btn ${torchOn ? 'torch-on' : ''}`}
                onClick={toggleTorch}
                title="Toggle flashlight"
              >
                <Flashlight size={14} /> {torchOn ? 'Flash on' : 'Flash'}
              </button>
            )}
            <label className="bt-btn" style={{ cursor: 'pointer' }}>
              <ImagePlus size={14} /> Scan photo
              <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={scanPhotoFile} />
            </label>
            <button
              type="button"
              className="bt-btn"
              onClick={() => setEnabled((v) => !v)}
            >
              {enabled ? <><CameraOff size={14} /> Pause</> : <><Camera size={14} /> Start</>}
            </button>
          </div>
        </div>

        {lastResult && (
          <div className={lastResult.ok ? 'scan-hit' : 'pos-message'} style={{ marginTop: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <CheckCircle2 size={14} /> {lastResult.label}
            </span>
            {!lastResult.ok && lastResult.unknownCode && onQuickAddBarcode && (
              <button
                type="button"
                className="green"
                style={{ padding: '6px 10px', fontSize: 11 }}
                onClick={() => onQuickAddBarcode(lastResult.unknownCode!)}
              >
                <PlusCircle size={13} /> Quick add {lastResult.unknownCode}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
