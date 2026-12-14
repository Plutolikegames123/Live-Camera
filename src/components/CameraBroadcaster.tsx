import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Battery,
  Bluetooth,
  Camera,
  Check,
  Copy,
  EyeOff,
  FolderOpen,
  HardDrive,
  Loader2,
  MapPin,
  QrCode,
  RefreshCw,
  Save,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  DriveAuthState,
  initDriveAuth,
  signInToGoogleDrive,
  signOutGoogleDrive,
} from '../lib/driveStorage';
import {
  detectPhoneModelName,
  DirectoryHandleLike,
  getOrCreatePhone3DigitId,
  isDirectoryPickerSupported,
  loadSavedStorageTarget,
  pickSdCardDirectory,
  regeneratePhone3DigitId,
  saveHourlySegment,
  saveStorageTarget,
} from '../lib/storageManager';
import {
  applySenderBitrateCap,
  capSdpBitrate,
  decodeOfflineBundle,
  encodeOfflineBundle,
  INTERNET_ICE_SERVERS,
  waitForIceGathering,
} from '../lib/webrtc';
import {SignalingClient} from '../lib/wsClient';
import {BANDWIDTH_PROFILES, BandwidthPreset, CameraTelemetry, StorageTarget} from '../types/cctv';
import {GoogleDriveSignInButton} from './GoogleDriveSignInButton';
import {PWAInstallButton} from './PWAInstallButton';
import {QrCodeBox} from './QrCodeBox';
import {QrScannerModal} from './QrScannerModal';

interface CameraBroadcasterProps {
  onClose: () => void;
}

interface PendingViewerRequest {
  viewerId: string;
  viewerLabel: string;
  requestedAt: number;
}

const CAMERA_NAME_KEY = 'monocam_device_name';
const ONE_HOUR_SECONDS = 3600;

