import React, {useCallback, useEffect, useState} from 'react';
import {Download} from 'lucide-react';
import {BleConnectionState} from './lib/bluetooth';
import {loadSavedCameras, saveCamerasList} from './lib/localStore';
import {SavedCameraDevice} from './types/cctv';
import {BluetoothPanel} from './components/BluetoothPanel';
import {CameraBroadcaster} from './components/CameraBroadcaster';
import {CloudStoragePanel} from './components/CloudStoragePanel';
import {DeviceList, ViewerConnectionMode} from './components/DeviceList';
import {LiveViewer} from './components/LiveViewer';
import {PWAInstallButton} from './components/PWAInstallButton';
import {QrScannerModal} from './components/QrScannerModal';

type AppRole = 'select' | 'viewer' | 'camera';
type ViewerTab = 'connect' | 'offline' | 'photos';

interface ApkStatusResponse {
  camera: {available: boolean; sizeBytes: number; url: string | null};
  viewer: {available: boolean; sizeBytes: number; url: string | null};
  buildEnvironment?: string;
}

export default function App() {
  const [role, setRole] = useState<AppRole>('select');
  const [viewerTab, setViewerTab] = useState<ViewerTab>('connect');
  const [connectionMode, setConnectionMode] = useState<ViewerConnectionMode>('online');
  const [offlineSection, setOfflineSection] = useState<'wifi' | 'bluetooth'>('wifi');

  const [devices, setDevices] = useState<SavedCameraDevice[]>(() => loadSavedCameras());
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [photosRefresh, setPhotosRefresh] = useState(0);

  // Honest APK download state from /api/apk-status
  const [apkStatus, setApkStatus] = useState<ApkStatusResponse | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<{
    role: 'camera' | 'viewer';
    pct: number;
  } | null>(null);
  const [apkUnavailableFor, setApkUnavailableFor] = useState<'camera' | 'viewer' | null>(null);

  const [viewerSession, setViewerSession] = useState<
    | {mode: 'internet'; device: SavedCameraDevice}
    | {mode: 'bluetooth_pan'; stream: MediaStream; name: string}
    | {mode: 'bluetooth_ble'; conn: BleConnectionState; frameUrl: string | null}
    | null
  >(null);

  useEffect(() => {
    fetch('./api/apk-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ApkStatusResponse | null) => {
        if (data && typeof data === 'object' && data.camera && data.viewer) {
          setApkStatus(data);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!manifestLink) return;
    if (role === 'camera') {
      manifestLink.href = './manifest-camera.webmanifest';
    } else if (role === 'viewer') {
      manifestLink.href = './manifest-viewer.webmanifest';
    } else {
      manifestLink.href = './manifest.webmanifest';
    }
  }, [role]);

  const addAndWatchCamera = useCallback((roomId: string, name?: string) => {
    const cleanId = roomId.trim().toUpperCase();
    const label = name?.trim() || `Camera ${cleanId}`;
    const newDev: SavedCameraDevice = {
      roomId: cleanId,
      name: label,
      addedAt: Date.now(),
      source: 'internet',
    };
    setDevices((prev) => {
      const existing = prev.find((d) => d.roomId === cleanId);
      const nextList = existing ? prev : [newDev, ...prev];
      saveCamerasList(nextList);
      return nextList;
    });
    setRole('viewer');
    setViewerTab('connect');
    setViewerSession({mode: 'internet', device: newDev});
  }, []);

  // Handle ?watch=123456, ?mode=camera, or ?mode=viewer
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const watchId = (params.get('watch') || params.get('pair'))?.trim().toUpperCase();
    const watchName = params.get('name')?.trim();
    const mode = params.get('mode');

    if (mode === 'camera') {
      setRole('camera');
      return;
    }
    if (mode === 'viewer') {
      setRole('viewer');
      return;
    }

    if (watchId && watchId.length >= 3) {
      addAndWatchCamera(watchId, watchName);
      window.history.replaceState({}, '', './');
    }
  }, [addAndWatchCamera]);

  const handleUpdateCameraMetadata = useCallback(
    (roomId: string, meta: {name?: string; address?: string | null; lat?: number | null; lng?: number | null}) => {
      setDevices((prev) => {
        const next = prev.map((d) =>
          d.roomId === roomId
            ? {
                ...d,
                name: meta.name || d.name,
                address: meta.address !== undefined ? meta.address : d.address,
                lat: meta.lat !== undefined ? meta.lat : d.lat,
                lng: meta.lng !== undefined ? meta.lng : d.lng,
              }
            : d
        );
        saveCamerasList(next);
        return next;
      });
    },
    []
  );

  const handleDownloadApk = async (target: 'camera' | 'viewer') => {
    setApkUnavailableFor(null);
    const fileName = target === 'camera' ? 'camera-release.apk' : 'viewer-release.apk';
    let downloadUrl: string | null = null;
    let expectedBytes = 0;

    try {
      const res = await fetch('./api/apk-status');
      if (res.ok && res.headers.get('content-type')?.includes('application/json')) {
        const latestStatus = (await res.json()) as ApkStatusResponse;
        setApkStatus(latestStatus);
        const entry = target === 'camera' ? latestStatus.camera : latestStatus.viewer;
        if (entry?.available && entry.url) {
          downloadUrl = entry.url.startsWith('/') ? `.${entry.url}` : entry.url;
          expectedBytes = entry.sizeBytes;
        }
      }
    } catch {
      // static host or offline
    }

    // Fallback check for static hosts (e.g. GitHub Pages) serving public/downloads/*.apk
    if (!downloadUrl) {
      try {
        const staticUrl = `./downloads/${fileName}`;
        const head = await fetch(staticUrl, {method: 'HEAD'});
        const ctype = head.headers.get('content-type') || '';
        const clen = Number(head.headers.get('content-length') || 0);
        if (head.ok && !ctype.includes('text/html') && clen > 1024) {
          downloadUrl = staticUrl;
          expectedBytes = clen;
        }
      } catch {
        // not hosted statically either
      }
    }

    if (!downloadUrl) {
      // Never fake an APK download; clearly tell the user APKs are not compiled in this environment
      setApkUnavailableFor(target);
      return;
    }

    try {
      setDownloadProgress({role: target, pct: 0});
      const response = await fetch(downloadUrl);
      const rtype = response.headers.get('content-type') || '';
      if (!response.ok || !response.body || rtype.includes('text/html')) {
        setApkUnavailableFor(target);
        setDownloadProgress(null);
        return;
      }

      const contentLength = Number(response.headers.get('content-length') || expectedBytes || 0);
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;

      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          received += value.length;
          if (contentLength > 0) {
            setDownloadProgress({
              role: target,
              pct: Math.min(100, Math.round((received / contentLength) * 100)),
            });
          }
        }
      }

      const blobParts = chunks.map((c) => c.slice().buffer);
      const blob = new Blob(blobParts, {type: 'application/vnd.android.package-archive'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = target === 'camera' ? 'camera-release.apk' : 'viewer-release.apk';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } finally {
      setDownloadProgress(null);
    }
  };

  const handleOpenBleViewer = (
    conn: BleConnectionState,
    getLatestFrame: () => string | null,
    onFrameSubscribe: (cb: (url: string) => void) => () => void
  ) => {
    setViewerSession({
      mode: 'bluetooth_ble',
      conn,
      frameUrl: getLatestFrame(),
    });

    const unsubFrame = onFrameSubscribe((url) => {
      setViewerSession((prev) =>
        prev && prev.mode === 'bluetooth_ble' ? {...prev, frameUrl: url} : prev
      );
    });

    const origDisconnect = conn.disconnect;
    conn.disconnect = () => {
      unsubFrame();
      origDisconnect();
    };
  };

  // MAIN WEBSITE — ONLY TWO MAIN OPTIONS (PHONE CAMERA / CAMERA / VIEWER)
  if (role === 'select') {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center p-6">
        <main className="w-full max-w-sm space-y-6 text-center">
          <h1 className="text-xl font-bold tracking-[0.2em]">PHONE CAMERA</h1>

          {/* OPTION 1: CAMERA */}
          <section className="border border-white bg-black p-5 space-y-3">
            <h2 className="text-base font-bold tracking-widest">CAMERA</h2>
            <p className="text-xs text-neutral-400">
              Download the application that turns your phone into a Camera.
            </p>
            <button
              type="button"
              onClick={() => void handleDownloadApk('camera')}
              className="inline-flex w-full items-center justify-center gap-2 border border-white bg-white py-3 text-xs font-bold tracking-wider text-black hover:bg-neutral-200 min-h-[46px]"
            >
              <Download className="h-4 w-4" />
              {downloadProgress?.role === 'camera'
                ? `DOWNLOADING ${downloadProgress.pct}%`
                : 'DOWNLOAD CAMERA APP'}
            </button>

            {apkUnavailableFor === 'camera' && (
              <div className="border border-neutral-700 bg-neutral-950 p-3 text-left text-xs space-y-2">
                <p className="text-neutral-300">
                  The <span className="font-mono">.apk</span> file is not compiled inside this web server yet (Android SDK/Gradle cannot run in this Node sandbox; push to GitHub to auto-build APKs via <span className="font-mono">.github/workflows/build-apks.yml</span>).
                </p>
                <p className="text-neutral-400">
                  Right now, you can install Camera directly on this phone as a standalone offline app:
                </p>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      window.history.replaceState({}, '', './?mode=camera');
                      setRole('camera');
                    }}
                    className="w-full border border-white bg-white py-2 text-xs font-bold text-black min-h-[40px]"
                  >
                    Open Camera App Now
                  </button>
                  <PWAInstallButton label="Install Camera App on Phone" prominent />
                </div>
              </div>
            )}
          </section>

          {/* OPTION 2: VIEWER */}
          <section className="border border-white bg-black p-5 space-y-3">
            <h2 className="text-base font-bold tracking-widest">VIEWER</h2>
            <p className="text-xs text-neutral-400">
              Download the application that allows you to connect to a Camera phone.
            </p>
            <button
              type="button"
              onClick={() => void handleDownloadApk('viewer')}
              className="inline-flex w-full items-center justify-center gap-2 border border-white bg-white py-3 text-xs font-bold tracking-wider text-black hover:bg-neutral-200 min-h-[46px]"
            >
              <Download className="h-4 w-4" />
              {downloadProgress?.role === 'viewer'
                ? `DOWNLOADING ${downloadProgress.pct}%`
                : 'DOWNLOAD VIEWER APP'}
            </button>

            {apkUnavailableFor === 'viewer' && (
              <div className="border border-neutral-700 bg-neutral-950 p-3 text-left text-xs space-y-2">
                <p className="text-neutral-300">
                  The <span className="font-mono">.apk</span> file is not compiled inside this web server yet (Android SDK/Gradle cannot run in this Node sandbox; push to GitHub to auto-build APKs via <span className="font-mono">.github/workflows/build-apks.yml</span>).
                </p>
                <p className="text-neutral-400">
                  Right now, you can install Viewer directly on this phone as a standalone offline app:
                </p>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      window.history.replaceState({}, '', './?mode=viewer');
                      setRole('viewer');
                    }}
                    className="w-full border border-white bg-white py-2 text-xs font-bold text-black min-h-[40px]"
                  >
                    Open Viewer App Now
                  </button>
                  <PWAInstallButton label="Install Viewer App on Phone" prominent />
                </div>
              </div>
            )}
          </section>
        </main>
      </div>
    );
  }

  // CAMERA APP
  if (role === 'camera') {
    return <CameraBroadcaster onClose={() => setRole('select')} />;
  }

  // VIEWER APP
  return (
    <div className="min-h-screen bg-black text-white flex flex-col">
      <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <span className="text-sm font-bold tracking-widest">VIEWER</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setViewerTab('connect')}
            className={`px-2.5 py-1 text-xs ${
              viewerTab === 'connect' ? 'border-b border-white font-bold text-white' : 'text-neutral-400'
            }`}
          >
            Connect
          </button>
          <button
            type="button"
            onClick={() => setViewerTab('photos')}
            className={`px-2.5 py-1 text-xs ${
              viewerTab === 'photos' ? 'border-b border-white font-bold text-white' : 'text-neutral-400'
            }`}
          >
            Photos
          </button>
          <button
            type="button"
            onClick={() => setRole('select')}
            className="border border-neutral-700 px-2.5 py-1 text-xs hover:border-white"
          >
            Exit
          </button>
        </div>
      </header>

      <main className="flex-1">
        {viewerTab === 'connect' && (
          <DeviceList
            connectionMode={connectionMode}
            onChangeConnectionMode={setConnectionMode}
            devices={devices}
            onConnectById={(id) => addAndWatchCamera(id)}
            onOpenQrScanner={() => setShowQrScanner(true)}
            onOpenWifiOffline={() => {
              setOfflineSection('wifi');
              setViewerTab('offline');
            }}
            onOpenBluetooth={() => {
              setOfflineSection('bluetooth');
              setViewerTab('offline');
            }}
          />
        )}

        {viewerTab === 'offline' && (
          <div className="space-y-2">
            <div className="mx-auto max-w-md px-4 pt-3">
              <button
                type="button"
                onClick={() => setViewerTab('connect')}
                className="text-xs text-neutral-400 hover:text-white underline"
              >
                &larr; Back to Connection Options
              </button>
            </div>
            <BluetoothPanel
              initialSection={offlineSection}
              onOpenBleViewer={handleOpenBleViewer}
              onOpenOfflinePanViewer={(stream, name) =>
                setViewerSession({mode: 'bluetooth_pan', stream, name})
              }
            />
          </div>
        )}

        {viewerTab === 'photos' && <CloudStoragePanel refreshTrigger={photosRefresh} />}
      </main>

      {showQrScanner && (
        <QrScannerModal
          onDetected={(roomId) => {
            setShowQrScanner(false);
            addAndWatchCamera(roomId);
          }}
          onClose={() => setShowQrScanner(false)}
        />
      )}

      {viewerSession?.mode === 'internet' && (
        <LiveViewer
          mode="internet"
          roomId={viewerSession.device.roomId}
          cameraName={viewerSession.device.name}
          initialAddress={viewerSession.device.address}
          initialLat={viewerSession.device.lat}
          initialLng={viewerSession.device.lng}
          onCameraMetadata={(meta) =>
            handleUpdateCameraMetadata(viewerSession.device.roomId, meta)
          }
          onPhotoSaved={() => setPhotosRefresh((c) => c + 1)}
          onClose={() => setViewerSession(null)}
        />
      )}

      {viewerSession?.mode === 'bluetooth_pan' && (
        <LiveViewer
          mode="bluetooth_pan"
          roomId="LOCAL"
          cameraName={viewerSession.name}
          externalStream={viewerSession.stream}
          onPhotoSaved={() => setPhotosRefresh((c) => c + 1)}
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
          onSendBleCommand={viewerSession.conn.sendCommand}
          onPhotoSaved={() => setPhotosRefresh((c) => c + 1)}
          onClose={() => {
            viewerSession.conn.disconnect();
            setViewerSession(null);
          }}
        />
      )}
    </div>
  );
}
