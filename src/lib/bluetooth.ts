// Real Web Bluetooth API client for BLE CCTV cameras / Android BLE GATT Camera Bridges
// Supports Nordic UART Service (NUS) and MonoCam Custom CCTV GATT Service

export const MONOCAM_BLE_SERVICE = '0000cc70-0000-1000-8000-00805f9b34fb';
export const MONOCAM_BLE_FRAME_CHAR = '0000cc71-0000-1000-8000-00805f9b34fb';
export const MONOCAM_BLE_CMD_CHAR = '0000cc72-0000-1000-8000-00805f9b34fb';

export const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_RX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_TX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e';

export const BATTERY_SERVICE_UUID = 0x180f;
export const BATTERY_LEVEL_CHAR_UUID = 0x2a19;

interface BluetoothNavigator extends Navigator {
  bluetooth?: {
    requestDevice(options: {
      acceptAllDevices?: boolean;
      filters?: Array<{services?: Array<string | number>; namePrefix?: string}>;
      optionalServices?: Array<string | number>;
    }): Promise<BluetoothDeviceLike>;
    getAvailability?(): Promise<boolean>;
  };
}

interface BluetoothDeviceLike {
  id: string;
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<BluetoothGattServerLike>;
    disconnect(): void;
  };
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

interface BluetoothGattServerLike {
  getPrimaryService(uuid: string | number): Promise<BluetoothGattServiceLike>;
}

interface BluetoothGattServiceLike {
  getCharacteristic(uuid: string | number): Promise<BluetoothGattCharacteristicLike>;
}

interface BluetoothGattCharacteristicLike {
  value?: DataView;
  readValue(): Promise<DataView>;
  writeValue(value: BufferSource): Promise<void>;
  startNotifications(): Promise<void>;
  addEventListener(type: string, listener: (ev: {target: BluetoothGattCharacteristicLike}) => void): void;
}

export interface BleConnectionState {
  deviceName: string;
  deviceId: string;
  battery: number | null;
  disconnect: () => void;
  sendCommand: (cmd: string) => Promise<void>;
}

export function isWebBluetoothSupported(): boolean {
  const nav = navigator as BluetoothNavigator;
  return typeof navigator !== 'undefined' && Boolean(nav.bluetooth);
}

/**
 * Reassembles JPEG frames streamed over BLE GATT notifications.
 * Supports:
 * - Raw JPEG stream (starts with 0xFF 0xD8, ends with 0xFF 0xD9)
 * - Framed packets: 0x01 (start) + payload, 0x02 (chunk) + payload, 0x03 (end)
 */
class BleJpegAssembler {
  private chunks: Uint8Array[] = [];
  private totalBytes = 0;

  pushPacket(bytes: Uint8Array, onFrame: (dataUrl: string, byteLen: number) => void) {
    if (bytes.length === 0) return;

    // Protocol A: Explicit packet header 0x01/0x02/0x03
    if (bytes[0] === 0x01 && bytes.length > 2 && bytes[1] === 0xff && bytes[2] === 0xd8) {
      this.chunks = [bytes.slice(1)];
      this.totalBytes = bytes.length - 1;
      return;
    }
    if (bytes[0] === 0x02 && this.chunks.length > 0) {
      this.chunks.push(bytes.slice(1));
      this.totalBytes += bytes.length - 1;
      return;
    }
    if (bytes[0] === 0x03 && this.chunks.length > 0) {
      if (bytes.length > 1) {
        this.chunks.push(bytes.slice(1));
        this.totalBytes += bytes.length - 1;
      }
      this.emitFrame(onFrame);
      return;
    }

    // Protocol B: Raw JPEG stream detection (SOI 0xFF 0xD8 ... EOI 0xFF 0xD9)
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      this.chunks = [];
      this.totalBytes = 0;
    }
    if (this.chunks.length > 0 || (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8)) {
      this.chunks.push(bytes);
      this.totalBytes += bytes.length;
      if (this.totalBytes > 160_000) {
        this.chunks = [];
        this.totalBytes = 0;
        return;
      }
      if (bytes.length >= 2 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9) {
        this.emitFrame(onFrame);
      }
    }
  }

  private emitFrame(onFrame: (dataUrl: string, byteLen: number) => void) {
    const merged = new Uint8Array(this.totalBytes);
    let offset = 0;
    for (const part of this.chunks) {
      merged.set(part, offset);
      offset += part.length;
    }
    const blob = new Blob([merged], {type: 'image/jpeg'});
    const url = URL.createObjectURL(blob);
    onFrame(url, this.totalBytes);
    this.chunks = [];
    this.totalBytes = 0;
  }
}

