import React, {useRef, useState} from 'react';
import {Bluetooth, Copy, Play, QrCode, RefreshCw} from 'lucide-react';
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
  onOpenBleViewer: (
    conn: BleConnectionState,
    getLatestFrame: () => string | null,
    onFrameSubscribe: (cb: (url: string) => void) => () => void,
    onBatterySubscribe: (cb: (pct: number) => void) => () => void
  ) => void;
  onOpenOfflinePanViewer: (stream: MediaStream, cameraName: string) => void;
}

export const BluetoothPanel: React.FC<BluetoothPanelProps> = ({
  onOpenBleViewer,
  onOpenOfflinePanViewer,
}) => {
  const [bleStatus, setBleStatus] = useState<string>('Ready to scan nearby BLE cameras');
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
    setBleStatus('Opening Bluetooth device picker...');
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

      setBleStatus(`Connected to ${conn.deviceName}`);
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
      setBleStatus(err instanceof Error ? err.message : 'Bluetooth connection failed');
    } finally {
      setBleConnecting(false);
    }
  };

  const handleAcceptCameraOffer = async (codeOverride?: string) => {
    const bundle = decodeOfflineBundle(codeOverride ?? offerInput);
    if (!bundle || bundle.t !== 'offer') {
      setPanStatus('Invalid Camera Offer QR/code. Scan or paste the MC1:... offer from Camera Mode.');
      return;
    }

    try {
      setPanStatus('Creating offline Answer QR...');
      panPcRef.current?.close();
      const pc = new RTCPeerConnection({iceServers: []});
      panPcRef.current = pc;

      pc.ontrack = (ev) => {
        const stream = ev.streams[0] || new MediaStream([ev.track]);
        if (ev.track.kind === 'video') {
          setPanStatus('Offline stream active');
          onOpenOfflinePanViewer(stream, bundle.name || 'Offline Camera');
        }
      };

      pc.onconnectionstatechange = () => {
        setPanStatus(`Offline link: ${pc.connectionState}`);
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
        setPanStatus('Answer QR ready! Scan this on the Camera phone.');
      }
    } catch (err) {
      setPanStatus(err instanceof Error ? err.message : 'Failed to create offline answer');
    }
  };

  const bleSupported = isWebBluetoothSupported();

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4">
      <div className="border-b border-neutral-800 pb-3">
        <h2 className="text-lg font-bold">Offline Bluetooth &amp; Hotspot Viewing</h2>
        <p className="mt-1 text-xs text-neutral-400">
          When both the Camera App and Viewer App are installed offline, connect via Bluetooth Tethering or Hotspot with zero internet.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Option 1: Web Bluetooth Direct BLE GATT */}
        <section className="border border-neutral-700 bg-black p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">1. Bluetooth BLE Camera Scan</h3>
            <Bluetooth className="h-4 w-4 text-neutral-400" />
          </div>
          <p className="mt-2 text-xs text-neutral-400 leading-relaxed">
            Pair directly with a Bluetooth LE camera or Android BLE GATT camera bridge (supports MonoCam GATT &amp; Nordic UART video streams).
          </p>

          <div className="mt-3 border border-neutral-800 bg-neutral-950 p-2.5 text-xs font-mono text-neutral-300">
            {bleSupported
              ? bleStatus
              : 'Web Bluetooth API not available in this browser. Use Method 2 (Hotspot / BT Tethering) right beside this.'}
          </div>

          <button
            type="button"
            disabled={!bleSupported || bleConnecting}
            onClick={handleScanBle}
            className="mt-4 inline-flex w-full items-center justify-center gap-2 border border-white bg-white px-4 py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 disabled:opacity-40 min-h-[44px]"
          >
            {bleConnecting ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Bluetooth className="h-4 w-4" />}
            {bleConnecting ? 'Scanning...' : 'Scan & Connect Bluetooth Camera'}
          </button>
        </section>

        {/* Option 2: Phone-to-Phone Offline Hotspot / Bluetooth Tethering via QR */}
        <section className="border border-neutral-700 bg-black p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">2. Offline Hotspot / Bluetooth Tethering</h3>
            <Play className="h-4 w-4 text-neutral-400" />
          </div>
          <p className="mt-2 text-xs text-neutral-400 leading-relaxed">
            Turn on Hotspot or Bluetooth Tethering between the two phones, tap &ldquo;Offline BT / Hotspot&rdquo; on Camera, and scan its Offer QR below.
          </p>

          <div className="mt-3 border border-neutral-800 bg-neutral-950 p-2 text-xs font-mono text-neutral-300">
            {panStatus}
          </div>

          <div className="mt-3 space-y-2">
            <button
              type="button"
              onClick={() => setShowOfferScanner(true)}
              className="inline-flex w-full items-center justify-center gap-2 border border-white bg-white py-2.5 text-xs font-bold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              <QrCode className="h-4 w-4" />
              1. Scan Camera Offer QR
            </button>

            <textarea
              value={offerInput}
              onChange={(e) => setOfferInput(e.target.value)}
              rows={2}
              placeholder="Or paste MC1:... offer from Camera"
              className="w-full border border-neutral-700 bg-black p-2 font-mono text-[11px] text-white focus:border-white focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleAcceptCameraOffer()}
              className="w-full border border-neutral-600 bg-black py-2 text-xs font-semibold text-white hover:border-white min-h-[40px]"
            >
              Generate Answer QR
            </button>
          </div>

          {answerCode && (
            <div className="mt-3 flex flex-col items-center space-y-2 border border-neutral-800 p-3">
              <div className="text-[11px] text-neutral-400">2. Scan this Answer QR on Camera Phone:</div>
              <QrCodeBox value={answerCode} size={184} />
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(answerCode)}
                className="inline-flex w-full items-center justify-center gap-1.5 border border-neutral-600 py-2 text-xs hover:border-white min-h-[40px]"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Answer Code
              </button>
            </div>
          )}
        </section>
      </div>

      {showOfferScanner && (
        <QrScannerModal
          rawMode
          title="Scan Camera Offline Offer QR"
          subtitle="Point at the Offer QR code shown on the Camera phone."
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
