'use client';
import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, ImagePlus, Volume2, X } from 'lucide-react';
import { createGroceryBarcodeReader, NATIVE_BARCODE_FORMATS, playScanBeep } from '../lib/barcode-reader';

type BarcodeDetectorLike = {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue?: string }[]>;
};

export type ScanOutcome = {
  ok: boolean;
  label: string;
  unknownCode?: string;
};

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
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onScanRef = useRef(onScan);
  const onCloseRef = useRef(onClose);
  const continuousRef = useRef(defaultContinuous);

  const [manual, setManual] = useState('');
  const [continuous, setContinuous] = useState(defaultContinuous);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [lastResult, setLastResult] = useState<ScanOutcome | null>(null);

  useEffect(() => { onScanRef.current = onScan; }, [onScan]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => { continuousRef.current = continuous; }, [continuous]);

  function handleDecoded(rawCode: string) {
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
  }

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timerId = 0;
    let zxingControls: { stop: () => void } | null = null;

    const DetectorCtor = (window as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
    }).BarcodeDetector;

    async function startCamera() {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Live camera requires HTTPS (or localhost). Use "Scan from photo" below.',
        );
        return;
      }

      const constraints: MediaStreamConstraints = {
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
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
            timerId = window.setTimeout(tick, 180);
          };
          timerId = window.setTimeout(tick, 220);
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
  }, []);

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
      const reader = createGroceryBarcodeReader();
      const result = await reader.decodeFromImageUrl(url);
      lastScanRef.current = { code: '', at: 0 };
      handleDecoded(result.getText());
    } catch {
      setLastResult({ ok: false, label: 'Could not detect a barcode in that photo. Hold closer with good light.' });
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

        <div className="scan-frame" style={{ overflow: 'hidden' }}>
          <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover', display: cameraActive ? 'block' : 'none' }} />
          {!cameraActive && <span style={{ padding: '0 18px' }}>{cameraError || 'Starting camera…'}</span>}
          <span /><span /><span /><span />
        </div>

        <label className="bt-btn" style={{ width: '100%', justifyContent: 'center', marginBottom: 10, cursor: 'pointer' }}>
          <ImagePlus size={16} /> Scan barcode from camera photo / image
          <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={scanPhotoFile} />
        </label>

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