export async function connectBleCamera(
  onFrame: (objectUrl: string, byteLength: number) => void,
  onBattery: (pct: number) => void,
  onDisconnect: () => void
): Promise<BleConnectionState> {
  const nav = navigator as BluetoothNavigator;
  if (!nav.bluetooth) {
    throw new Error('Web Bluetooth is not supported in this browser. Use Chrome on Android/Desktop or Bluetooth Tethering Peer Mode.');
  }

  const device = await nav.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: [MONOCAM_BLE_SERVICE, NUS_SERVICE_UUID, BATTERY_SERVICE_UUID],
  });

  if (!device.gatt) {
    throw new Error('Selected Bluetooth device does not expose a GATT server.');
  }

  const server = await device.gatt.connect();
  const assembler = new BleJpegAssembler();
  let cmdChar: BluetoothGattCharacteristicLike | null = null;
  let battery: number | null = null;

  const handleDisconnect = () => {
    onDisconnect();
  };
  device.addEventListener('gattserverdisconnected', handleDisconnect);

  // Try MonoCam CCTV Service first, then Nordic UART Service
  let frameChar: BluetoothGattCharacteristicLike | null = null;
  try {
    const svc = await server.getPrimaryService(MONOCAM_BLE_SERVICE);
    frameChar = await svc.getCharacteristic(MONOCAM_BLE_FRAME_CHAR);
    cmdChar = await svc.getCharacteristic(MONOCAM_BLE_CMD_CHAR);
  } catch {
    try {
      const nus = await server.getPrimaryService(NUS_SERVICE_UUID);
      frameChar = await nus.getCharacteristic(NUS_TX_CHAR_UUID);
      cmdChar = await nus.getCharacteristic(NUS_RX_CHAR_UUID);
    } catch {
      throw new Error(
        'Connected Bluetooth device does not have MonoCam CCTV or Nordic UART video stream characteristics. Use Bluetooth Tethering Offline Peer Mode for phone-to-phone streaming.'
      );
    }
  }

  if (frameChar) {
    await frameChar.startNotifications();
    frameChar.addEventListener('characteristicvaluechanged', (ev) => {
      const val = ev.target.value;
      if (!val) return;
      const bytes = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      assembler.pushPacket(bytes, onFrame);
    });
  }

  try {
    const batSvc = await server.getPrimaryService(BATTERY_SERVICE_UUID);
    const batChar = await batSvc.getCharacteristic(BATTERY_LEVEL_CHAR_UUID);
    const val = await batChar.readValue();
    battery = val.getUint8(0);
    onBattery(battery);
    await batChar.startNotifications();
    batChar.addEventListener('characteristicvaluechanged', (ev) => {
      if (ev.target.value) {
        onBattery(ev.target.value.getUint8(0));
      }
    });
  } catch {
    // Battery service optional
  }

  return {
    deviceName: device.name || 'Bluetooth Camera',
    deviceId: device.id,
    battery,
    disconnect: () => {
      device.removeEventListener('gattserverdisconnected', handleDisconnect);
      if (device.gatt?.connected) {
        device.gatt.disconnect();
      }
    },
    sendCommand: async (cmd: string) => {
      if (!cmdChar) return;
      const bytes = new TextEncoder().encode(cmd + '\n');
      await cmdChar.writeValue(bytes);
    },
  };
}
