import React, {useRef, useState} from 'react';
import {Bluetooth, QrCode, RefreshCw, Wifi} from 'lucide-react';
import {
  BleConnectionState,
  connectBleCamera,
  isWebBluetoothSupported,
} from '../lib/bluetooth';
import {
  decodeOfflineBundle,
  encodeOfflineBundle,
  waitForIceGathering,
} from '../lib/webrtc';
import {QrCodeBox} from './QrCodeBox';
import {QrScannerModal} from './QrScannerModal';

interface BluetoothPanelProps {
  initialSection?: 'wifi' | 'bluetooth';
  onOpenBleViewer: (
    conn: BleConnectionState,
    getLatestFrame: () => string | null,
    onFrameSubscribe: (cb: (url: string) => void) => () => void,
    onBatterySubscribe: (cb: (pct: number) => void) => () => void
  ) => void;
  onOpenOfflinePanViewer: (stream: MediaStream, cameraName: string) => void;
  onSwitchToWifi?: () => void;
}

export const BluetoothPanel: React.FC<BluetoothPanelProps> = ({
  initialSection = 'wifi',
  onOpenBleViewer,
  onOpenOfflinePanViewer,
}) => {
  const [section, setSection] = useState<'wifi' | 'bluetooth'>(initialSection);
  const [bleStatus, setBleStatus] = useState<string>('Ready to discover nearby Bluetooth devices');
  const [bleConnecting, setBleConnecting] = useState(false);

  const [offerInput, setOfferInput] = useState('');
  const [answerCode, setAnswerCode] = useState('');
  const [panStatus, setPanStatus] = useState('Idle (No internet required)');
  const [showOfferScanner, setShowOfferScanner] = useState(false);
  const panPcRef = useRef<RTCPeerConnection | null>(null);

  const latestFrameRef = useRef<string | null>(null);
  const frameListenersRef = useRef<Set<(url: string) => void>>(new Set());
  const batteryListenersRef = useRef<Set<(pct: number) => void>>(new Set());

  const handleScanBle = async () => {
    setBleConnecting(true);
    setBleStatus('Discovering Bluetooth devices...');
    try {
      const conn = await connectBleCamera(
        (objectUrl) => {
          if (latestFrameRef.current && latestFrameRef.current.startsWith('blob:')) {
            URL.revokeObjectURL(latestFrameRef.current);
          }
          latestFrameRef.current = objectUrl;
          frameListenersRef.current.forEach((cb) => cb(objectUrl));
        },
        (pct) => {
          batteryListenersRef.current.forEach((cb) => cb(pct));
        },
        () => {
          setBleStatus('Bluetooth device disconnected');
        }
      );

      setBleStatus(`Paired with ${conn.deviceName}`);
      onOpenBleViewer(
        conn,
        () => latestFrameRef.current,
        (cb) => {
          frameListenersRef.current.add(cb);
          return () => frameListenersRef.current.delete(cb);
        },
        (cb) => {
          batteryListenersRef.current.add(cb);
          return () => batteryListenersRef.current.delete(cb);
        }
      );
    } catch (err) {
      setBleStatus(
        err instanceof Error
          ? `${err.message}. For smooth live video, switch to Wi-Fi / Hotspot.`
          : 'Bluetooth pairing cancelled. Use Wi-Fi / Hotspot for live video.'
      );
    } finally {
      setBleConnecting(false);
    }
  };

  const handleAcceptCameraOffer = async (codeOverride?: string) => {
    const bundle = decodeOfflineBundle(codeOverride ?? offerInput);
    if (!bundle || bundle.t !== 'offer') {
      setPanStatus('Invalid Camera QR/code. Scan the offline QR from Camera App.');
      return;
    }

    try {
      setPanStatus('Creating local connection...');
      panPcRef.current?.close();
      const pc = new RTCPeerConnection({iceServers: []});
      panPcRef.current = pc;

      pc.ontrack = (ev) => {
        const stream = ev.streams[0] || new MediaStream([ev.track]);
        if (ev.track.kind === 'video') {
          setPanStatus('Local Wi-Fi / Hotspot video connected');
          onOpenOfflinePanViewer(stream, bundle.name || 'Local Camera');
        }
      };

      pc.onconnectionstatechange = () => {
        setPanStatus(`Local link: ${pc.connectionState}`);
      };

      await pc.setRemoteDescription({type: 'offer', sdp: bundle.sdp});
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGathering(pc, 2000);

      if (pc.localDescription?.sdp) {
        const code = encodeOfflineBundle({
          v: 1,
          t: 'answer',
          sdp: pc.localDescription.sdp,
        });
        setAnswerCode(code);
        setPanStatus('Scan this Answer QR on the Camera phone.');
      }
    } catch (err) {
      setPanStatus(err instanceof Error ? err.message : 'Failed to create local connection');
    }
  };

  const bleSupported = isWebBluetoothSupported();

  return (
    <div className="mx-auto max-w-md space-y-4 p-4">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setSection('wifi')}
          className={`inline-flex items-center justify-center gap-1.5 border py-2.5 text-xs font-bold min-h-[42px] ${
            section === 'wifi' ? 'border-white bg-white text-black' : 'border-neutral-700 text-white'
          }`}
        >
          <Wifi className="h-3.5 w-3.5" />
          WI-FI / HOTSPOT
        </button>
        <button
          type="button"
          onClick={() => setSection('bluetooth')}
          className={`inline-flex items-center justify-center gap-1.5 border py-2.5 text-xs font-bold min-h-[42px] ${
            section === 'bluetooth' ? 'border-white bg-white text-black' : 'border-neutral-700 text-white'
          }`}
        >
          <Bluetooth className="h-3.5 w-3.5" />
          BLUETOOTH
        </button>
      </div>

      {section === 'wifi' ? (
        <section className="border border-white bg-black p-4 space-y-3">
          <h2 className="text-sm font-bold">LOCAL WI-FI / HOTSPOT (NO INTERNET)</h2>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Connect both phones to the same Wi-Fi or mobile hotspot, open &ldquo;Offline Wi-Fi / Hotspot QR&rdquo; on the Camera phone, and scan it here.
          </p>

          <div className="border border-neutral-800 bg-neutral-950 p-2 text-xs font-mono text-neutral-300">
            {panStatus}
          </div>

          <button
            type="button"
            onClick={() => setShowOfferScanner(true)}
            className="inline-flex w-full items-center justify-center gap-2 border border-white bg-white py-3 text-xs font-bold text-black hover:bg-neutral-200 min-h-[44px]"
          >
            <QrCode className="h-4 w-4" />
            1. SCAN CAMERA QR CODE
          </button>

          <textarea
            value={offerInput}
            onChange={(e) => setOfferInput(e.target.value)}
            rows={2}
            placeholder="Or paste MC1:... code from Camera"
            className="w-full border border-neutral-700 bg-black p-2 font-mono text-[11px] text-white"
          />
          {offerInput && (
            <button
              type="button"
              onClick={() => void handleAcceptCameraOffer()}
              className="w-full border border-neutral-600 py-2 text-xs font-semibold text-white hover:border-white min-h-[40px]"
            >
              Generate Answer QR
            </button>
          )}

          {answerCode && (
            <div className="flex flex-col items-center space-y-2 border border-neutral-800 p-3">
              <div className="text-[11px] text-neutral-400">2. Scan this Answer QR on Camera phone:</div>
              <QrCodeBox value={answerCode} size={184} />
            </div>
          )}
        </section>
      ) : (
        <section className="border border-white bg-black p-4 space-y-3">
          <h2 className="text-sm font-bold">BLUETOOTH DISCOVERY &amp; PAIRING</h2>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Discover nearby compatible Bluetooth devices. Note: standard Bluetooth has low bandwidth for live video—if video is slow or unsupported, switch to Wi-Fi / Hotspot above.
          </p>

          <div className="border border-neutral-800 bg-neutral-950 p-2.5 text-xs font-mono text-neutral-300">
            {bleSupported
              ? bleStatus
              : 'Web Bluetooth is unavailable in this browser. Switch to Wi-Fi / Hotspot for direct offline video.'}
          </div>

          <button
            type="button"
            disabled={!bleSupported || bleConnecting}
            onClick={handleScanBle}
            className="inline-flex w-full items-center justify-center gap-2 border border-white bg-white py-3 text-xs font-bold text-black hover:bg-neutral-200 disabled:opacity-40 min-h-[44px]"
          >
            {bleConnecting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Bluetooth className="h-4 w-4" />}
            {bleConnecting ? 'DISCOVERING...' : 'DISCOVER BLUETOOTH DEVICES'}
          </button>

          <button
            type="button"
            onClick={() => setSection('wifi')}
            className="w-full border border-neutral-600 py-2.5 text-xs text-white hover:border-white min-h-[40px]"
          >
            Switch to Local Wi-Fi / Hotspot Video
          </button>
        </section>
      )}

      {showOfferScanner && (
        <QrScannerModal
          rawMode
          title="Scan Camera Offline QR"
          subtitle="Point at the QR code shown on the Camera phone."
          onDetected={(code) => {
            setShowOfferScanner(false);
            setOfferInput(code);
            void handleAcceptCameraOffer(code);
          }}
          onClose={() => setShowOfferScanner(false)}
        />
      )}
    </div>
  );
};
