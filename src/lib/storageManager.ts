import {CloudRecordingItem, LocalRecordingItem, StorageTarget} from '../types/cctv';
import {
  isDriveSignedIn,
  uploadVideoToGoogleDrive,
} from './driveStorage';
import {saveLocalRecording} from './localStore';

const PHONE_ID_KEY = 'monocam_phone_3digit_id_v1';
const STORAGE_TARGET_KEY = 'monocam_storage_target_v1';

export interface DirectoryHandleLike {
  name: string;
  getFileHandle(
    name: string,
    options?: {create?: boolean}
  ): Promise<{
    createWritable(): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
    }>;
  }>;
  requestPermission?(options?: {mode?: 'read' | 'readwrite'}): Promise<'granted' | 'denied' | 'prompt'>;
}

export function getOrCreatePhone3DigitId(): string {
  try {
    const existing = localStorage.getItem(PHONE_ID_KEY);
    if (existing && /^\d{3}$/.test(existing)) {
      return existing;
    }
    const generated = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
    localStorage.setItem(PHONE_ID_KEY, generated);
    return generated;
  } catch {
    return String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  }
}

export function regeneratePhone3DigitId(): string {
  const generated = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  try {
    localStorage.setItem(PHONE_ID_KEY, generated);
  } catch {
    // ignore
  }
  return generated;
}

export async function detectPhoneModelName(fallbackId: string): Promise<string> {
  try {
    const nav = navigator as unknown as {
      userAgentData?: {
        model?: string;
        platform?: string;
        getHighEntropyValues?: (hints: string[]) => Promise<{model?: string; platform?: string}>;
      };
    };
    if (nav.userAgentData?.getHighEntropyValues) {
      const info = await nav.userAgentData.getHighEntropyValues(['model', 'platform']);
      if (info.model && info.model.trim()) {
        return info.model.trim().slice(0, 40);
      }
      if (info.platform && info.platform.trim()) {
        return `${info.platform.trim()} (${fallbackId})`.slice(0, 40);
      }
    }
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return `iPhone (${fallbackId})`;
    if (/iPad/i.test(ua)) return `iPad (${fallbackId})`;
    const androidMatch = ua.match(/Android\s+[\d.]+;\s*([^;)]+)/i);
    if (androidMatch?.[1] && !/Build\//i.test(androidMatch[1])) {
      return androidMatch[1].trim().slice(0, 40);
    }
    if (/Android/i.test(ua)) return `Android Phone (${fallbackId})`;
  } catch {
    // ignore
  }
  return `Camera Phone (${fallbackId})`;
}

export function loadSavedStorageTarget(): StorageTarget {
  try {
    const val = localStorage.getItem(STORAGE_TARGET_KEY);
    if (val === 'cloud' || val === 'internal' || val === 'sdcard') {
      return val;
    }
  } catch {
    // ignore
  }
  // Default to internal so no Google Sign-In prompt is shown unless user picks Cloud Storage
  return 'internal';
}

export function saveStorageTarget(target: StorageTarget): void {
  try {
    localStorage.setItem(STORAGE_TARGET_KEY, target);
  } catch {
    // ignore
  }
}

export function isDirectoryPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as {showDirectoryPicker?: unknown}).showDirectoryPicker === 'function'
  );
}

export async function pickSdCardDirectory(): Promise<DirectoryHandleLike> {
  const win = window as unknown as {
    showDirectoryPicker?: (opts?: {mode?: 'read' | 'readwrite'}) => Promise<DirectoryHandleLike>;
  };
  if (!win.showDirectoryPicker) {
    throw new Error('Folder picker is not supported on this browser. Files will download to your device storage instead.');
  }
  return win.showDirectoryPicker({mode: 'readwrite'});
}

export async function uploadRecordingToCloud(
  blob: Blob,
  cameraId: string,
  cameraName: string,
  durationSec: number,
  mimeType: string,
  fileNameOverride?: string
): Promise<CloudRecordingItem> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
  const fileName = fileNameOverride || `CCTV-${cameraId}-${stamp}.${ext}`;

  if (isDriveSignedIn()) {
    return uploadVideoToGoogleDrive({
      blob,
      fileName,
      cameraId,
      cameraName,
      durationSec,
      mimeType,
    });
  }

  const res = await fetch('/api/recordings', {
    method: 'POST',
    headers: {
      'Content-Type': mimeType || 'video/webm',
      'x-camera-id': cameraId,
      'x-camera-name': cameraName,
      'x-duration-sec': String(Math.max(1, Math.round(durationSec))),
    },
    body: blob,
  });
  if (!res.ok) {
    throw new Error(`Cloud upload failed (${res.status})`);
  }
  const data = (await res.json()) as {recording: CloudRecordingItem};
  return data.recording;
}

export async function listCloudRecordings(): Promise<CloudRecordingItem[]> {
  const res = await fetch('/api/recordings');
  if (!res.ok) {
    throw new Error('Failed to load cloud recordings');
  }
  const data = (await res.json()) as {recordings: CloudRecordingItem[]};
  return data.recordings ?? [];
}

export async function deleteCloudRecording(id: string): Promise<void> {
  const res = await fetch(`/api/recordings/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    throw new Error('Failed to delete cloud recording');
  }
}

export async function saveHourlySegment(params: {
  target: StorageTarget;
  blob: Blob;
  cameraId: string;
  cameraName: string;
  durationSec: number;
  mimeType: string;
  sdDirHandle: DirectoryHandleLike | null;
}): Promise<{label: string; cloudId?: string}> {
  const {target, blob, cameraId, cameraName, durationSec, mimeType, sdDirHandle} = params;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
  const fileName = `CCTV-${cameraId}-${stamp}.${ext}`;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  if (target === 'cloud') {
    if (isDriveSignedIn()) {
      try {
        const uploaded = await uploadVideoToGoogleDrive({
          blob,
          fileName,
          cameraId,
          cameraName,
          durationSec,
          mimeType,
        });
        return {label: `Saved to Google Drive (${uploaded.fileName})`, cloudId: uploaded.id};
      } catch {
        // Fallback to Internal IndexedDB if offline or Drive upload interrupted
      }
    }

    const fallbackItem: LocalRecordingItem = {
      id,
      fileName,
      cameraId,
      cameraName,
      storageTarget: 'internal',
      createdAt: Date.now(),
      durationSec,
      sizeBytes: blob.size,
      mimeType,
      blob,
    };
    await saveLocalRecording(fallbackItem);
    return {
      label: isDriveSignedIn()
        ? `Drive unreachable — cached locally (${fileName})`
        : `Sign in to Google Drive to upload — saved locally (${fileName})`,
    };
  }

  if (target === 'sdcard' && sdDirHandle) {
    try {
      if (sdDirHandle.requestPermission) {
        await sdDirHandle.requestPermission({mode: 'readwrite'});
      }
      const fileHandle = await sdDirHandle.getFileHandle(fileName, {create: true});
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      return {label: `Saved to SD Card (${sdDirHandle.name}/${fileName})`};
    } catch {
      // Fallback to IndexedDB + download trigger
    }
  }

  const localItem: LocalRecordingItem = {
    id,
    fileName,
    cameraId,
    cameraName,
    storageTarget: target,
    createdAt: Date.now(),
    durationSec,
    sizeBytes: blob.size,
    mimeType,
    blob,
  };
  await saveLocalRecording(localItem);

  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch {
    // ignore background download restriction
  }

  return {
    label:
      target === 'sdcard'
        ? `Saved to Device / Downloads (${fileName})`
        : `Saved to Internal Storage (${fileName})`,
  };
}