function formatHms(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export const CameraBroadcaster: React.FC<CameraBroadcasterProps> = ({onClose}) => {
  const [phoneId, setPhoneId] = useState<string>(() => getOrCreatePhone3DigitId());
  const [cameraName, setCameraName] = useState<string>(() => {
    return localStorage.getItem(CAMERA_NAME_KEY) || `Phone ${getOrCreatePhone3DigitId()}`;
  });
  const [address, setAddress] = useState<string | null>(null);
  const [coords, setCoords] = useState<{lat: number; lng: number} | null>(null);
  const [locationPermState, setLocationPermState] = useState<'pending' | 'granted' | 'denied'>('pending');

  const [storageTarget, setStorageTarget] = useState<StorageTarget>(() => loadSavedStorageTarget());
  const [sdDirName, setSdDirName] = useState<string | null>(null);
  const [autoRecSec, setAutoRecSec] = useState(0);
  const [autoRecStatus, setAutoRecStatus] = useState<string>('Auto-recording every 1 hour');

  // Google Drive auth state (used ONLY when storageTarget === 'cloud')
  const [driveAuth, setDriveAuth] = useState<DriveAuthState>({
    signedIn: false,
    email: null,
    displayName: null,
  });
  const [driveLoggingIn, setDriveLoggingIn] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);

  // Remote-controlled camera states (controlled ONLY by authorized Viewer)
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchOn, setTorchOn] = useState(false);
  const [nightMode, setNightMode] = useState(false);
  const [motionDetect, setMotionDetect] = useState(true);
  const [motionTriggered, setMotionTriggered] = useState(false);
  const [preset, setPreset] = useState<BandwidthPreset>('low');

  // Authorization -> Connected -> 3,2,1 -> Screen Off flow
  const [pendingViewers, setPendingViewers] = useState<PendingViewerRequest[]>([]);
  const [authBannerState, setAuthBannerState] = useState<'idle' | 'connected' | 'countdown'>('idle');
  const [countdownNum, setCountdownNum] = useState<number>(0);
  const [screensaver, setScreensaver] = useState(false);

  const [showOfflinePanel, setShowOfflinePanel] = useState(false);
  const [showOfflineQrScanner, setShowOfflineQrScanner] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [cameraPermDenied, setCameraPermDenied] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [viewerCount, setViewerCount] = useState(0);
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [charging, setCharging] = useState(false);
  const [measuredKbps, setMeasuredKbps] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

  // Offline Bluetooth / Hotspot P2P state
  const [offlineOfferCode, setOfflineOfferCode] = useState('');
  const [offlineAnswerInput, setOfflineAnswerInput] = useState('');
  const [offlineStatus, setOfflineStatus] = useState<string>('Idle');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<SignalingClient | null>(null);
  const peerConnsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const offlinePcRef = useRef<RTCPeerConnection | null>(null);
  const wakeLockRef = useRef<{release: () => Promise<void>} | null>(null);
  const prevMotionFrameRef = useRef<Uint8ClampedArray | null>(null);
  const lastTapRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sdDirHandleRef = useRef<DirectoryHandleLike | null>(null);
  const measuredKbpsRef = useRef<number>(0);
  const audioRelayRecorderRef = useRef<MediaRecorder | null>(null);

  // Hourly auto-recorder refs
  const hourlyRecorderRef = useRef<MediaRecorder | null>(null);
  const hourlyChunksRef = useRef<Blob[]>([]);
  const hourlyStartAtRef = useRef<number>(Date.now());
  const restartSegmentRef = useRef<boolean>(true);
  const countdownTimerRef = useRef<number | null>(null);

  const stateRef = useRef({
    phoneId,
    cameraName,
    address,
    coords,
    storageTarget,
    facingMode,
    torchOn,
    nightMode,
    motionDetect,
    motionTriggered,
    preset,
    viewerCount,
    batteryLevel,
    charging,
  });
  stateRef.current = {
    phoneId,
    cameraName,
    address,
    coords,
    storageTarget,
    facingMode,
    torchOn,
    nightMode,
    motionDetect,
    motionTriggered,
    preset,
    viewerCount,
    batteryLevel,
    charging,
  };

  // Init Firebase Google Drive listener
  useEffect(() => {
    const unsub = initDriveAuth((state) => {
      setDriveAuth(state);
    });
    return () => unsub();
  }, []);

  // Detect real phone model name on mount
  useEffect(() => {
    const saved = localStorage.getItem(CAMERA_NAME_KEY);
    if (!saved || saved.startsWith('PHONE-')) {
      void detectPhoneModelName(phoneId).then((detected) => {
        setCameraName(detected);
        localStorage.setItem(CAMERA_NAME_KEY, detected);
      });
    }
  }, [phoneId]);

  const requestLocation = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocationPermState('denied');
      return;
    }
    setLocationPermState('pending');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        setCoords({lat, lng});
        setLocationPermState('granted');
        try {
          const res = await fetch(
            `/api/geocode?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`
          );
          if (res.ok) {
            const data = (await res.json()) as {address?: string};
            if (data.address) {
              setAddress(data.address);
              return;
            }
          }
        } catch {
          // offline fallback
        }
        setAddress(`${lat.toFixed(5)}, ${lng.toFixed(5)}`);
      },
      () => {
        setLocationPermState('denied');
      },
      {enableHighAccuracy: true, timeout: 10000, maximumAge: 60000}
    );
  }, []);

  useEffect(() => {
    requestLocation();
  }, [requestLocation]);

  const playSiren = useCallback(() => {
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      const ctx = audioCtxRef.current ?? new Ctx();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') void ctx.resume();

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      gain.gain.value = 0.25;
      osc.connect(gain);
      gain.connect(ctx.destination);

      const now = ctx.currentTime;
      for (let i = 0; i < 6; i++) {
        osc.frequency.setValueAtTime(i % 2 === 0 ? 880 : 1240, now + i * 0.25);
      }
      osc.start(now);
      osc.stop(now + 1.5);
    } catch {
      // ignore
    }
  }, []);

  const speakTts = useCallback((text: string) => {
    if (!text || typeof window.speechSynthesis === 'undefined') return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text.slice(0, 200));
      utter.rate = 1.0;
      utter.volume = 1.0;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore
    }
  }, []);

  const applyTorch = useCallback(async (enable: boolean) => {
    const stream = streamRef.current;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({
        advanced: [{torch: enable} as MediaTrackConstraintSet],
      });
      setTorchOn(enable);
    } catch {
      setErrorMsg('Torch is not supported on this browser or lens.');
    }
  }, []);

  const startHourlyRecorderSegment = useCallback((stream: MediaStream) => {
    if (typeof MediaRecorder === 'undefined') return;
    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : 'video/webm';

    try {
      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 140_000,
      });
      hourlyChunksRef.current = [];
      hourlyStartAtRef.current = Date.now();
      setAutoRecSec(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          hourlyChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const chunks = hourlyChunksRef.current;
        hourlyChunksRef.current = [];
        const durationSec = Math.max(1, Math.round((Date.now() - hourlyStartAtRef.current) / 1000));
        if (chunks.length > 0) {
          const blob = new Blob(chunks, {type: mimeType});
          if (blob.size > 1024) {
            setAutoRecStatus('Saving hourly recording...');
            try {
              const res = await saveHourlySegment({
                target: stateRef.current.storageTarget,
                blob,
                cameraId: stateRef.current.phoneId,
                cameraName: stateRef.current.cameraName,
                durationSec,
                mimeType,
                sdDirHandle: sdDirHandleRef.current,
              });
              setAutoRecStatus(res.label);
            } catch {
              setAutoRecStatus('Failed to save recording segment');
            }
          }
        }
        if (restartSegmentRef.current && streamRef.current && streamRef.current.active) {
          startHourlyRecorderSegment(streamRef.current);
        }
      };

      hourlyRecorderRef.current = recorder;
      recorder.start(5000);
    } catch {
      setAutoRecStatus('Auto-record unavailable on this browser');
    }
  }, []);

  const flushAndRotateHourlyRecording = useCallback(() => {
    const rec = hourlyRecorderRef.current;
    if (rec && rec.state === 'recording') {
      rec.stop();
    }
  }, []);

  const startCameraStream = useCallback(
    async (targetFacing: 'environment' | 'user') => {
      try {
        setErrorMsg(null);
        setCameraPermDenied(false);
        restartSegmentRef.current = false;
        if (hourlyRecorderRef.current && hourlyRecorderRef.current.state === 'recording') {
          hourlyRecorderRef.current.stop();
        }
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop());
        }
        const profile = BANDWIDTH_PROFILES[stateRef.current.preset];
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: {ideal: targetFacing},
            width: {ideal: profile.width},
            height: {ideal: profile.height},
            frameRate: {ideal: profile.fps, max: 20},
          },
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setIsStreaming(true);

        restartSegmentRef.current = true;
        startHourlyRecorderSegment(stream);

        for (const pc of peerConnsRef.current.values()) {
          const senders = pc.getSenders();
          const newV = stream.getVideoTracks()[0];
          const newA = stream.getAudioTracks()[0];
          for (const s of senders) {
            if (s.track?.kind === 'video' && newV) await s.replaceTrack(newV);
            if (s.track?.kind === 'audio' && newA) await s.replaceTrack(newA);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to access camera & microphone';
        setErrorMsg(`Permission needed: ${msg}`);
        setCameraPermDenied(true);
        setIsStreaming(false);
      }
    },
    [startHourlyRecorderSegment]
  );

  // Hourly timer tick
  useEffect(() => {
    if (!isStreaming) return;
    const id = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - hourlyStartAtRef.current) / 1000);
      setAutoRecSec(elapsed);
      if (elapsed >= ONE_HOUR_SECONDS) {
        flushAndRotateHourlyRecording();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [isStreaming, flushAndRotateHourlyRecording]);

  // Wake Lock (keeps camera running online even while screen is pitch black) + Battery monitor
  useEffect(() => {
    let active = true;
    const acquireWakeLock = async () => {
      try {
        const nav = navigator as unknown as {
          wakeLock?: {request: (type: 'screen') => Promise<{release: () => Promise<void>}>};
        };
        if (nav.wakeLock && document.visibilityState === 'visible') {
          wakeLockRef.current = await nav.wakeLock.request('screen');
        }
      } catch {
        // Wake lock optional
      }
    };
    void acquireWakeLock();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void acquireWakeLock();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const navBat = navigator as unknown as {
      getBattery?: () => Promise<{
        level: number;
        charging: boolean;
        addEventListener: (ev: string, fn: () => void) => void;
        removeEventListener: (ev: string, fn: () => void) => void;
      }>;
    };

    let batObj: Awaited<ReturnType<NonNullable<typeof navBat.getBattery>>> | null = null;
    const updateBat = () => {
      if (!batObj || !active) return;
      setBatteryLevel(Math.round(batObj.level * 100));
      setCharging(batObj.charging);
    };

    if (navBat.getBattery) {
      navBat
        .getBattery()
        .then((b) => {
          if (!active) return;
          batObj = b;
          updateBat();
          b.addEventListener('levelchange', updateBat);
          b.addEventListener('chargingchange', updateBat);
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      wakeLockRef.current?.release().catch(() => {});
      if (batObj) {
        batObj.removeEventListener('levelchange', updateBat);
        batObj.removeEventListener('chargingchange', updateBat);
      }
    };
  }, []);

  // Start camera on mount or lens flip
  useEffect(() => {
    void startCameraStream(facingMode);
    return () => {
      restartSegmentRef.current = false;
      if (hourlyRecorderRef.current && hourlyRecorderRef.current.state === 'recording') {
        hourlyRecorderRef.current.stop();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [facingMode, startCameraStream]);

  // Lightweight audio relay for authorized viewers (supports Earphone button even in low-BW relay mode)
  useEffect(() => {
    if (viewerCount === 0 || !isStreaming || !streamRef.current || typeof MediaRecorder === 'undefined') {
      if (audioRelayRecorderRef.current && audioRelayRecorderRef.current.state === 'recording') {
        audioRelayRecorderRef.current.stop();
      }
      audioRelayRecorderRef.current = null;
      return;
    }

    const audioTracks = streamRef.current.getAudioTracks();
    if (audioTracks.length === 0) return;

    const audioOnlyStream = new MediaStream(audioTracks);
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    try {
      const mr = new MediaRecorder(audioOnlyStream, {
        mimeType: mime,
        audioBitsPerSecond: 16_000,
      });
      audioRelayRecorderRef.current = mr;
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0 && stateRef.current.viewerCount > 0 && wsRef.current?.isConnected()) {
          const reader = new FileReader();
          reader.onloadend = () => {
            if (typeof reader.result === 'string') {
              wsRef.current?.send({
                type: 'relay:audio',
                roomId: stateRef.current.phoneId,
                chunk: reader.result,
                mimeType: ev.data.type || mime,
              });
            }
          };
          reader.readAsDataURL(ev.data);
        }
      };
      mr.start(1500);
      return () => {
        if (mr.state === 'recording') mr.stop();
      };
    } catch {
      // ignore if audio-only MediaRecorder unsupported
    }
  }, [viewerCount, isStreaming]);

  const sendImmediateRelayFrame = useCallback(() => {
    const video = videoRef.current;
    const ws = wsRef.current;
    if (!video || video.readyState < 2 || !ws || !ws.isConnected()) return;
    const s = stateRef.current;
    const profile = BANDWIDTH_PROFILES[s.preset];
    const canvas = canvasRef.current || document.createElement('canvas');
    canvasRef.current = canvas;
    canvas.width = profile.width;
    canvas.height = profile.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.filter = s.nightMode ? 'brightness(1.85) contrast(1.45) grayscale(1)' : 'none';
    ctx.drawImage(video, 0, 0, profile.width, profile.height);
    ctx.filter = 'none';
    const dataUrl = canvas.toDataURL('image/jpeg', profile.jpegQuality);
    ws.send({
      type: 'relay:frame',
      roomId: s.phoneId,
      frame: dataUrl,
      width: profile.width,
      height: profile.height,
      seq: Date.now(),
      motion: false,
    });
  }, []);

  const createPeerForViewer = useCallback(async (viewerId: string) => {
    const ws = wsRef.current;
    const stream = streamRef.current;
    if (!ws || !stream) return;

    const existing = peerConnsRef.current.get(viewerId);
    if (existing) existing.close();

    const pc = new RTCPeerConnection({iceServers: INTERNET_ICE_SERVERS});
    peerConnsRef.current.set(viewerId, pc);

    for (const track of stream.getTracks()) {
      pc.addTrack(track, stream);
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        ws.send({
          type: 'rtc:ice',
          roomId: stateRef.current.phoneId,
          targetId: viewerId,
          payload: ev.candidate,
        });
      }
    };

    pc.ontrack = (ev) => {
      if (ev.track.kind === 'audio' && ev.streams[0]) {
        const audioEl = new Audio();
        audioEl.srcObject = ev.streams[0];
        audioEl.autoplay = true;
        audioEl.play().catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        pc.close();
        if (peerConnsRef.current.get(viewerId) === pc) {
          peerConnsRef.current.delete(viewerId);
        }
      }
    };

    const profile = BANDWIDTH_PROFILES[stateRef.current.preset];
    await applySenderBitrateCap(pc, profile);

    const offer = await pc.createOffer();
    if (offer.sdp) {
      offer.sdp = capSdpBitrate(offer.sdp, profile.maxKbps);
    }
    await pc.setLocalDescription(offer);

    ws.send({
      type: 'rtc:offer',
      roomId: stateRef.current.phoneId,
      targetId: viewerId,
      payload: pc.localDescription,
    });
  }, []);

  // Signaling WebSocket lifecycle
  useEffect(() => {
    const client = new SignalingClient((connected) => {
      setWsConnected(connected);
      if (connected) {
        client.send({
          type: 'camera:register',
          roomId: stateRef.current.phoneId,
          name: stateRef.current.cameraName,
          address: stateRef.current.address,
          lat: stateRef.current.coords?.lat ?? null,
          lng: stateRef.current.coords?.lng ?? null,
        });
      }
    });
    wsRef.current = client;
    client.connect();

    const unsub = client.subscribe(async (msg) => {
      const type = msg.type as string;
      if (type === 'camera:registered') {
        const count = Number(msg.viewerCount || 0);
        setViewerCount(count);
        if (Array.isArray(msg.pendingViewers)) {
          setPendingViewers(msg.pendingViewers as PendingViewerRequest[]);
        }
        sendImmediateRelayFrame();
        const viewers = Array.isArray(msg.viewers) ? (msg.viewers as string[]) : [];
        for (const vid of viewers) {
          void createPeerForViewer(vid);
        }
      } else if (type === 'viewer:authorize_request' && typeof msg.viewerId === 'string') {
        const req: PendingViewerRequest = {
          viewerId: msg.viewerId,
          viewerLabel: typeof msg.viewerLabel === 'string' ? msg.viewerLabel : 'Viewer Device',
          requestedAt: Number(msg.requestedAt || Date.now()),
        };
        setPendingViewers((prev) =>
          prev.some((p) => p.viewerId === req.viewerId) ? prev : [req, ...prev]
        );
      } else if (type === 'viewer:joined') {
        setViewerCount(Number(msg.viewerCount || 0));
        sendImmediateRelayFrame();
        if (typeof msg.viewerId === 'string') {
          void createPeerForViewer(msg.viewerId);
        }
      } else if (type === 'viewer:left') {
        setViewerCount(Number(msg.viewerCount || 0));
        if (typeof msg.viewerId === 'string') {
          setPendingViewers((prev) => prev.filter((p) => p.viewerId !== msg.viewerId));
          const pc = peerConnsRef.current.get(msg.viewerId);
          if (pc) {
            pc.close();
            peerConnsRef.current.delete(msg.viewerId);
          }
        }
      } else if (type === 'rtc:answer' && typeof msg.senderId === 'string') {
        const pc = peerConnsRef.current.get(msg.senderId);
        if (pc && msg.payload) {
          try {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
          } catch {
            // ignore
          }
        }
      } else if (type === 'rtc:ice' && typeof msg.senderId === 'string') {
        const pc = peerConnsRef.current.get(msg.senderId);
        if (pc && msg.payload) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
          } catch {
            // ignore
          }
        }
      } else if (type === 'relay:audio' && msg.from === 'viewer' && typeof msg.chunk === 'string') {
        try {
          const audio = new Audio(msg.chunk);
          await audio.play();
        } catch {
          // ignore
        }
      } else if (type === 'viewer:command') {
        const cmd = msg.command as string;
        if (cmd === 'flip') {
          setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
        } else if (cmd === 'torch') {
          void applyTorch(!stateRef.current.torchOn);
        } else if (cmd === 'night') {
          setNightMode((prev) => !prev);
        } else if (cmd === 'siren') {
          playSiren();
        } else if (cmd === 'tts' && typeof msg.value === 'string') {
          speakTts(msg.value);
        } else if (cmd === 'quality' && typeof msg.value === 'string') {
          const next = msg.value as BandwidthPreset;
          if (BANDWIDTH_PROFILES[next]) {
            setPreset(next);
            for (const pc of peerConnsRef.current.values()) {
              void applySenderBitrateCap(pc, BANDWIDTH_PROFILES[next]);
            }
          }
        } else if (cmd === 'motion_toggle') {
          setMotionDetect((prev) => !prev);
        }
      }
    });

    return () => {
      unsub();
      if (countdownTimerRef.current) window.clearTimeout(countdownTimerRef.current);
      for (const pc of peerConnsRef.current.values()) pc.close();
      peerConnsRef.current.clear();
      offlinePcRef.current?.close();
      client.disconnect();
    };
  }, [applyTorch, createPeerForViewer, playSiren, sendImmediateRelayFrame, speakTts]);

  // Adaptive Sub-100kbps Relay Frame Loop + Telemetry (keeps running during Screen-Off Mode)
  useEffect(() => {
    let seq = 0;
    let bytesWindow = 0;
    let windowStart = Date.now();
    let adaptiveQuality = BANDWIDTH_PROFILES[stateRef.current.preset].jpegQuality;
    let lastFrameAt = 0;
    let lastTelemetryAt = 0;
    let timerId: number | null = null;

    const tick = () => {
      const now = Date.now();
      const s = stateRef.current;
      const profile = BANDWIDTH_PROFILES[s.preset];
      const video = videoRef.current;
      const ws = wsRef.current;

      if (video && video.readyState >= 2 && ws && ws.isConnected()) {
        const minInterval = s.viewerCount > 0 ? Math.round(1000 / profile.fps) : 10_000;
        if (now - lastFrameAt >= minInterval && ws.getBufferedAmount() < 48 * 1024) {
          lastFrameAt = now;
          const canvas = canvasRef.current || document.createElement('canvas');
          canvasRef.current = canvas;
          canvas.width = profile.width;
          canvas.height = profile.height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.filter = s.nightMode ? 'brightness(1.85) contrast(1.45) grayscale(1)' : 'none';
            ctx.drawImage(video, 0, 0, profile.width, profile.height);
            ctx.filter = 'none';

            let motion = false;
            if (s.motionDetect) {
              const sample = ctx.getImageData(0, 0, profile.width, profile.height).data;
              const prev = prevMotionFrameRef.current;
              if (prev && prev.length === sample.length) {
                let diffCount = 0;
                const step = 32 * 4;
                for (let i = 0; i < sample.length; i += step) {
                  if (Math.abs(sample[i] - prev[i]) > 34) diffCount++;
                }
                const totalSamples = Math.ceil(sample.length / step);
                motion = diffCount / Math.max(1, totalSamples) > 0.08;
              }
              prevMotionFrameRef.current = new Uint8ClampedArray(sample);
            }
            if (motion !== s.motionTriggered) {
              setMotionTriggered(motion);
            }

            const dataUrl = canvas.toDataURL('image/jpeg', adaptiveQuality);
            const approxBytes = Math.round((dataUrl.length * 3) / 4);
            bytesWindow += approxBytes;

            const elapsedSec = (now - windowStart) / 1000;
            if (elapsedSec >= 1.5) {
              const currentKbps = Math.round((bytesWindow * 8) / 1000 / elapsedSec);
              const displayKbps = s.viewerCount > 0 ? currentKbps : 0;
              measuredKbpsRef.current = displayKbps;
              setMeasuredKbps(displayKbps);
              if (s.viewerCount > 0) {
                if (currentKbps > profile.maxKbps * 0.92) {
                  adaptiveQuality = Math.max(0.18, adaptiveQuality - 0.05);
                } else if (currentKbps < profile.maxKbps * 0.65) {
                  adaptiveQuality = Math.min(profile.jpegQuality, adaptiveQuality + 0.03);
                }
              }
              bytesWindow = 0;
              windowStart = now;
            }

            seq += 1;
            ws.send({
              type: 'relay:frame',
              roomId: s.phoneId,
              frame: dataUrl,
              width: profile.width,
              height: profile.height,
              seq,
              motion,
            });
          }
        }

        if (now - lastTelemetryAt >= 3000) {
          lastTelemetryAt = now;
          const telemetry: CameraTelemetry = {
            battery: s.batteryLevel,
            charging: s.charging,
            lens: s.facingMode,
            torch: s.torchOn,
            night: s.nightMode,
            motion: s.motionTriggered,
            resolution: `${profile.width}x${profile.height}`,
            fps: profile.fps,
            kbps: measuredKbpsRef.current,
            lastLog: now,
            deviceName: s.cameraName,
            address: s.address,
            lat: s.coords?.lat ?? null,
            lng: s.coords?.lng ?? null,
          };
          ws.send({
            type: 'camera:telemetry',
            roomId: s.phoneId,
            telemetry,
          });
        }
      }

      timerId = window.setTimeout(tick, 75);
    };

    timerId = window.setTimeout(tick, 120);
    return () => {
      if (timerId) window.clearTimeout(timerId);
    };
  }, []);

  const handleAuthorizeDecision = (viewerId: string, approved: boolean) => {
    setPendingViewers((prev) => prev.filter((p) => p.viewerId !== viewerId));
    wsRef.current?.send({
      type: 'camera:authorize',
      roomId: phoneId,
      viewerId,
      approved,
    });

    if (approved) {
      if (countdownTimerRef.current) window.clearTimeout(countdownTimerRef.current);
      setAuthBannerState('connected');

      // Show "Connected", then countdown 3 -> 2 -> 1 -> turn phone screen pitch black
      countdownTimerRef.current = window.setTimeout(() => {
        setAuthBannerState('countdown');
        setCountdownNum(3);

        countdownTimerRef.current = window.setTimeout(() => {
          setCountdownNum(2);

          countdownTimerRef.current = window.setTimeout(() => {
            setCountdownNum(1);

            countdownTimerRef.current = window.setTimeout(() => {
              setAuthBannerState('idle');
              setCountdownNum(0);
              setScreensaver(true);
            }, 900);
          }, 900);
        }, 900);
      }, 900);
    }
  };

  const handleSelectStorageTarget = async (target: StorageTarget) => {
    setStorageTarget(target);
    saveStorageTarget(target);
    setDriveError(null);

    if (target === 'sdcard') {
      if (isDirectoryPickerSupported()) {
        try {
          const handle = await pickSdCardDirectory();
          sdDirHandleRef.current = handle;
          setSdDirName(handle.name);
          setAutoRecStatus(`SD Card folder selected: ${handle.name}`);
        } catch {
          setAutoRecStatus('SD Card mode: saves hourly clips to Downloads / SD storage');
        }
      } else {
        setAutoRecStatus('SD Card mode: saves hourly clips to Downloads / SD storage');
      }
    } else if (target === 'internal') {
      setAutoRecStatus('Internal Storage selected (auto-saves every 1 hour)');
    } else {
      setAutoRecStatus(
        driveAuth.signedIn
          ? 'Google Drive Cloud Storage active (auto-uploads every 1 hour)'
          : 'Sign in with Google Drive below to auto-upload every 1 hour'
      );
    }
  };

  const handleGoogleDriveLogin = async () => {
    setDriveLoggingIn(true);
    setDriveError(null);
    try {
      const state = await signInToGoogleDrive();
      setDriveAuth(state);
      setAutoRecStatus(`Google Drive connected (${state.email || 'Ready'})`);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Google Drive sign-in failed');
    } finally {
      setDriveLoggingIn(false);
    }
  };

  const handleRegenerateId = () => {
    const nextId = regeneratePhone3DigitId();
    setPhoneId(nextId);
    wsRef.current?.send({
      type: 'camera:register',
      roomId: nextId,
      name: cameraName,
      address,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
    });
  };

  const copyPairLink = async () => {
    const url = `${window.location.origin}/?watch=${encodeURIComponent(phoneId)}&name=${encodeURIComponent(cameraName)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedMsg('Link Copied');
      window.setTimeout(() => setCopiedMsg(null), 2000);
    } catch {
      setCopiedMsg(phoneId);
    }
  };

  const createOfflineBluetoothOffer = async () => {
    if (!streamRef.current) return;
    setOfflineStatus('Generating offline QR offer...');
    offlinePcRef.current?.close();

    const pc = new RTCPeerConnection({iceServers: []});
    offlinePcRef.current = pc;

    for (const track of streamRef.current.getTracks()) {
      pc.addTrack(track, streamRef.current);
    }
    const profile = BANDWIDTH_PROFILES[preset];
    await applySenderBitrateCap(pc, profile);

    pc.onconnectionstatechange = () => {
      setOfflineStatus(`Offline link: ${pc.connectionState}`);
      if (pc.connectionState === 'connected') {
        setShowOfflinePanel(false);
        setAuthBannerState('connected');
        window.setTimeout(() => {
          setAuthBannerState('countdown');
          setCountdownNum(3);
          window.setTimeout(() => {
            setCountdownNum(2);
            window.setTimeout(() => {
              setCountdownNum(1);
              window.setTimeout(() => {
                setAuthBannerState('idle');
                setCountdownNum(0);
                setScreensaver(true);
              }, 900);
            }, 900);
          }, 900);
        }, 900);
      }
    };

    const offer = await pc.createOffer();
    if (offer.sdp) offer.sdp = capSdpBitrate(offer.sdp, profile.maxKbps);
    await pc.setLocalDescription(offer);
    await waitForIceGathering(pc, 2000);

    const local = pc.localDescription;
    if (local?.sdp) {
      const code = encodeOfflineBundle({
        v: 1,
        t: 'offer',
        sdp: local.sdp,
        name: cameraName,
      });
      setOfflineOfferCode(code);
      setOfflineStatus('Offer QR ready. Scan this QR on your Viewer phone.');
    }
  };

  const acceptOfflineAnswer = async (codeOverride?: string) => {
    const pc = offlinePcRef.current;
    if (!pc) return;
    const bundle = decodeOfflineBundle(codeOverride ?? offlineAnswerInput);
    if (!bundle || bundle.t !== 'answer') {
      setOfflineStatus('Invalid Answer code.');
      return;
    }
    try {
      await pc.setRemoteDescription({type: 'answer', sdp: bundle.sdp});
      setOfflineStatus('Offline Bluetooth / Hotspot stream connected!');
    } catch (err) {
      setOfflineStatus(err instanceof Error ? err.message : 'Failed to apply answer');
    }
  };

  const handleScreensaverTap = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 350) {
      setScreensaver(false);
    }
    lastTapRef.current = now;
  };

  const qrPayloadUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/?watch=${encodeURIComponent(phoneId)}&name=${encodeURIComponent(cameraName)}`;

  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      {/* Top Bar */}
      <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-xs font-mono text-white tabular-nums">
            {!wsConnected && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            CAMERA ID: {phoneId} · {wsConnected ? 'ONLINE' : 'OFFLINE'}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Exit Camera Mode"
          className="flex h-10 w-10 items-center justify-center border border-neutral-700 hover:border-white shrink-0"
        >
          <X className="h-5 w-5" />
        </button>
      </header>

      {/* ABOVE BANNER: Authorize / Deny -> Connected -> 3, 2, 1 */}
      {pendingViewers.length > 0 && (
        <div className="border-b-2 border-white bg-white px-4 py-3 text-black">
          <div className="mx-auto max-w-md space-y-2">
            <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider">
              <span>Viewer Scanned QR — Authorize?</span>
              <span className="font-mono">{pendingViewers[0].viewerLabel}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleAuthorizeDecision(pendingViewers[0].viewerId, true)}
                className="border-2 border-black bg-black py-2.5 text-xs font-bold uppercase text-white hover:bg-neutral-800 min-h-[44px]"
              >
                Authorize
              </button>
              <button
                type="button"
                onClick={() => handleAuthorizeDecision(pendingViewers[0].viewerId, false)}
                className="border-2 border-black bg-white py-2.5 text-xs font-bold uppercase text-black hover:bg-neutral-200 min-h-[44px]"
              >
                Deny
              </button>
            </div>
          </div>
        </div>
      )}

      {authBannerState !== 'idle' && (
        <div className="border-b-2 border-white bg-white px-4 py-4 text-center text-black">
          <div className="mx-auto max-w-md">
            {authBannerState === 'connected' ? (
              <div className="flex items-center justify-center gap-2 text-base font-bold uppercase tracking-widest">
                <Check className="h-5 w-5" />
                Connected
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-xs font-bold uppercase tracking-widest">
                  Connected · Turning Screen Off In
                </div>
                <div className="font-mono text-4xl font-black tabular-nums">{countdownNum}</div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-md flex-col items-center space-y-3 text-center">
          {/* Direct Auto-Download / Install Camera App Button */}
          <div className="w-full">
            <PWAInstallButton label="Download Camera App" prominent />
          </div>

          {/* Permission Popup Bar if Camera/Mic or Location still needed */}
          {(cameraPermDenied || locationPermState === 'denied') && (
            <div className="w-full border border-white bg-neutral-950 p-3 text-left text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>Permissions Needed</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {cameraPermDenied && (
                  <button
                    type="button"
                    onClick={() => void startCameraStream(facingMode)}
                    className="border border-white bg-white px-3 py-1.5 text-xs font-semibold text-black"
                  >
                    Allow Camera &amp; Mic
                  </button>
                )}
                {locationPermState === 'denied' && (
                  <button
                    type="button"
                    onClick={requestLocation}
                    className="border border-white bg-white px-3 py-1.5 text-xs font-semibold text-black"
                  >
                    Allow Location
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 3-Digit Camera ID + QR Code */}
          <div className="w-full border border-white bg-black p-4">
            <div className="text-xs uppercase tracking-widest text-neutral-400">
              Camera ID &amp; QR Code
            </div>
            <div className="mt-1 font-mono text-4xl font-bold tracking-[0.25em] tabular-nums">
              {phoneId}
            </div>
            <div className="mt-3 flex justify-center">
              <QrCodeBox value={qrPayloadUrl} size={160} />
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={copyPairLink}
                className="inline-flex items-center gap-1.5 border border-neutral-600 px-3 py-2 text-xs hover:border-white min-h-[40px]"
              >
                <Copy className="h-3.5 w-3.5" />
                {copiedMsg || 'Copy Link'}
              </button>
              <button
                type="button"
                onClick={handleRegenerateId}
                className="inline-flex items-center gap-1.5 border border-neutral-600 px-3 py-2 text-xs hover:border-white min-h-[40px]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                New ID
              </button>
              <button
                type="button"
                onClick={() => setShowOfflinePanel(true)}
                className="inline-flex items-center gap-1.5 border border-neutral-600 px-3 py-2 text-xs hover:border-white min-h-[40px]"
              >
                <Bluetooth className="h-3.5 w-3.5" />
                Offline BT / Hotspot
              </button>
            </div>
          </div>

          {/* Hourly Auto-Save Storage Choice (Google Drive Sign-In appears ONLY if CLOUD STORAGE selected) */}
          <div className="w-full border border-neutral-700 bg-neutral-950 p-3 text-left">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                Auto-Save Every 1 Hour To:
              </span>
              <span className="font-mono tabular-nums text-neutral-300">
                {formatHms(autoRecSec)} / 01:00:00
              </span>
            </div>

            <div className="mt-2 grid grid-cols-3 gap-1.5">
              {(
                [
                  {id: 'sdcard', label: 'SD CARD'},
                  {id: 'internal', label: 'INTERNAL'},
                  {id: 'cloud', label: 'CLOUD STORAGE'},
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => void handleSelectStorageTarget(opt.id)}
                  className={`border py-2 px-1 text-[11px] font-semibold min-h-[40px] ${
                    storageTarget === opt.id
                      ? 'border-white bg-white text-black'
                      : 'border-neutral-700 bg-black text-white hover:border-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {storageTarget === 'sdcard' && isDirectoryPickerSupported() && (
              <button
                type="button"
                onClick={() => void handleSelectStorageTarget('sdcard')}
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 border border-neutral-600 py-2 text-xs hover:border-white"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {sdDirName ? `SD Folder: ${sdDirName}` : 'Choose SD Card Folder'}
              </button>
            )}

            {/* Sign in ONLY shown when Cloud Storage is selected */}
            {storageTarget === 'cloud' && (
              <div className="mt-3 border-t border-neutral-800 pt-3 space-y-2">
                {driveAuth.signedIn ? (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-neutral-200">
                      Google Drive: <strong>{driveAuth.email || 'Connected'}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => void signOutGoogleDrive()}
                      className="shrink-0 border border-neutral-600 px-2.5 py-1 text-[11px] hover:border-white"
                    >
                      Sign Out
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[11px] text-neutral-400">
                      Sign in to Google Drive to automatically save hourly footage to Cloud Storage.
                    </p>
                    <GoogleDriveSignInButton
                      onClick={() => void handleGoogleDriveLogin()}
                      loading={driveLoggingIn}
                    />
                  </div>
                )}
                {driveError && <div className="text-[11px] text-white">{driveError}</div>}
              </div>
            )}

            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-neutral-400">
              <span className="truncate">{autoRecStatus}</span>
              <button
                type="button"
                onClick={flushAndRotateHourlyRecording}
                className="shrink-0 inline-flex items-center gap-1 border border-neutral-600 px-2 py-1 text-[11px] text-white hover:border-white"
              >
                <Save className="h-3 w-3" />
                Save Now
              </button>
            </div>
          </div>

          {/* Live Camera Feed Preview (No manual Camera tools; Viewer controls remotely) */}
          <div className="relative w-full overflow-hidden border border-neutral-700 bg-neutral-950 aspect-[4/3]">
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              className={`h-full w-full object-cover ${nightMode ? 'grayscale contrast-150 brightness-150' : ''}`}
            />
            {!isStreaming && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90 p-4 text-xs text-neutral-300">
                <Camera className="mb-2 h-8 w-8" />
                <span>Waiting for camera permission...</span>
              </div>
            )}
            <div className="absolute bottom-1.5 left-1.5 bg-black/80 px-2 py-0.5 text-[11px] font-mono tabular-nums">
              {BANDWIDTH_PROFILES[preset].width}x{BANDWIDTH_PROFILES[preset].height} · {measuredKbps} kbps
            </div>
            {motionTriggered && (
              <div className="absolute top-1.5 right-1.5 border border-white bg-white px-1.5 py-0.5 text-[10px] font-bold text-black">
                MOTION
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="w-full border border-white bg-neutral-950 px-3 py-2 text-xs text-white">
              {errorMsg}
            </div>
          )}

          {/* Device Identity & Location shared only with Authorized Viewer */}
          <div className="w-full border border-neutral-800 bg-neutral-950 p-3 text-left text-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold truncate">{cameraName}</span>
              <span className="font-mono tabular-nums text-neutral-400">
                <Battery className="inline h-3.5 w-3.5 mr-1" />
                {batteryLevel !== null ? `${batteryLevel}%${charging ? '+' : ''}` : '--%'} · Viewers:{' '}
                {viewerCount}
              </span>
            </div>
            <div className="flex items-start gap-1.5 text-[11px] text-neutral-400">
              <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span className="break-words">
                {address
                  ? address
                  : coords
                  ? `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`
                  : 'Waiting for location...'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setScreensaver(true)}
            className="inline-flex w-full items-center justify-center gap-2 border border-neutral-700 bg-black py-3 text-xs font-semibold text-white hover:border-white min-h-[44px]"
          >
            <EyeOff className="h-4 w-4" />
            Turn Screen Off (Keep Camera Online)
          </button>
        </div>
      </div>

      {/* Pitch-Black Screen-Off Mode (Camera, WebRTC/Relay, and Auto-Record stay active!) */}
      {screensaver && (
        <div
          onClick={handleScreensaverTap}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black select-none"
        >
          <p className="text-[11px] text-neutral-900">Double-tap anywhere to wake screen</p>
        </div>
      )}

      {/* Offline Bluetooth / Hotspot QR Pairing Modal */}
      {showOfflinePanel && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/90 p-4 overflow-y-auto">
          <div className="w-full max-w-md border border-white bg-black p-5 text-white">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Offline Bluetooth / Hotspot Link</h2>
              <button type="button" onClick={() => setShowOfflinePanel(false)} className="p-1">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-2 text-xs text-neutral-300 leading-relaxed">
              Connect the two phones over Hotspot or Bluetooth Tethering with no internet, then scan QR codes between the Camera App and Viewer App.
            </p>

            <div className="mt-3 border border-neutral-800 bg-neutral-950 p-2 text-xs font-mono">
              Status: {offlineStatus}
            </div>

            <button
              type="button"
              onClick={createOfflineBluetoothOffer}
              className="mt-3 w-full border border-white bg-white py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              1. Generate Camera Offer QR
            </button>

            {offlineOfferCode && (
              <div className="mt-3 flex flex-col items-center space-y-2 border border-neutral-800 p-3">
                <div className="text-[11px] text-neutral-400">Scan this QR on Viewer Phone:</div>
                <QrCodeBox value={offlineOfferCode} size={200} />
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(offlineOfferCode)}
                  className="w-full border border-neutral-600 py-2 text-xs hover:border-white"
                >
                  Copy Offer Code
                </button>
              </div>
            )}

            <div className="mt-4 space-y-2">
              <label className="block text-xs text-neutral-400">2. Scan or Paste Viewer Answer</label>
              <button
                type="button"
                onClick={() => setShowOfflineQrScanner(true)}
                className="inline-flex w-full items-center justify-center gap-2 border border-white bg-black py-2.5 text-xs font-semibold text-white hover:bg-neutral-900 min-h-[44px]"
              >
                <QrCode className="h-4 w-4" />
                Scan Viewer Answer QR
              </button>
              <textarea
                value={offlineAnswerInput}
                onChange={(e) => setOfflineAnswerInput(e.target.value)}
                rows={2}
                placeholder="Or paste MC1:... answer from Viewer"
                className="w-full border border-neutral-700 bg-black p-2 font-mono text-[11px] text-white"
              />
              <button
                type="button"
                onClick={() => void acceptOfflineAnswer()}
                className="w-full border border-white bg-white py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
              >
                Connect Offline Stream
              </button>
            </div>
          </div>
        </div>
      )}

      {showOfflineQrScanner && (
        <QrScannerModal
          rawMode
          title="Scan Viewer Answer QR"
          subtitle="Point at the Answer QR shown on the Viewer phone."
          onDetected={(code) => {
            setShowOfflineQrScanner(false);
            setOfflineAnswerInput(code);
            void acceptOfflineAnswer(code);
          }}
          onClose={() => setShowOfflineQrScanner(false)}
        />
      )}
    </div>
  );
};
