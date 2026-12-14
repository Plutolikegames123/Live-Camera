export type BandwidthPreset = 'ultra' | 'low' | 'balanced' | 'hq';

export type TransportMode = 'auto' | 'webrtc' | 'relay' | 'bluetooth';

export type StorageTarget = 'cloud' | 'internal' | 'sdcard';

export interface BandwidthProfile {
  id: BandwidthPreset;
  label: string;
  maxKbps: number;
  width: number;
  height: number;
  fps: number;
  jpegQuality: number;
}

export const BANDWIDTH_PROFILES: Record<BandwidthPreset, BandwidthProfile> = {
  ultra: {
    id: 'ultra',
    label: 'Ultra-Low (45 kbps)',
    maxKbps: 45,
    width: 320,
    height: 240,
    fps: 4,
    jpegQuality: 0.34,
  },
  low: {
    id: 'low',
    label: 'Smooth <100k (85 kbps)',
    maxKbps: 85,
    width: 426,
    height: 320,
    fps: 8,
    jpegQuality: 0.42,
  },
  balanced: {
    id: 'balanced',
    label: 'Standard (180 kbps)',
    maxKbps: 180,
    width: 640,
    height: 480,
    fps: 12,
    jpegQuality: 0.55,
  },
  hq: {
    id: 'hq',
    label: 'High (450 kbps)',
    maxKbps: 450,
    width: 854,
    height: 640,
    fps: 18,
    jpegQuality: 0.72,
  },
};

export interface CameraTelemetry {
  battery: number | null;
  charging: boolean;
  lens: 'environment' | 'user';
  torch: boolean;
  night: boolean;
  motion: boolean;
  resolution: string;
  fps: number;
  kbps: number;
  lastLog: number;
  deviceName?: string;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
}

export interface SavedCameraDevice {
  roomId: string;
  name: string;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  pin?: string;
  locked?: boolean;
  addedAt: number;
  lastSnapshot?: string | null;
  lastTelemetry?: CameraTelemetry | null;
  online?: boolean;
  source: 'internet' | 'bluetooth';
}

export interface LocalRecordingItem {
  id: string;
  fileName: string;
  cameraId: string;
  cameraName: string;
  storageTarget: StorageTarget;
  createdAt: number;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
  blob: Blob;
  cloudId?: string;
}

export interface CloudRecordingItem {
  id: string;
  fileName: string;
  cameraId: string;
  cameraName: string;
  createdAt: number;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
}

export interface SavedPhotoItem {
  id: string;
  fileName: string;
  cameraId: string;
  cameraName: string;
  createdAt: number;
  sizeBytes: number;
  mimeType: string;
  blob: Blob;
  driveId?: string;
}

export type RemoteCommand =
  | 'flip'
  | 'torch'
  | 'night'
  | 'siren'
  | 'tts'
  | 'quality'
  | 'snapshot'
  | 'zoom'
  | 'motion_toggle';
