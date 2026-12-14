import React, {useCallback, useEffect, useState} from 'react';
import {Bluetooth, Camera, HardDrive, Monitor, QrCode} from 'lucide-react';
import {BleConnectionState} from './lib/bluetooth';
import {loadSavedCameras, saveCamerasList} from './lib/localStore';
import {getOrCreatePhone3DigitId} from './lib/storageManager';
import {CameraTelemetry, SavedCameraDevice} from './types/cctv';
import {BluetoothPanel} from './components/BluetoothPanel';
import {CameraBroadcaster} from './components/CameraBroadcaster';
import {CloudStoragePanel} from './components/CloudStoragePanel';
import {DeviceList} from './components/DeviceList';
import {LiveViewer} from './components/LiveViewer';
import {PWAInstallButton} from './components/PWAInstallButton';
import {QrScannerModal} from './components/QrScannerModal';

type AppRole = 'select' | 'viewer' | 'camera';
type ViewerTab = 'devices' | 'bluetooth' | 'recordings';

export default function App() {
  const [role, setRole] = useState<AppRole>('select');
  const [viewerTab, setViewerTab] = useState<ViewerTab>('devices');
  const [phoneId] = useState<string>(() => getOrCreatePhone3DigitId());
  const [devices, setDevices] = useState<SavedCameraDevice[]>(() => loadSavedCameras());
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [recordingsRefresh, setRecordingsRefresh] = useState(0);

  const [viewerSession, setViewerSession] = useState<
    | {mode: 'internet'; device: SavedCameraDevice}
    | {mode: 'bluetooth_pan'; stream: MediaStream; name: string}
    | {mode: 'bluetooth_ble'; conn: BleConnectionState; frameUrl: string | null; battery: number | null}
    | null
  >(null);

  const addAndWatchCamera = useCallback((roomId: string, name?: string) => {
    const cleanId = roomId.trim().toUpperCase();
    const label = name?.trim() || `PHONE-${cleanId}`;
    const newDev: SavedCameraDevice = {
      roomId: cleanId,
      name: label,
      addedAt: Date.now(),
      source: 'internet',
    };
    setDevices((prev) => {
      const existing = prev.find((d) => d.roomId === cleanId);
      const nextList = existing
        ? prev
        : [newDev, ...prev];
      saveCamerasList(nextList);
      return nextList;
    });
    setRole('viewer');
    setViewerTab('devices');
    setViewerSession({mode: 'internet', device: newDev});
  }, []);

  // Handle ?watch=482 or ?pair=482 or ?mode=camera links
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const watchId = (params.get('watch') || params.get('pair'))?.trim().toUpperCase();
    const watchName = params.get('name')?.trim();
    const mode = params.get('mode');

    if (mode === 'camera') {
      setRole('camera');
      return;
    }

    if (watchId && watchId.length >= 3) {
      addAndWatchCamera(watchId, watchName);
      window.history.replaceState({}, '', '/');
    }
  }, [addAndWatchCamera]);

  const handleRemoveDevice = (roomId: string) => {
    setDevices((prev) => {
      const next = prev.filter((d) => d.roomId !== roomId);
      saveCamerasList(next);
      return next;
    });
  };

  const refreshStatuses = useCallback(async () => {
    const current = loadSavedCameras();
    if (current.length === 0) return;

    const updated = await Promise.all(
      current.map(async (dev) => {
        try {
          const res = await fetch(`/api/rooms/${encodeURIComponent(dev.roomId)}/status`);
          if (!res.ok) return dev;
          const data = (await res.json()) as {
            online: boolean;
            cameraName: string;
            telemetry: CameraTelemetry | null;
            lastSnapshot: string | null;
          };
          return {
            ...dev,
            online: data.online,
            name: data.cameraName || dev.name,
            lastTelemetry: data.telemetry,
            lastSnapshot: data.lastSnapshot ?? dev.lastSnapshot,
          };
        } catch {
          return dev;
        }
      })
    );

    setDevices(updated);
    saveCamerasList(updated);
  }, []);

  const handleOpenBleViewer = (
    conn: BleConnectionState,
    getLatestFrame: () => string | null,
    onFrameSubscribe: (cb: (url: string) => void) => () => void,
    onBatterySubscribe: (cb: (pct: number) => void) => () => void
  ) => {
    setViewerSession({
      mode: 'bluetooth_ble',
      conn,
      frameUrl: getLatestFrame(),
      battery: conn.battery,
    });

    const unsubFrame = onFrameSubscribe((url) => {
      setViewerSession((prev) =>
        prev && prev.mode === 'bluetooth_ble' ? {...prev, frameUrl: url} : prev
      );
    });

    const unsubBat = onBatterySubscribe((pct) => {
      setViewerSession((prev) =>
        prev && prev.mode === 'bluetooth_ble' ? {...prev, battery: pct} : prev
      );
    });

    const origDisconnect = conn.disconnect;
    conn.disconnect = () => {
      unsubFrame();
      unsubBat();
      origDisconnect();
    };
  };

  // Initial 2-Option Start Screen (Viewer or Camera, no sign in)
  if (role === 'select') {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col">
        <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
          <div className="text-base font-bold tracking-tight">MonoCam</div>
          <div className="flex items-center gap-3">
            <span className="font-mono text-xs text-neutral-400">THIS PHONE ID: {phoneId}</span>
            <PWAInstallButton />
          </div>
        </header>

        <main className="flex flex-1 flex-col items-center justify-center p-6">
          <div className="w-full max-w-md space-y-4">
            <div className="text-center">
              <h1 className="text-xl font-bold">Choose Mode</h1>
              <p className="mt-1 text-xs text-neutral-400">
                No sign-in needed. Pick whether this phone acts as the Camera or the Viewer.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setRole('viewer')}
              className="flex w-full items-center justify-between border-2 border-white bg-white p-5 text-left text-black hover:bg-neutral-200 min-h-[88px]"
            >
              <div>
                <div className="text-lg font-bold">VIEWER</div>
                <div className="mt-0.5 text-xs text-neutral-700">
                  Scan camera QR codes &amp; watch live (online or Bluetooth)
                </div>
              </div>
              <Monitor className="h-8 w-8 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setRole('camera')}
              className="flex w-full items-center justify-between border-2 border-white bg-black p-5 text-left text-white hover:bg-neutral-950 min-h-[88px]"
            >
              <div>
                <div className="text-lg font-bold">CAMERA</div>
                <div className="mt-0.5 text-xs text-neutral-400">
                  Show QR (ID: {phoneId}) &amp; auto-record hourly to SD / Internal / Cloud
                </div>
              </div>
              <Camera className="h-8 w-8 shrink-0" />
            </button>
          </div>
        </main>
      </div>
    );
  }

  // Fullscreen Camera Mode
  if (role === 'camera') {
    return <CameraBroadcaster onClose={() => setRole('select')} />;
  }

  // Viewer Mode
  return (
    <div className="min-h-screen bg-black text-white flex flex-col">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-4 border-b border-neutral-800 bg-black px-4 py-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setRole('select')}
            className="text-base font-bold tracking-tight whitespace-nowrap shrink-0 hover:underline"
          >
            MonoCam
          </button>
          <span className="text-xs font-mono text-neutral-400 hidden sm:inline">VIEWER</span>
        </div>

        <nav className="hidden sm:flex items-center gap-6 text-xs font-medium text-neutral-400">
          <button
            type="button"
            onClick={() => setViewerTab('devices')}
            className={`whitespace-nowrap shrink-0 pb-0.5 ${
              viewerTab === 'devices' ? 'border-b border-white text-white font-semibold' : 'hover:text-white'
            }`}
          >
            Cameras
          </button>
          <button
            type="button"
            onClick={() => setViewerTab('bluetooth')}
            className={`whitespace-nowrap shrink-0 pb-0.5 ${
              viewerTab === 'bluetooth' ? 'border-b border-white text-white font-semibold' : 'hover:text-white'
            }`}
          >
            Bluetooth
          </button>
          <button
            type="button"
            onClick={() => setViewerTab('recordings')}
            className={`whitespace-nowrap shrink-0 pb-0.5 ${
              viewerTab === 'recordings' ? 'border-b border-white text-white font-semibold' : 'hover:text-white'
            }`}
          >
            Recordings
          </button>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowQrScanner(true)}
            className="inline-flex items-center gap-1.5 border border-white bg-white px-3 py-2 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[40px]"
          >
            <QrCode className="h-3.5 w-3.5" />
            Scan QR
          </button>
          <button
            type="button"
            onClick={() => setRole('select')}
            className="border border-neutral-700 px-3 py-2 text-xs text-white hover:border-white min-h-[40px]"
          >
            Switch
          </button>
        </div>
      </header>

      <main className="flex-1 pb-20 sm:pb-6">
        {viewerTab === 'devices' && (
          <DeviceList
            devices={devices}
            onAddDevice={(id, name) => addAndWatchCamera(id, name)}
            onRemoveDevice={handleRemoveDevice}
            onWatchDevice={(device) => setViewerSession({mode: 'internet', device})}
            onOpenQrScanner={() => setShowQrScanner(true)}
            onRefreshStatuses={refreshStatuses}
          />
        )}

        {viewerTab === 'bluetooth' && (
          <BluetoothPanel
            onOpenBleViewer={handleOpenBleViewer}
            onOpenOfflinePanViewer={(stream, name) =>
              setViewerSession({mode: 'bluetooth_pan', stream, name})
            }
          />
        )}

        {viewerTab === 'recordings' && <CloudStoragePanel refreshTrigger={recordingsRefresh} />}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed bottom-0 left-0 right-0 z-20 grid grid-cols-4 border-t border-neutral-800 bg-black sm:hidden">
        <button
          type="button"
          onClick={() => setViewerTab('devices')}
          className={`flex flex-col items-center justify-center py-2.5 text-[10px] min-h-[54px] ${
            viewerTab === 'devices' ? 'bg-white text-black font-bold' : 'text-neutral-400'
          }`}
        >
          <Monitor className="h-4 w-4 mb-0.5" />
          <span>Cameras</span>
        </button>

        <button
          type="button"
          onClick={() => setShowQrScanner(true)}
          className="flex flex-col items-center justify-center py-2.5 text-[10px] text-neutral-400 min-h-[54px]"
        >
          <QrCode className="h-4 w-4 mb-0.5" />
          <span>Scan QR</span>
        </button>

        <button
          type="button"
          onClick={() => setViewerTab('bluetooth')}
          className={`flex flex-col items-center justify-center py-2.5 text-[10px] min-h-[54px] ${
            viewerTab === 'bluetooth' ? 'bg-white text-black font-bold' : 'text-neutral-400'
          }`}
        >
          <Bluetooth className="h-4 w-4 mb-0.5" />
          <span>Bluetooth</span>
        </button>

        <button
          type="button"
          onClick={() => setViewerTab('recordings')}
          className={`flex flex-col items-center justify-center py-2.5 text-[10px] min-h-[54px] ${
            viewerTab === 'recordings' ? 'bg-white text-black font-bold' : 'text-neutral-400'
          }`}
        >
          <HardDrive className="h-4 w-4 mb-0.5" />
          <span>Recordings</span>
        </button>
      </nav>

      {/* Real QR Scanner Modal */}
      {showQrScanner && (
        <QrScannerModal
          onDetected={(roomId) => {
            setShowQrScanner(false);
            addAndWatchCamera(roomId);
          }}
          onClose={() => setShowQrScanner(false)}
        />
      )}

      {/* Fullscreen Live Viewer */}
      {viewerSession?.mode === 'internet' && (
        <LiveViewer
          mode="internet"
          roomId={viewerSession.device.roomId}
          cameraName={viewerSession.device.name}
          onRecordingSaved={() => setRecordingsRefresh((c) => c + 1)}
          onClose={() => {
            setViewerSession(null);
            void refreshStatuses();
          }}
        />
      )}

      {viewerSession?.mode === 'bluetooth_pan' && (
        <LiveViewer
          mode="bluetooth_pan"
          roomId="BT-PAN"
          cameraName={viewerSession.name}
          externalStream={viewerSession.stream}
          onRecordingSaved={() => setRecordingsRefresh((c) => c + 1)}
          onClose={() => {
            viewerSession.stream.getTracks().forEach((t) => t.stop());
            setViewerSession(null);
          }}
        />
      )}

      {viewerSession?.mode === 'bluetooth_ble' && (
        <LiveViewer
          mode="bluetooth_ble"
          roomId={viewerSession.conn.deviceId}
          cameraName={viewerSession.conn.deviceName}
          bleFrameUrl={viewerSession.frameUrl}
          bleBattery={viewerSession.battery}
          onSendBleCommand={viewerSession.conn.sendCommand}
          onRecordingSaved={() => setRecordingsRefresh((c) => c + 1)}
          onClose={() => {
            viewerSession.conn.disconnect();
            setViewerSession(null);
          }}
        />
      )}
    </div>
  );
}
