import React, {useState} from 'react';
import {QrCode} from 'lucide-react';
import {SavedCameraDevice} from '../types/cctv';

export type ViewerConnectionMode = 'online' | 'wifi' | 'bluetooth';

interface DeviceListProps {
  connectionMode: ViewerConnectionMode;
  onChangeConnectionMode: (mode: ViewerConnectionMode) => void;
  devices: SavedCameraDevice[];
  onConnectById: (roomId: string) => void;
  onOpenQrScanner: () => void;
  onOpenWifiOffline: () => void;
  onOpenBluetooth: () => void;
}

export const DeviceList: React.FC<DeviceListProps> = ({
  connectionMode,
  onChangeConnectionMode,
  devices,
  onConnectById,
  onOpenQrScanner,
  onOpenWifiOffline,
  onOpenBluetooth,
}) => {
  const [roomInput, setRoomInput] = useState('');

  const handleConnectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = roomInput.trim().toUpperCase();
    if (cleaned.length < 3) return;
    if (connectionMode === 'wifi') {
      onOpenWifiOffline();
      return;
    }
    if (connectionMode === 'bluetooth') {
      onOpenBluetooth();
      return;
    }
    onConnectById(cleaned);
  };

  return (
    <div className="mx-auto max-w-md space-y-5 p-4">
      <div className="text-center">
        <h1 className="text-lg font-bold tracking-widest">CONNECT TO CAMERA</h1>
      </div>

      {/* CHOOSE CONNECTION */}
      <div className="border border-neutral-800 bg-black p-4 space-y-2">
        <div className="text-xs font-bold uppercase tracking-wider text-neutral-400">
          CHOOSE CONNECTION
        </div>
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => onChangeConnectionMode('online')}
            className={`border py-2.5 px-1 text-[11px] font-bold min-h-[42px] ${
              connectionMode === 'online'
                ? 'border-white bg-white text-black'
                : 'border-neutral-700 text-white hover:border-white'
            }`}
          >
            ONLINE
          </button>
          <button
            type="button"
            onClick={() => onChangeConnectionMode('wifi')}
            className={`border py-2.5 px-1 text-[11px] font-bold min-h-[42px] ${
              connectionMode === 'wifi'
                ? 'border-white bg-white text-black'
                : 'border-neutral-700 text-white hover:border-white'
            }`}
          >
            WI-FI / HOTSPOT
          </button>
          <button
            type="button"
            onClick={() => onChangeConnectionMode('bluetooth')}
            className={`border py-2.5 px-1 text-[11px] font-bold min-h-[42px] ${
              connectionMode === 'bluetooth'
                ? 'border-white bg-white text-black'
                : 'border-neutral-700 text-white hover:border-white'
            }`}
          >
            BLUETOOTH
          </button>
        </div>
      </div>

      {connectionMode === 'online' && (
        <>
          {/* METHOD 1: ENTER CAMERA ID */}
          <form onSubmit={handleConnectSubmit} className="border border-white bg-black p-4 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-neutral-400">
              METHOD 1: ENTER CAMERA ID
            </div>
            <input
              type="text"
              inputMode="numeric"
              maxLength={12}
              value={roomInput}
              onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
              placeholder="ENTER CAMERA ID (e.g. 123456)"
              className="w-full border border-neutral-600 bg-black px-3 py-3 text-center font-mono text-base tracking-[0.2em] text-white focus:border-white focus:outline-none"
            />
            <button
              type="submit"
              className="w-full border border-white bg-white py-3 text-xs font-bold uppercase tracking-wider text-black hover:bg-neutral-200 min-h-[44px]"
            >
              CONNECT
            </button>
          </form>

          {/* METHOD 2: SCAN QR CODE */}
          <div className="border border-white bg-black p-4 space-y-3">
            <div className="text-xs font-bold uppercase tracking-wider text-neutral-400">
              METHOD 2: SCAN QR CODE
            </div>
            <button
              type="button"
              onClick={onOpenQrScanner}
              className="inline-flex w-full items-center justify-center gap-2 border border-white bg-black py-3 text-xs font-bold uppercase tracking-wider text-white hover:bg-white hover:text-black min-h-[44px]"
            >
              <QrCode className="h-4 w-4" />
              SCAN QR CODE
            </button>
          </div>

          {devices.length > 0 && (
            <div className="border border-neutral-800 bg-black p-3 space-y-2">
              <div className="text-[11px] uppercase tracking-wider text-neutral-500">
                Recent Cameras
              </div>
              <div className="space-y-1.5">
                {devices.slice(0, 4).map((dev) => (
                  <button
                    key={dev.roomId}
                    type="button"
                    onClick={() => onConnectById(dev.roomId)}
                    className="flex w-full items-center justify-between border border-neutral-800 px-3 py-2 text-left text-xs hover:border-white min-h-[40px]"
                  >
                    <span className="truncate font-semibold">{dev.name}</span>
                    <span className="font-mono text-neutral-400">ID: {dev.roomId}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {connectionMode === 'wifi' && (
        <div className="border border-white bg-black p-4 space-y-3 text-center">
          <div className="text-xs font-bold uppercase tracking-wider">WI-FI / HOTSPOT OFFLINE</div>
          <p className="text-xs text-neutral-400">
            Connect both phones to the same local Wi-Fi or mobile hotspot (no internet required), then scan the Camera&apos;s offline QR code.
          </p>
          <button
            type="button"
            onClick={onOpenWifiOffline}
            className="w-full border border-white bg-white py-3 text-xs font-bold uppercase tracking-wider text-black hover:bg-neutral-200 min-h-[44px]"
          >
            SCAN WI-FI / HOTSPOT QR
          </button>
        </div>
      )}

      {connectionMode === 'bluetooth' && (
        <div className="border border-white bg-black p-4 space-y-3 text-center">
          <div className="text-xs font-bold uppercase tracking-wider">BLUETOOTH DISCOVERY</div>
          <p className="text-xs text-neutral-400">
            Discover and pair nearby Camera devices via Bluetooth, or switch to Wi-Fi / Hotspot if more video bandwidth is needed.
          </p>
          <button
            type="button"
            onClick={onOpenBluetooth}
            className="w-full border border-white bg-white py-3 text-xs font-bold uppercase tracking-wider text-black hover:bg-neutral-200 min-h-[44px]"
          >
            DISCOVER BLUETOOTH DEVICES
          </button>
        </div>
      )}
    </div>
  );
};
