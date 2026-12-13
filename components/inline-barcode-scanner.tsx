'use client';
import { ChangeEvent, useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, CheckCircle2, ImagePlus, PlusCircle } from 'lucide-react';
import { createGroceryBarcodeReader, NATIVE_BARCODE_FORMATS, playScanBeep } from '../lib/barcode-reader';

type BarcodeDetectorLike = {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue?: string }[]>;
};

export type InlineScanOutcome = {
  ok: boolean;
  label: string;
  unknownCode?: string;
};

export function InlineBarcodeScanner({
  onScan,
  onQuickAddBarcode,
}: {
  onScan: (barcode: string) => InlineScanOutcome;
  onQuickAddBarcode?: (code: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onScanRef = useRef(onScan);

  const [enabled, setEnabled] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [lastResult, setLastResult] = useState<InlineScanOutcome | null>(null);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  function handleDecoded(rawCode: string) {
    const code = rawCode.trim();
    if (!code) return;
    const now = Date.now();
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < 1400) return;
    lastScanRef.current = { code, at: now };

    const res = onScanRef.current(code);
    setLastResult(res);
    if (res.ok) playScanBeep();
  }

  useEffect(() => {
    if (!enabled) {
      setCameraActive(false);
      return;
    }

    let stopped = false;
    let stream: MediaStream | null = null;
    let timerId = 0;
    let zxingControls: { stop: () => void } | null = null;

    const DetectorCtor = (window as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
    }).BarcodeDetector;

    async function startCamera() {
      setCameraError('');
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setCameraError('Live camera requires HTTPS or localhost. Use "Scan photo" on mobile HTTP.');
        return;
      }

      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      };

      try {
        if (DetectorCtor) {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (stopped) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          if (videoRef.current) {
            videoRef.current.srcObject = stream;
            await videoRef.current.play();
            setCameraActive(true);
          }

          const detector = new DetectorCtor({ formats: NATIVE_BARCODE_FORMATS });
          const tick = async () => {
            if (stopped) return;
            if (videoRef.current && videoRef.current.readyState >= 2) {
              try {
                const hits = await detector.detect(videoRef.current);
                const code = hits[0]?.rawValue?.trim();
                if (code) handleDecoded(code);
              } catch {
                // Ignore frame errors
              }
            }
            timerId = window.setTimeout(tick, 160);
          };
          timerId = window.setTimeout(tick, 200);
        } else {
          const reader = createGroceryBarcodeReader();
          if (!videoRef.current) return;
          const controls = await reader.decodeFromConstraints(
            constraints,
            videoRef.current,
            (result) => {
              if (stopped || !result) return;
              handleDecoded(result.getText());
            },
          );
          if (stopped) {
            controls.stop();
            return;
          }
          zxingControls = controls;
          setCameraActive(true);
        }
      } catch (err) {
        setCameraError(err instanceof Error ? err.message : 'Camera permission was denied.');
      }
    }

    startCamera();

    return () => {
      stopped = true;
      window.clearTimeout(timerId);
      zxingControls?.stop();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [enabled]);

  async function scanPhotoFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const reader = createGroceryBarcodeReader();
      const result = await reader.decodeFromImageUrl(url);
      lastScanRef.current = { code: '', at: 0 };
      handleDecoded(result.getText());
    } catch {
      setLastResult({
        ok: false,
        label: 'Could not read barcode from photo. Try holding the barcode straight and clear.',
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return (
    <div className="inline-scanner">
      <div className="inline-scanner-view">
        <video
          ref={videoRef}
          playsInline
          muted
          style={{ display: cameraActive && enabled ? 'block' : 'none' }}
        />
        {(!cameraActive || !enabled) && (
          <div className="inline-scanner-placeholder">
            <Camera size={22} />
            <span>{!enabled ? 'Camera paused' : cameraError || 'Starting camera scanner…'}</span>
          </div>
        )}
        {cameraActive && enabled && <div className="scan-laser" />}
        <span className="corner tl" /><span className="corner tr" /><span className="corner bl" /><span className="corner br" />
      </div>

      <div className="inline-scanner-info">
        <div className="inline-scanner-head">
          <div>
            <b>Live camera scanner</b>
            <small>{cameraActive && enabled ? 'Point at any EAN-13 / product barcode to add' : 'Continuous scan ready'}</small>
          </div>
          <div className="inline-scanner-actions">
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
