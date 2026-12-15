'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createGroceryBarcodeReader, NATIVE_BARCODE_FORMATS } from './barcode-reader';

type BarcodeDetectorLike = {
  detect: (source: HTMLCanvasElement | HTMLVideoElement) => Promise<{ rawValue?: string }[]>;
};

type ExtendedCapabilities = MediaTrackCapabilities & {
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
  focusMode?: string[];
};

export function useBarcodeCamera({
  enabled,
  onDecoded,
}: {
  enabled: boolean;
  onDecoded: (code: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onDecodedRef = useRef(onDecoded);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [zoom, setZoom] = useState<number>(1);
  const [hardwareZoomRange, setHardwareZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [focusSupported, setFocusSupported] = useState(false);
  const [refocusing, setRefocusing] = useState(false);

  const zoomRef = useRef(zoom);
  const hardwareZoomRef = useRef(hardwareZoomRange);

  useEffect(() => { onDecodedRef.current = onDecoded; }, [onDecoded]);
  useEffect(() => { zoomRef.current = zoom; }, [zoom]);
  useEffect(() => { hardwareZoomRef.current = hardwareZoomRange; }, [hardwareZoomRange]);

  const applyCameraZoom = useCallback(async (nextZoom: number) => {
    setZoom(nextZoom);
    const track = trackRef.current;
    const hw = hardwareZoomRef.current;
    if (!track || !hw) return;
    const clamped = Math.min(hw.max, Math.max(hw.min, nextZoom));
    try {
      await track.applyConstraints({ advanced: [{ zoom: clamped } as MediaTrackConstraintSet] });
    } catch {
      // Digital crop fallback still applies via zoomRef
    }
  }, []);

  const toggleTorch = useCallback(async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      // Ignore unsupported torch errors
    }
  }, [torchOn, torchSupported]);

  const triggerRefocus = useCallback(async () => {
    const track = trackRef.current;
    if (!track) return;
    setRefocusing(true);
    try {
      const caps = (track.getCapabilities?.() ?? {}) as ExtendedCapabilities;
      if (caps.focusMode?.includes('single-shot')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet] });
      }
      if (caps.focusMode?.includes('continuous')) {
        setTimeout(() => {
          track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
        }, 350);
      }
    } catch {
      // Ignore focus errors on devices without manual focus trigger
    } finally {
      setTimeout(() => setRefocusing(false), 450);
    }
  }, []);

  useEffect(() => {
    if (!enabled) {
      setCameraActive(false);
      setTorchOn(false);
      trackRef.current = null;
      return;
    }

    let stopped = false;
    let stream: MediaStream | null = null;
    let timerId = 0;

    const DetectorCtor = (window as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
    }).BarcodeDetector;

    const nativeDetector = DetectorCtor ? new DetectorCtor({ formats: NATIVE_BARCODE_FORMATS }) : null;
    const zxingReader = nativeDetector ? null : createGroceryBarcodeReader();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    async function startCamera() {
      setCameraError('');
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setCameraError('Live camera requires HTTPS or localhost. Use "Scan photo" below.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const track = stream.getVideoTracks()[0] ?? null;
        trackRef.current = track;

        if (track?.getCapabilities) {
          const caps = track.getCapabilities() as ExtendedCapabilities;
          setTorchSupported(Boolean(caps.torch));
          setFocusSupported(Boolean(caps.focusMode?.length));

          if (caps.focusMode?.includes('continuous')) {
            track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] }).catch(() => {});
          }

          if (caps.zoom && caps.zoom.max > caps.zoom.min) {
            const hwRange = { min: caps.zoom.min, max: caps.zoom.max };
            setHardwareZoomRange(hwRange);
            hardwareZoomRef.current = hwRange;
            // Default to 2x on touch/mobile rear cameras so small barcodes fill the frame at comfortable focus distance
            const isMobile = typeof window !== 'undefined' && window.innerWidth <= 900;
            const initialZoom = isMobile && hwRange.max >= 2 ? 2 : 1;
            setZoom(initialZoom);
            zoomRef.current = initialZoom;
            if (initialZoom > 1) {
              track.applyConstraints({ advanced: [{ zoom: initialZoom } as MediaTrackConstraintSet] }).catch(() => {});
            }
          } else {
            setHardwareZoomRange(null);
            hardwareZoomRef.current = null;
          }
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
        }

        let scanStep = 0;
        const tick = async () => {
          if (stopped) return;
          const video = videoRef.current;
          if (video && video.readyState >= 2 && video.videoWidth > 0 && ctx) {
            try {
              const vw = video.videoWidth;
              const vh = video.videoHeight;
              const hasHwZoom = Boolean(hardwareZoomRef.current);
              const digitalFactor = hasHwZoom ? 1 : Math.max(1, zoomRef.current);
              // Alternate every 3rd tick with a tight center crop when at 1x to catch tiny barcodes automatically
              const autoMacroCrop = digitalFactor === 1 && scanStep % 3 === 2 ? 1.85 : digitalFactor;
              scanStep += 1;

              const cropW = Math.round(vw / autoMacroCrop);
              const cropH = Math.round(vh / autoMacroCrop);
              const sx = Math.round((vw - cropW) / 2);
              const sy = Math.round((vh - cropH) / 2);

              const targetW = Math.min(960, cropW);
              const targetH = Math.round((cropH * targetW) / cropW);
              if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
              }
              ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, targetW, targetH);

              if (nativeDetector) {
                const hits = await nativeDetector.detect(canvas);
                const code = hits[0]?.rawValue?.trim();
                if (code) onDecodedRef.current(code);
              } else if (zxingReader) {
                const result = zxingReader.decodeFromCanvas(canvas);
                const code = result?.getText()?.trim();
                if (code) onDecodedRef.current(code);
              }
            } catch {
              // NotFoundException on frames without a barcode is normal
            }
          }
          timerId = window.setTimeout(tick, 140);
        };
        timerId = window.setTimeout(tick, 200);
      } catch (err) {
        setCameraError(err instanceof Error ? err.message : 'Camera permission was denied.');
      }
    }

    startCamera();

    return () => {
      stopped = true;
      window.clearTimeout(timerId);
      trackRef.current = null;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [enabled]);

  // CSS scale fallback when device does not expose hardware zoom
  const cssVideoScale = hardwareZoomRange ? 1 : zoom;

  return {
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
  };
}

/**
 * Decodes an uploaded/captured barcode image, automatically retrying with a zoomed center crop
 * if the barcode is small inside a wide camera photo.
 */
export async function decodeBarcodeImageWithRetry(imageUrl: string): Promise<string> {
  const reader = createGroceryBarcodeReader();
  try {
    const first = await reader.decodeFromImageUrl(imageUrl);
    return first.getText().trim();
  } catch {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not load image'));
      el.src = imageUrl;
    });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');

    for (const cropRatio of [0.6, 0.4]) {
      const cw = Math.round(img.naturalWidth * cropRatio);
      const ch = Math.round(img.naturalHeight * cropRatio);
      const sx = Math.round((img.naturalWidth - cw) / 2);
      const sy = Math.round((img.naturalHeight - ch) / 2);
      canvas.width = Math.min(1200, cw);
      canvas.height = Math.round((ch * canvas.width) / cw);
      ctx.drawImage(img, sx, sy, cw, ch, 0, 0, canvas.width, canvas.height);
      try {
        const hit = reader.decodeFromCanvas(canvas);
        if (hit) return hit.getText().trim();
      } catch {
        // Try tighter crop
      }
    }
    throw new Error('No barcode found in photo');
  }
}
