import React, {useEffect, useRef, useState} from 'react';
import jsQR from 'jsqr';
import {Camera, X} from 'lucide-react';

interface QrScannerModalProps {
  onDetected: (value: string) => void;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  rawMode?: boolean;
}

export function extractCameraIdFromQr(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const u = new URL(trimmed);
      const q = u.searchParams.get('watch') || u.searchParams.get('pair');
      if (q && /^[A-Z0-9_-]{3,24}$/i.test(q.trim())) {
        return q.trim().toUpperCase();
      }
    }
  } catch {
    // not a URL
  }

  if (trimmed.toUpperCase().startsWith('MONOCAM:')) {
    const code = trimmed.slice(8).trim().toUpperCase();
    if (/^[A-Z0-9_-]{3,24}$/.test(code)) return code;
  }

  if (/^[A-Z0-9_-]{3,24}$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  return null;
}

export const QrScannerModal: React.FC<QrScannerModalProps> = ({
  onDetected,
  onClose,
  title = 'Scan Camera QR Code',
  subtitle = 'Point at the QR code on your Camera phone to connect automatically.',
  rawMode = false,
}) => {
  const [manualId, setManualId] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    let rafId = 0;
    let active = true;

    const startScanner = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {facingMode: {ideal: 'environment'}, width: {ideal: 640}, height: {ideal: 480}},
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }

        const scanFrame = () => {
          if (!active || doneRef.current) return;
          const video = videoRef.current;
          if (video && video.readyState >= 2 && video.videoWidth > 0) {
            const canvas = canvasRef.current || document.createElement('canvas');
            canvasRef.current = canvas;
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext('2d', {willReadFrequently: true});
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
                inversionAttempts: 'attemptBoth',
              });
              if (decoded?.data) {
                if (rawMode) {
                  if (decoded.data.trim().startsWith('MC1:')) {
                    doneRef.current = true;
                    onDetected(decoded.data.trim());
                    return;
                  }
                } else {
                  const parsed = extractCameraIdFromQr(decoded.data);
                  if (parsed) {
                    doneRef.current = true;
                    onDetected(parsed);
                    return;
                  }
                }
              }
            }
          }
          rafId = window.requestAnimationFrame(scanFrame);
        };

        rafId = window.requestAnimationFrame(scanFrame);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Camera access denied';
        setErrorMsg(
          rawMode
            ? `Scanner camera unavailable (${msg}). Paste the MC1:... code below.`
            : `Scanner camera unavailable (${msg}). Enter the 3-digit ID below.`
        );
      }
    };

    void startScanner();

    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [onDetected, rawMode]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (rawMode) {
      const trimmed = manualId.trim();
      if (!trimmed.startsWith('MC1:')) {
        setErrorMsg('Paste a valid MC1:... offline pairing code.');
        return;
      }
      onDetected(trimmed);
      return;
    }

    const cleaned = extractCameraIdFromQr(manualId);
    if (!cleaned) {
      setErrorMsg('Enter the 3-digit Camera ID shown on the camera phone.');
      return;
    }
    onDetected(cleaned);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white">
      <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <div className="text-sm font-bold">{title}</div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close scanner"
          className="flex h-10 w-10 items-center justify-center border border-neutral-700 hover:border-white"
        >
          <X className="h-5 w-5" />
        </button>
      </header>

      <div className="flex flex-1 flex-col items-center justify-center p-4 gap-4">
        <div className="relative w-full max-w-sm aspect-square overflow-hidden border-2 border-white bg-neutral-950">
          <video ref={videoRef} playsInline muted autoPlay className="h-full w-full object-cover" />
          <div className="pointer-events-none absolute inset-8 border border-white/70" />
          {errorMsg && (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-4 text-center text-xs text-neutral-300">
              <Camera className="mb-2 h-8 w-8" />
              <p>{errorMsg}</p>
            </div>
          )}
        </div>

        <p className="text-xs text-neutral-400 text-center">{subtitle}</p>

        <form onSubmit={handleManualSubmit} className="w-full max-w-sm border border-neutral-700 p-3 space-y-2">
          <div className="text-xs text-neutral-400">
            {rawMode ? 'Or paste MC1:... pairing code:' : 'Or type 3-digit Camera ID:'}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              inputMode={rawMode ? 'text' : 'numeric'}
              maxLength={rawMode ? 8000 : 12}
              value={manualId}
              onChange={(e) => setManualId(rawMode ? e.target.value : e.target.value.toUpperCase())}
              placeholder={rawMode ? 'MC1:...' : 'e.g. 482'}
              className="flex-1 border border-neutral-600 bg-black px-3 py-2 font-mono text-base tracking-widest text-white focus:border-white focus:outline-none"
            />
            <button
              type="submit"
              className="border border-white bg-white px-4 py-2 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              Connect
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
