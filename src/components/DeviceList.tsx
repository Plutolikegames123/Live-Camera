import React, {useEffect, useState} from 'react';
import {Battery, Play, QrCode, RefreshCw, Trash2, Wifi, WifiOff} from 'lucide-react';
import {SavedCameraDevice} from '../types/cctv';

interface DeviceListProps {
  devices: SavedCameraDevice[];
  onAddDevice: (roomId: string, name: string) => void;
  onRemoveDevice: (roomId: string) => void;
  onWatchDevice: (device: SavedCameraDevice) => void;
  onOpenQrScanner: () => void;
  onRefreshStatuses: () => void;
}

export const DeviceList: React.FC<DeviceListProps> = ({
  devices,
  onAddDevice,
  onRemoveDevice,
  onWatchDevice,
  onOpenQrScanner,
  onRefreshStatuses,
}) => {
  const [roomInput, setRoomInput] = useState('');

  useEffect(() => {
    onRefreshStatuses();
    const id = window.setInterval(onRefreshStatuses, 6000);
    return () => window.clearInterval(id);
  }, [onRefreshStatuses]);

  const handleQuickConnect = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomInput.trim().toUpperCase();
    if (cleaned.length < 3) return;
    onAddDevice(cleaned, `PHONE-${cleaned}`);
    setRoomInput('');
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4">
      {/* Primary Scan QR & 3-Digit Connect Bar */}
      <div className="border border-white bg-black p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold">Monitor Cameras</h1>
            <p className="text-xs text-neutral-400">
              Scan a camera phone&apos;s QR code or enter its 3-digit ID to watch live.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshStatuses}
              aria-label="Refresh cameras"
              className="inline-flex items-center justify-center border border-neutral-600 px-3 py-2.5 text-xs text-white hover:border-white min-h-[44px]"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenQrScanner}
              className="inline-flex items-center gap-2 border border-white bg-white px-4 py-2.5 text-xs font-bold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              <QrCode className="h-4 w-4" />
              Scan Camera QR
            </button>
          </div>
        </div>

        <form onSubmit={handleQuickConnect} className="flex gap-2 pt-1">
          <input
            type="text"
            inputMode="numeric"
            maxLength={12}
            value={roomInput}
            onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
            placeholder="Enter 3-digit Phone ID (e.g. 482)"
            className="flex-1 border border-neutral-600 bg-black px-3 py-2 font-mono text-sm tracking-widest text-white focus:border-white focus:outline-none"
          />
          <button
            type="submit"
            className="border border-neutral-500 bg-black px-4 py-2 text-xs font-semibold text-white hover:border-white min-h-[44px]"
          >
            Add &amp; Watch
          </button>
        </form>
      </div>

      {/* Camera Cards Grid */}
      {devices.length === 0 ? (
        <div className="border border-neutral-800 p-8 text-center">
          <QrCode className="mx-auto h-8 w-8 text-neutral-500" />
          <div className="mt-2 text-sm font-semibold">No cameras scanned yet</div>
          <p className="mt-1 text-xs text-neutral-400">
            Open &ldquo;Camera&rdquo; mode on your old phone, then click &ldquo;Scan Camera QR&rdquo; above to add and monitor it.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {devices.map((dev) => {
            const bat = dev.lastTelemetry?.battery ?? null;
            const lastLog = dev.lastTelemetry?.lastLog
              ? new Date(dev.lastTelemetry.lastLog).toLocaleString()
              : 'Waiting for camera...';

            return (
              <div key={dev.roomId} className="border border-neutral-700 bg-black">
                <div
                  onClick={() => onWatchDevice(dev)}
                  className="relative flex aspect-[16/10] cursor-pointer items-center justify-center overflow-hidden border-b border-neutral-800 bg-neutral-950"
                >
                  {dev.lastSnapshot ? (
                    <img
                      src={dev.lastSnapshot}
                      alt={dev.name}
                      className="h-full w-full object-cover opacity-80"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="font-mono text-2xl font-bold tracking-widest text-neutral-500">
                      {dev.roomId}
                    </div>
                  )}

                  <div className="absolute top-2 left-2 right-2 flex items-center justify-between text-[11px] font-mono">
                    <span className="bg-black/80 px-1.5 py-0.5 text-white">
                      ID:{dev.roomId} · {dev.online ? 'ONLINE' : 'OFFLINE'}
                    </span>
                    <div className="flex items-center gap-2 bg-black/80 px-1.5 py-0.5 text-white">
                      {dev.online ? (
                        <Wifi className="h-3.5 w-3.5" />
                      ) : (
                        <WifiOff className="h-3.5 w-3.5 text-neutral-500" />
                      )}
                      {bat !== null && (
                        <span className="inline-flex items-center gap-0.5 tabular-nums">
                          <Battery className="h-3.5 w-3.5" />
                          {bat}%
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="absolute flex h-14 w-14 items-center justify-center rounded-full border-2 border-white bg-black/75 text-white hover:bg-white hover:text-black transition-colors">
                    <Play className="h-6 w-6 ml-0.5" />
                  </div>
                </div>

                <div className="flex items-center justify-between p-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-base font-bold">
                      {dev.name} <span className="font-mono text-xs text-neutral-400">({dev.roomId})</span>
                    </div>
                    <div className="mt-0.5 text-xs text-neutral-400 tabular-nums">
                      Battery: {bat !== null ? `${bat}%` : '--'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-neutral-500 tabular-nums">
                      Log: {lastLog}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onRemoveDevice(dev.roomId)}
                    aria-label="Remove camera"
                    className="flex h-10 w-10 items-center justify-center border border-neutral-700 hover:border-white"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
