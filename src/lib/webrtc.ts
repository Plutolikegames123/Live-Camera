import {BandwidthProfile} from '../types/cctv';

export const INTERNET_ICE_SERVERS: RTCIceServer[] = [
  {urls: 'stun:stun.l.google.com:19302'},
  {urls: 'stun:stun1.l.google.com:19302'},
];

export function capSdpBitrate(sdp: string, maxKbps: number): string {
  const lines = sdp.split('\r\n');
  const out: string[] = [];
  let inVideo = false;
  let addedVideoBw = false;

  for (const line of lines) {
    if (line.startsWith('m=video')) {
      inVideo = true;
      addedVideoBw = false;
      out.push(line);
      continue;
    }
    if (line.startsWith('m=')) {
      inVideo = false;
    }
    if (inVideo && line.startsWith('b=AS:')) {
      continue;
    }
    if (inVideo && line.startsWith('b=TIAS:')) {
      continue;
    }
    out.push(line);
    if (inVideo && !addedVideoBw && line.startsWith('c=IN')) {
      out.push(`b=AS:${maxKbps}`);
      out.push(`b=TIAS:${maxKbps * 1000}`);
      addedVideoBw = true;
    }
  }
  return out.join('\r\n');
}

export async function applySenderBitrateCap(
  pc: RTCPeerConnection,
  profile: BandwidthProfile
): Promise<void> {
  const senders = pc.getSenders();
  for (const sender of senders) {
    if (sender.track?.kind !== 'video') continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = profile.maxKbps * 1000;
      params.encodings[0].maxFramerate = profile.fps;
      params.degradationPreference = 'maintain-framerate';
      await sender.setParameters(params);
    } catch {
      // Some browsers restrict runtime setParameters fields
    }
  }
}

export interface OfflinePeerBundle {
  v: 1;
  t: 'offer' | 'answer';
  sdp: string;
  name?: string;
}

export function encodeOfflineBundle(bundle: OfflinePeerBundle): string {
  const json = JSON.stringify(bundle);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return 'MC1:' + btoa(bin);
}

export function decodeOfflineBundle(raw: string): OfflinePeerBundle | null {
  try {
    const trimmed = raw.trim();
    const b64 = trimmed.startsWith('MC1:') ? trimmed.slice(4) : trimmed;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as OfflinePeerBundle;
    if (parsed && parsed.v === 1 && (parsed.t === 'offer' || parsed.t === 'answer') && typeof parsed.sdp === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    }, timeoutMs);

    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        window.clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
  });
}
