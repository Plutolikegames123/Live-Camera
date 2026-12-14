import {CloudRecordingItem, LocalRecordingItem, SavedPhotoItem, StorageTarget} from '../types/cctv';
import {isDriveSignedIn, uploadVideoToGoogleDrive} from './driveStorage';
import {saveLocalPhoto, saveLocalRecording} from './localStore';

const PHONE_ID_KEY = 'monocam_camera_6digit_id_v1';
const STORAGE_TARGET_KEY = 'monocam_storage_target_v1';
const PHOTO_AUTO_SAVE_KEY = 'monocam_auto_save_photos_v1';
const PHOTO_STORAGE_CHOICE_KEY = 'monocam_photo_storage_choice_v1';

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

function generateRandom6DigitId(): string {
  return String(100000 + Math.floor(Math.random() * 900000));
}

export function getOrCreatePhone3DigitId(): string {
  try {
    const existing = localStorage.getItem(PHONE_ID_KEY);
    if (existing && /^\d{6}$/.test(existing)) {
      return existing;
    }
    const generated = generateRandom6DigitId();
    localStorage.setItem(PHONE_ID_KEY, generated);
    return generated;
  } catch {
    return generateRandom6DigitId();
  }
}

export function regeneratePhone3DigitId(): string {
  const generated = generateRandom6DigitId();
  try {
    localStorage.setItem(PHONE_ID_KEY, generated);
  } catch {
    // ignore
  }
  return generated;
}

export function loadAutoSavePhotos(): boolean {
  try {
    const raw = localStorage.getItem(PHOTO_AUTO_SAVE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function saveAutoSavePhotos(enabled: boolean): void {
  try {
    localStorage.setItem(PHOTO_AUTO_SAVE_KEY, String(enabled));
  } catch {
    // ignore
  }
}

export function loadPhotoStorageChoice(): 'local' | 'cloud' {
  try {
    const val = localStorage.getItem(PHOTO_STORAGE_CHOICE_KEY);
    return val === 'cloud' ? 'cloud' : 'local';
  } catch {
    return 'local';
  }
}

export function savePhotoStorageChoice(choice: 'local' | 'cloud'): void {
  try {
    localStorage.setItem(PHOTO_STORAGE_CHOICE_KEY, choice);
  } catch {
    // ignore
  }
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

export async function saveCapturedPhoto(params: {
  blob: Blob;
  cameraId: string;
  cameraName: string;
  target: 'local' | 'cloud';
  triggerDownload?: boolean;
}): Promise<{label: string; item: SavedPhotoItem}> {
  const {blob, cameraId, cameraName, target, triggerDownload = false} = params;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `PHOTO-${cameraId}-${stamp}.jpg`;
  const id = `photo_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  let driveId: string | undefined;
  let label = `Saved locally (${fileName})`;

  if (target === 'cloud') {
    if (isDriveSignedIn()) {
      try {
        const uploaded = await uploadVideoToGoogleDrive({
          blob,
          fileName,
          cameraId,
          cameraName,
          durationSec: 0,
          mimeType: 'image/jpeg',
        });
        driveId = uploaded.id;
        label = `Saved to Google Drive (${fileName})`;
      } catch {
        label = `Drive unreachable — saved locally (${fileName})`;
      }
    } else {
      label = `Sign in to Google Drive to sync — saved locally (${fileName})`;
    }
  }

  const item: SavedPhotoItem = {
    id,
    fileName,
    cameraId,
    cameraName,
    createdAt: Date.now(),
    sizeBytes: blob.size,
    mimeType: 'image/jpeg',
    blob,
    driveId,
  };
  await saveLocalPhoto(item);

  if (triggerDownload && target === 'local') {
    try {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch {
      // ignore
    }
  }

  return {label, item};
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
        // Fallback to Internal IndexedDB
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
      // Fallback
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
    // ignore
  }

  return {
    label:
      target === 'sdcard'
        ? `Saved to Device / Downloads (${fileName})`
        : `Saved to Internal Storage (${fileName})`,
  };
}
