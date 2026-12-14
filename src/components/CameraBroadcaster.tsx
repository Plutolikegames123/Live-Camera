import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Bluetooth, Camera, Check, EyeOff, MapPin, QrCode, X} from 'lucide-react';
import {
  DriveAuthState,
  initDriveAuth,
  signInToGoogleDrive,
  signOutGoogleDrive,
} from '../lib/driveStorage';
import {
  detectPhoneModelName,
  getOrCreatePhone3DigitId,
  loadPhotoStorageChoice,
  saveCapturedPhoto,
  savePhotoStorageChoice,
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
import {BANDWIDTH_PROFILES, BandwidthPreset, CameraTelemetry} from '../types/cctv';
import {GoogleDriveSignInButton} from './GoogleDriveSignInButton';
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

export const CameraBroadcaster: React.FC<CameraBroadcasterProps> = ({onClose}) => {
  const [phoneId] = useState<string>(() => getOrCreatePhone3DigitId());
  const [cameraName, setCameraName] = useState<string>(() => {
    return localStorage.getItem(CAMERA_NAME_KEY) || `Phone ${phoneId}`;
  });

  // Location is ONLY requested when Camera owner explicitly taps Share Location
  const [locationSharing, setLocationSharing] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [coords, setCoords] = useState<{lat: number; lng: number} | null>(null);
  const [locationMsg, setLocationMsg] = useState<string | null>(null);

  // Photo storage choice: Local (default, zero sign-in) vs Google Drive
  const [photoStorage, setPhotoStorage] = useState<'local' | 'cloud'>(() => loadPhotoStorageChoice());
  const [driveAuth, setDriveAuth] = useState<DriveAuthState>({
    signedIn: false,
    email: null,
    displayName: null,
  });
  const [driveLoggingIn, setDriveLoggingIn] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [photoStatus, setPhotoStatus] = useState<string | null>(null);

  // Camera state controlled by authorized Viewer
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [torchOn, setTorchOn] = useState(false);
  const [nightMode, setNightMode] = useState(false);
  const [preset, setPreset] = useState<BandwidthPreset>('low');

  // Authorization -> Connected -> 3, 2, 1 -> Display Off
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
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Offline Wi-Fi / Hotspot pairing state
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
  const lastTapRef = useRef<number>(0);
  const measuredKbpsRef = useRef<number>(0);
  const countdownTimerRef = useRef<number | null>(null);

  const stateRef = useRef({
    phoneId,
    cameraName,
    address,
    coords,
    locationSharing,
    photoStorage,
    facingMode,
    zoomLevel,
    torchOn,
    nightMode,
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
    locationSharing,
    photoStorage,
    facingMode,
    zoomLevel,
    torchOn,
    nightMode,
    preset,
    viewerCount,
    batteryLevel,
    charging,
  };

  useEffect(() => {
    return initDriveAuth((state) => {
      setDriveAuth(state);
    });
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem(CAMERA_NAME_KEY);
    if (!saved || saved.startsWith('PHONE-')) {
      void detectPhoneModelName(phoneId).then((detected) => {
        setCameraName(detected);
        localStorage.setItem(CAMERA_NAME_KEY, detected);
      });
    }
  }, [phoneId]);

  const toggleLocationSharing = () => {
    if (locationSharing) {
      setLocationSharing(false);
      setCoords(null);
      setAddress(null);
      setLocationMsg(null);
      wsRef.current?.send({
        type: 'camera:register',
        roomId: phoneId,
        name: cameraName,
        address: null,
        lat: null,
        lng: null,
      });
      return;
    }

    if (!('geolocation' in navigator)) {
      setLocationMsg('Location unavailable on this device.');
      return;
    }

    setLocationMsg('Requesting location permission...');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        setCoords({lat, lng});
        setLocationSharing(true);
        setLocationMsg('Location shared with authorized Viewer');
        let resolvedAddr = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        try {
          const res = await fetch(
            `/api/geocode?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`
          );
          if (res.ok) {
            const data = (await res.json()) as {address?: string};
            if (data.address) resolvedAddr = data.address;
          }
        } catch {
          // offline fallback
        }
        setAddress(resolvedAddr);
        wsRef.current?.send({
          type: 'camera:register',
          roomId: phoneId,
          name: cameraName,
          address: resolvedAddr,
          lat,
          lng,
        });
      },
      () => {
        setLocationSharing(false);
        setLocationMsg('Location permission denied.');
      },
      {enableHighAccuracy: true, timeout: 10000, maximumAge: 60000}
    );
  };

  const applyTorch = useCallback(async (enable: boolean) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    try {
      await track.applyConstraints({
        advanced: [{torch: enable} as MediaTrackConstraintSet],
      });
      setTorchOn(enable);
    } catch {
      // Torch unsupported on this device/browser
    }
  }, []);

  const captureAndSavePhoto = useCallback(async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const z = stateRef.current.zoomLevel;
    const sw = canvas.width / z;
    const sh = canvas.height / z;
    const sx = (canvas.width - sw) / 2;
    const sy = (canvas.height - sh) / 2;
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      async (blob) => {
        if (!blob) return;
        const res = await saveCapturedPhoto({
          blob,
          cameraId: stateRef.current.phoneId,
          cameraName: stateRef.current.cameraName,
          target: stateRef.current.photoStorage,
          triggerDownload: stateRef.current.photoStorage === 'local',
        });
        setPhotoStatus(res.label);
        window.setTimeout(() => setPhotoStatus(null), 3500);
      },
      'image/jpeg',
      0.9
    );
  }, []);

  const startCameraStream = useCallback(async (targetFacing: 'environment' | 'user') => {
    try {
      setErrorMsg(null);
      setCameraPermDenied(false);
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
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setIsStreaming(true);

      for (const pc of peerConnsRef.current.values()) {
        const newV = stream.getVideoTracks()[0];
        for (const s of pc.getSenders()) {
          if (s.track?.kind === 'video' && newV) await s.replaceTrack(newV);
        }
      }
    } catch {
      setErrorMsg('Camera permission is required so this phone can stream video.');
      setCameraPermDenied(true);
      setIsStreaming(false);
    }
  }, []);

  // Wake Lock + Battery monitor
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
    const onVis = () => {
      if (document.visibilityState === 'visible') void acquireWakeLock();
    };
    document.addEventListener('visibilitychange', onVis);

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
      document.removeEventListener('visibilitychange', onVis);
      wakeLockRef.current?.release().catch(() => {});
      if (batObj) {
        batObj.removeEventListener('levelchange', updateBat);
        batObj.removeEventListener('chargingchange', updateBat);
      }
    };
  }, []);

  useEffect(() => {
    void startCameraStream(facingMode);
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [facingMode, startCameraStream]);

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

    const vw = video.videoWidth || profile.width;
    const vh = video.videoHeight || profile.height;
    const z = s.zoomLevel;
    const sw = vw / z;
    const sh = vh / z;
    const sx = (vw - sw) / 2;
    const sy = (vh - sh) / 2;
    ctx.filter = s.nightMode ? 'brightness(1.85) contrast(1.45) grayscale(1)' : 'none';
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, profile.width, profile.height);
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
          address: stateRef.current.locationSharing ? stateRef.current.address : null,
          lat: stateRef.current.locationSharing ? stateRef.current.coords?.lat ?? null : null,
          lng: stateRef.current.locationSharing ? stateRef.current.coords?.lng ?? null : null,
        });
      }
    });
    wsRef.current = client;
    client.connect();

    const unsub = client.subscribe(async (msg) => {
      const type = msg.type as string;
      if (type === 'camera:registered') {
        setViewerCount(Number(msg.viewerCount || 0));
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
        const nextCount = Number(msg.viewerCount || 0);
        setViewerCount(nextCount);
        if (nextCount === 0) {
          setScreensaver(false);
        }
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
      } else if (type === 'viewer:command') {
        const cmd = msg.command as string;
        if (cmd === 'flip') {
          setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
        } else if (cmd === 'torch') {
          void applyTorch(!stateRef.current.torchOn);
        } else if (cmd === 'night') {
          setNightMode((prev) => !prev);
        } else if (cmd === 'snapshot') {
          void captureAndSavePhoto();
        } else if (cmd === 'zoom' && typeof msg.value === 'number') {
          const z = Math.max(1, Math.min(3, msg.value));
          setZoomLevel(z);
          const track = streamRef.current?.getVideoTracks()[0];
          if (track) {
            track
              .applyConstraints({advanced: [{zoom: z} as unknown as MediaTrackConstraintSet]})
              .catch(() => {});
          }
        } else if (cmd === 'quality' && typeof msg.value === 'string') {
          const next = msg.value as BandwidthPreset;
          if (BANDWIDTH_PROFILES[next]) {
            setPreset(next);
            for (const pc of peerConnsRef.current.values()) {
              void applySenderBitrateCap(pc, BANDWIDTH_PROFILES[next]);
            }
          }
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
  }, [applyTorch, captureAndSavePhoto, createPeerForViewer, sendImmediateRelayFrame]);

  // Adaptive Relay Frame Loop + Telemetry (active while screen is off)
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
            const vw = video.videoWidth || profile.width;
            const vh = video.videoHeight || profile.height;
            const z = s.zoomLevel;
            const sw = vw / z;
            const sh = vh / z;
            const sx = (vw - sw) / 2;
            const sy = (vh - sh) / 2;

            ctx.filter = s.nightMode ? 'brightness(1.85) contrast(1.45) grayscale(1)' : 'none';
            ctx.drawImage(video, sx, sy, sw, sh, 0, 0, profile.width, profile.height);
            ctx.filter = 'none';

            const dataUrl = canvas.toDataURL('image/jpeg', adaptiveQuality);
            const approxBytes = Math.round((dataUrl.length * 3) / 4);
            bytesWindow += approxBytes;

            const elapsedSec = (now - windowStart) / 1000;
            if (elapsedSec >= 1.5) {
              const currentKbps = Math.round((bytesWindow * 8) / 1000 / elapsedSec);
              const displayKbps = s.viewerCount > 0 ? currentKbps : 0;
              measuredKbpsRef.current = displayKbps;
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
              motion: false,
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
            motion: false,
            resolution: `${profile.width}x${profile.height}`,
            fps: profile.fps,
            kbps: measuredKbpsRef.current,
            lastLog: now,
            deviceName: s.cameraName,
            address: s.locationSharing ? s.address : null,
            lat: s.locationSharing ? s.coords?.lat ?? null : null,
            lng: s.locationSharing ? s.coords?.lng ?? null : null,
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

  const handleDisconnectViewers = () => {
    for (const pc of peerConnsRef.current.values()) pc.close();
    peerConnsRef.current.clear();
    offlinePcRef.current?.close();
    setScreensaver(false);
    setViewerCount(0);
    // Re-register room cleanly to drop active authorized viewer session
    wsRef.current?.disconnect();
    window.setTimeout(() => wsRef.current?.connect(), 200);
  };

  const handleSelectPhotoStorage = (choice: 'local' | 'cloud') => {
    setPhotoStorage(choice);
    savePhotoStorageChoice(choice);
    setDriveError(null);
  };

  const handleGoogleDriveLogin = async () => {
    setDriveLoggingIn(true);
    setDriveError(null);
    try {
      const state = await signInToGoogleDrive();
      setDriveAuth(state);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setDriveLoggingIn(false);
    }
  };

  const createOfflineWifiOffer = async () => {
    if (!streamRef.current) return;
    setOfflineStatus('Generating local Wi-Fi / Hotspot QR...');
    offlinePcRef.current?.close();

    const pc = new RTCPeerConnection({iceServers: []});
    offlinePcRef.current = pc;

    for (const track of streamRef.current.getTracks()) {
      pc.addTrack(track, streamRef.current);
    }
    const profile = BANDWIDTH_PROFILES[preset];
    await applySenderBitrateCap(pc, profile);

    pc.onconnectionstatechange = () => {
      setOfflineStatus(`Local link: ${pc.connectionState}`);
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
      setOfflineStatus('QR ready. Scan on Viewer phone over same Wi-Fi / Hotspot.');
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
      setOfflineStatus('Local Wi-Fi / Hotspot connected');
    } catch (err) {
      setOfflineStatus(err instanceof Error ? err.message : 'Failed to connect');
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

  const statusText =
    viewerCount > 0
      ? 'CONNECTED'
      : wsConnected
      ? 'WAITING FOR CONNECTION'
      : 'CONNECTING...';

  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      {/* Hidden video capture element when on minimal QR screen */}
      <video ref={videoRef} muted playsInline autoPlay className="hidden" />

      {/* Minimal Header */}
      <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <span className="text-sm font-bold tracking-widest">CAMERA</span>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 border border-neutral-700 px-3 py-1.5 text-xs hover:border-white min-h-[36px]"
        >
          <X className="h-4 w-4" />
          Stop Camera
        </button>
      </header>

      {/* AUTHORIZATION REQUEST PANEL */}
      {pendingViewers.length > 0 && (
        <div className="border-b-2 border-white bg-white px-4 py-4 text-black">
          <div className="mx-auto max-w-sm space-y-3 text-center">
            <div className="text-xs font-bold uppercase tracking-widest">CONNECTION REQUEST</div>
            <p className="text-sm font-medium">A Viewer wants to connect to your Camera.</p>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleAuthorizeDecision(pendingViewers[0].viewerId, true)}
                className="border-2 border-black bg-black py-3 text-xs font-bold uppercase text-white hover:bg-neutral-800 min-h-[46px]"
              >
                AUTHORIZE
              </button>
              <button
                type="button"
                onClick={() => handleAuthorizeDecision(pendingViewers[0].viewerId, false)}
                className="border-2 border-black bg-white py-3 text-xs font-bold uppercase text-black hover:bg-neutral-200 min-h-[46px]"
              >
                DENY
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONNECTED + COUNTDOWN 3, 2, 1 */}
      {authBannerState !== 'idle' && (
        <div className="border-b-2 border-white bg-white px-4 py-5 text-center text-black">
          <div className="mx-auto max-w-sm space-y-1">
            {authBannerState === 'connected' ? (
              <>
                <div className="flex items-center justify-center gap-2 text-lg font-bold tracking-widest">
                  <Check className="h-5 w-5" />
                  CONNECTED
                </div>
                <div className="text-xs">Connection established successfully.</div>
              </>
            ) : (
              <>
                <div className="text-xs font-bold uppercase tracking-widest">CONNECTED</div>
                <div className="font-mono text-6xl font-black tabular-nums">{countdownNum}</div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Simple Camera Opening Screen */}
      <main className="flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto flex max-w-sm flex-col items-center space-y-5 text-center">
          {/* Permission Notice only when needed */}
          {cameraPermDenied && (
            <div className="w-full border border-white bg-neutral-950 p-4 text-xs space-y-2">
              <div className="font-bold">Camera Permission Needed</div>
              <p className="text-neutral-300">
                Allow camera access so this phone can stream video to your authorized Viewer.
              </p>
              <button
                type="button"
                onClick={() => void startCameraStream(facingMode)}
                className="w-full border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[42px]"
              >
                Allow Camera
              </button>
            </div>
          )}

          {/* QR Code + Camera ID + Status */}
          <div className="w-full border border-white bg-black p-5 space-y-4">
            <div className="flex justify-center">
              <QrCodeBox value={qrPayloadUrl} size={184} />
            </div>

            <div className="space-y-1">
              <div className="text-xs uppercase tracking-widest text-neutral-400">CAMERA ID</div>
              <div className="font-mono text-3xl font-bold tracking-[0.25em] tabular-nums">
                {phoneId}
              </div>
            </div>

            <div className="border-t border-neutral-800 pt-3 text-xs font-mono tracking-wider">
              STATUS: <span className="font-bold text-white">{statusText}</span>
            </div>
          </div>

          {photoStatus && (
            <div className="w-full border border-white bg-neutral-950 px-3 py-2 text-xs">
              {photoStatus}
            </div>
          )}

          {errorMsg && !cameraPermDenied && (
            <div className="w-full border border-white bg-neutral-950 px-3 py-2 text-xs">
              {errorMsg}
            </div>
          )}

          {/* Minimal Photo Saving Option (Google Sign-in strictly hidden unless Google Drive is chosen) */}
          <div className="w-full border border-neutral-800 bg-neutral-950 p-3 text-left space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
              Captured Photo Storage
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSelectPhotoStorage('local')}
                className={`border py-2 text-xs font-semibold min-h-[40px] ${
                  photoStorage === 'local'
                    ? 'border-white bg-white text-black'
                    : 'border-neutral-700 text-white'
                }`}
              >
                LOCAL STORAGE
              </button>
              <button
                type="button"
                onClick={() => handleSelectPhotoStorage('cloud')}
                className={`border py-2 text-xs font-semibold min-h-[40px] ${
                  photoStorage === 'cloud'
                    ? 'border-white bg-white text-black'
                    : 'border-neutral-700 text-white'
                }`}
              >
                GOOGLE DRIVE
              </button>
            </div>

            {photoStorage === 'cloud' && (
              <div className="pt-1 space-y-2">
                {driveAuth.signedIn ? (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-neutral-300">
                      Signed in: {driveAuth.email || 'Google Drive'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void signOutGoogleDrive()}
                      className="shrink-0 border border-neutral-600 px-2.5 py-1 text-[11px] hover:border-white"
                    >
                      Disconnect
                    </button>
                  </div>
                ) : (
                  <GoogleDriveSignInButton
                    onClick={() => void handleGoogleDriveLogin()}
                    loading={driveLoggingIn}
                  />
                )}
                {driveError && <div className="text-[11px] text-white">{driveError}</div>}
              </div>
            )}
          </div>

          {/* Simple Controls for Owner Only: Local Wi-Fi QR, Optional Location Share, Disconnect / Screen Off */}
          <div className="w-full space-y-2">
            <button
              type="button"
              onClick={() => setShowOfflinePanel(true)}
              className="inline-flex w-full items-center justify-center gap-2 border border-neutral-700 py-2.5 text-xs hover:border-white min-h-[42px]"
            >
              <Bluetooth className="h-4 w-4" />
              Offline Wi-Fi / Hotspot QR
            </button>

            <button
              type="button"
              onClick={toggleLocationSharing}
              className={`inline-flex w-full items-center justify-center gap-2 border py-2.5 text-xs min-h-[42px] ${
                locationSharing ? 'border-white bg-white text-black font-semibold' : 'border-neutral-700 text-white hover:border-white'
              }`}
            >
              <MapPin className="h-4 w-4" />
              {locationSharing ? 'Sharing Location (Tap to Stop)' : 'Share Location (Optional)'}
            </button>
            {locationMsg && <div className="text-[11px] text-neutral-400">{locationMsg}</div>}

            {viewerCount > 0 && (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setScreensaver(true)}
                  className="inline-flex items-center justify-center gap-1.5 border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[44px]"
                >
                  <EyeOff className="h-4 w-4" />
                  Display Off
                </button>
                <button
                  type="button"
                  onClick={handleDisconnectViewers}
                  className="border border-neutral-600 py-2.5 text-xs font-semibold hover:border-white min-h-[44px]"
                >
                  Disconnect Viewer
                </button>
              </div>
            )}
          </div>

          {!isStreaming && !cameraPermDenied && (
            <div className="text-xs text-neutral-500">
              <Camera className="inline h-3.5 w-3.5 mr-1" />
              Initializing camera...
            </div>
          )}
        </div>
      </main>

      {/* Screen-Off Mode (keeps browser stream alive; true OS screen-off service requires native Android APK) */}
      {screensaver && (
        <div
          onClick={handleScreensaverTap}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black select-none p-6 text-center"
        >
          <p className="text-[11px] text-neutral-800">
            Display Off · Double-tap anywhere to wake or stop camera
          </p>
        </div>
      )}

      {/* Offline Wi-Fi / Hotspot QR Pairing Modal */}
      {showOfflinePanel && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/90 p-4 overflow-y-auto">
          <div className="w-full max-w-md border border-white bg-black p-5 text-white">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Offline Wi-Fi / Hotspot QR</h2>
              <button type="button" onClick={() => setShowOfflinePanel(false)} className="p-1">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-2 text-xs text-neutral-300">
              Connect both phones to the same Wi-Fi or Hotspot (no internet needed), then generate and scan the QR below.
            </p>
            <div className="mt-3 border border-neutral-800 bg-neutral-950 p-2 text-xs font-mono">
              {offlineStatus}
            </div>
            <button
              type="button"
              onClick={createOfflineWifiOffer}
              className="mt-3 w-full border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[44px]"
            >
              1. Generate Camera QR
            </button>

            {offlineOfferCode && (
              <div className="mt-3 flex flex-col items-center space-y-2 border border-neutral-800 p-3">
                <QrCodeBox value={offlineOfferCode} size={200} />
              </div>
            )}

            <div className="mt-4 space-y-2">
              <button
                type="button"
                onClick={() => setShowOfflineQrScanner(true)}
                className="inline-flex w-full items-center justify-center gap-2 border border-white bg-black py-2.5 text-xs font-semibold text-white min-h-[44px]"
              >
                <QrCode className="h-4 w-4" />
                2. Scan Viewer Answer QR
              </button>
              <textarea
                value={offlineAnswerInput}
                onChange={(e) => setOfflineAnswerInput(e.target.value)}
                rows={2}
                placeholder="Or paste Answer code..."
                className="w-full border border-neutral-700 bg-black p-2 font-mono text-[11px] text-white"
              />
              {offlineAnswerInput && (
                <button
                  type="button"
                  onClick={() => void acceptOfflineAnswer()}
                  className="w-full border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[44px]"
                >
                  Connect
                </button>
              )}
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
