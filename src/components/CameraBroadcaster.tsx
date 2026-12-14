import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Battery,
  Bluetooth,
  Camera,
  Copy,
  EyeOff,
  Flashlight,
  FolderOpen,
  HardDrive,
  Loader2,
  Mic,
  MicOff,
  Moon,
  RefreshCw,
  Save,
  Settings,
  Volume2,
  X,
} from 'lucide-react';
import {SignalingClient} from '../lib/wsClient';
import {
  applySenderBitrateCap,
  capSdpBitrate,
  decodeOfflineBundle,
  encodeOfflineBundle,
  INTERNET_ICE_SERVERS,
  waitForIceGathering,
} from '../lib/webrtc';
import {
  DirectoryHandleLike,
  getOrCreatePhone3DigitId,
  isDirectoryPickerSupported,
  loadSavedStorageTarget,
  pickSdCardDirectory,
  regeneratePhone3DigitId,
  saveHourlySegment,
  saveStorageTarget,
} from '../lib/storageManager';
import {BANDWIDTH_PROFILES, BandwidthPreset, CameraTelemetry, StorageTarget} from '../types/cctv';
import {QrCodeBox} from './QrCodeBox';

interface CameraBroadcasterProps {
  onClose: () => void;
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
    return localStorage.getItem(CAMERA_NAME_KEY) || `PHONE-${getOrCreatePhone3DigitId()}`;
  });
  const [storageTarget, setStorageTarget] = useState<StorageTarget>(() => loadSavedStorageTarget());
  const [sdDirName, setSdDirName] = useState<string | null>(null);
  const [autoRecSec, setAutoRecSec] = useState(0);
  const [autoRecStatus, setAutoRecStatus] = useState<string>('Auto-recording every 1 hour');

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [micEnabled, setMicEnabled] = useState(true);
  const [torchOn, setTorchOn] = useState(false);
  const [nightMode, setNightMode] = useState(false);
  const [motionDetect, setMotionDetect] = useState(true);
  const [motionTriggered, setMotionTriggered] = useState(false);
  const [preset, setPreset] = useState<BandwidthPreset>('low');
  const [screensaver, setScreensaver] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showOfflinePanel, setShowOfflinePanel] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [viewerCount, setViewerCount] = useState(0);
  const [batteryLevel, setBatteryLevel] = useState<number | null>(null);
  const [charging, setCharging] = useState(false);
  const [measuredKbps, setMeasuredKbps] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

  // Offline Bluetooth PAN P2P state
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

  // Hourly auto-recorder refs
  const hourlyRecorderRef = useRef<MediaRecorder | null>(null);
  const hourlyChunksRef = useRef<Blob[]>([]);
  const hourlyStartAtRef = useRef<number>(Date.now());
  const restartSegmentRef = useRef<boolean>(true);

  const stateRef = useRef({
    phoneId,
    cameraName,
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
      // Audio playback blocked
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
      setErrorMsg('Torch/Flashlight is not supported on this browser or lens.');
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
    async (targetFacing: 'environment' | 'user', enableMic: boolean) => {
      try {
        setErrorMsg(null);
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
          audio: enableMic
            ? {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              }
            : false,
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
        const msg = err instanceof Error ? err.message : 'Unable to access camera';
        setErrorMsg(`Camera error: ${msg}`);
        setIsStreaming(false);
      }
    },
    [startHourlyRecorderSegment]
  );

  // Hourly timer tick (automatically saves every 1 hour = 3600 seconds)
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

  // Wake Lock + Battery monitor
  useEffect(() => {
    let active = true;
    const acquireWakeLock = async () => {
      try {
        const nav = navigator as unknown as {
          wakeLock?: {request: (type: 'screen') => Promise<{release: () => Promise<void>}>};
        };
        if (nav.wakeLock) {
          wakeLockRef.current = await nav.wakeLock.request('screen');
        }
      } catch {
        // Wake lock optional
      }
    };
    void acquireWakeLock();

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
      wakeLockRef.current?.release().catch(() => {});
      if (batObj) {
        batObj.removeEventListener('levelchange', updateBat);
        batObj.removeEventListener('chargingchange', updateBat);
      }
    };
  }, []);

  // Start camera on mount or lens/mic change
  useEffect(() => {
    void startCameraStream(facingMode, micEnabled);
    return () => {
      restartSegmentRef.current = false;
      if (hourlyRecorderRef.current && hourlyRecorderRef.current.state === 'recording') {
        hourlyRecorderRef.current.stop();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, [facingMode, micEnabled, startCameraStream]);

  // Helper: capture & send one immediate relay frame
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

  // Create WebRTC PeerConnection for a viewer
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

  // Signaling WebSocket lifecycle (stable—never restarts mid-stream)
  useEffect(() => {
    const client = new SignalingClient((connected) => {
      setWsConnected(connected);
      if (connected) {
        client.send({
          type: 'camera:register',
          roomId: stateRef.current.phoneId,
          name: stateRef.current.cameraName,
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
        sendImmediateRelayFrame();
        const viewers = Array.isArray(msg.viewers) ? (msg.viewers as string[]) : [];
        for (const vid of viewers) {
          void createPeerForViewer(vid);
        }
      } else if (type === 'viewer:joined') {
        setViewerCount(Number(msg.viewerCount || 0));
        sendImmediateRelayFrame();
        if (typeof msg.viewerId === 'string') {
          void createPeerForViewer(msg.viewerId);
        }
      } else if (type === 'viewer:left') {
        setViewerCount(Number(msg.viewerCount || 0));
        if (typeof msg.viewerId === 'string') {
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
      for (const pc of peerConnsRef.current.values()) pc.close();
      peerConnsRef.current.clear();
      offlinePcRef.current?.close();
      client.disconnect();
    };
  }, [applyTorch, createPeerForViewer, playSiren, sendImmediateRelayFrame, speakTts]);

  // Continuous Adaptive Sub-100kbps Relay Frame Loop (never restarts on kbps updates!)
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

  const handleSelectStorageTarget = async (target: StorageTarget) => {
    setStorageTarget(target);
    saveStorageTarget(target);

    if (target === 'sdcard') {
      if (isDirectoryPickerSupported()) {
        try {
          const handle = await pickSdCardDirectory();
          sdDirHandleRef.current = handle;
          setSdDirName(handle.name);
          setAutoRecStatus(`SD Card folder selected: ${handle.name}`);
        } catch {
          setAutoRecStatus('SD Card fallback: saves to Downloads / device storage');
        }
      } else {
        setAutoRecStatus('SD Card mode: saves hourly clips to Downloads / device storage');
      }
    } else if (target === 'internal') {
      setAutoRecStatus('Internal Storage selected (auto-saves every 1 hour)');
    } else {
      setAutoRecStatus('Cloud Storage selected (auto-uploads every 1 hour)');
    }
  };

  const handleRegenerateId = () => {
    const nextId = regeneratePhone3DigitId();
    setPhoneId(nextId);
    const defaultName = `PHONE-${nextId}`;
    setCameraName(defaultName);
    localStorage.setItem(CAMERA_NAME_KEY, defaultName);
    wsRef.current?.send({
      type: 'camera:register',
      roomId: nextId,
      name: defaultName,
    });
  };

  const handleSaveSettings = () => {
    const cleanedName = cameraName.trim().slice(0, 40) || `PHONE-${phoneId}`;
    setCameraName(cleanedName);
    localStorage.setItem(CAMERA_NAME_KEY, cleanedName);
    wsRef.current?.send({
      type: 'camera:register',
      roomId: phoneId,
      name: cleanedName,
    });
    setShowSettings(false);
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
    setOfflineStatus('Generating offline offer...');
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
      setOfflineStatus('Offer ready. Share code with Viewer phone.');
    }
  };

  const acceptOfflineAnswer = async () => {
    const pc = offlinePcRef.current;
    if (!pc) return;
    const bundle = decodeOfflineBundle(offlineAnswerInput);
    if (!bundle || bundle.t !== 'answer') {
      setOfflineStatus('Invalid Answer code.');
      return;
    }
    try {
      await pc.setRemoteDescription({type: 'answer', sdp: bundle.sdp});
      setOfflineStatus('Offline Bluetooth/PAN stream connected');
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
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setFacingMode((p) => (p === 'environment' ? 'user' : 'environment'))}
            className="inline-flex items-center gap-1.5 border border-neutral-700 px-2.5 py-1.5 text-xs font-medium hover:border-white min-h-[40px]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {facingMode === 'environment' ? 'Back Camera' : 'Front Camera'}
          </button>
          <span className="inline-flex items-center gap-1.5 text-xs font-mono text-neutral-300 tabular-nums">
            {!wsConnected && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            ID:{phoneId} · {wsConnected ? 'ONLINE' : 'CONNECTING'}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Exit Camera Mode"
          className="flex h-10 w-10 items-center justify-center border border-neutral-700 hover:border-white"
        >
          <X className="h-5 w-5" />
        </button>
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-md flex-col items-center text-center">
          {/* 3-Digit ID + QR Code for Viewer to Scan */}
          <div className="w-full border border-white bg-black p-4">
            <div className="text-xs uppercase tracking-widest text-neutral-400">
              Scan with Viewer Phone
            </div>
            <div className="mt-1 font-mono text-4xl font-bold tracking-[0.25em] tabular-nums">
              {phoneId}
            </div>
            <div className="mt-3 flex justify-center">
              <QrCodeBox value={qrPayloadUrl} size={156} />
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
                New 3-Digit ID
              </button>
              <button
                type="button"
                onClick={() => setShowOfflinePanel(true)}
                className="inline-flex items-center gap-1.5 border border-neutral-600 px-3 py-2 text-xs hover:border-white min-h-[40px]"
              >
                <Bluetooth className="h-3.5 w-3.5" />
                Offline BT
              </button>
            </div>
          </div>

          {/* Storage Space Choice (SD CARD / INTERNAL / CLOUD STORAGE) + Hourly Auto-Record */}
          <div className="mt-3 w-full border border-neutral-700 bg-neutral-950 p-3 text-left">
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
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 border border-neutral-600 py-1.5 text-xs hover:border-white"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {sdDirName ? `SD Folder: ${sdDirName}` : 'Choose SD Card Folder'}
              </button>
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

          {/* Live Camera Preview */}
          <div className="relative mt-3 w-full overflow-hidden border border-neutral-700 bg-neutral-950 aspect-[4/3]">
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
            <div className="mt-3 w-full border border-white bg-neutral-950 px-3 py-2 text-xs text-white">
              {errorMsg}
            </div>
          )}

          {/* Status row */}
          <div className="mt-3 flex flex-wrap items-center justify-center gap-4 text-xs text-neutral-300 tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Battery className="h-3.5 w-3.5" />
              {batteryLevel !== null ? `${batteryLevel}%${charging ? ' (Charging)' : ''}` : 'Battery N/A'}
            </span>
            <span>Viewers: {viewerCount}</span>
            <span>Cap: {BANDWIDTH_PROFILES[preset].maxKbps} kbps</span>
          </div>

          <p className="mt-2 max-w-xs text-[11px] leading-relaxed text-neutral-500">
            Keep charger connected and use Screensaver instead of the power button so recording and live stream never stop.
          </p>
        </div>
      </div>

      {/* Bottom Camera Controls */}
      <footer className="border-t border-neutral-800 bg-black px-4 py-3">
        <div className="mx-auto grid max-w-md grid-cols-5 gap-2">
          <button
            type="button"
            onClick={() => setScreensaver(true)}
            className="flex flex-col items-center justify-center gap-1 border border-white bg-white py-2 text-[11px] font-semibold text-black hover:bg-neutral-200 min-h-[52px]"
          >
            <EyeOff className="h-4 w-4" />
            <span>Screensaver</span>
          </button>

          <button
            type="button"
            onClick={() => void applyTorch(!torchOn)}
            className={`flex flex-col items-center justify-center gap-1 border py-2 text-[11px] min-h-[52px] ${
              torchOn ? 'border-white bg-white text-black font-semibold' : 'border-neutral-700 text-white'
            }`}
          >
            <Flashlight className="h-4 w-4" />
            <span>Torch</span>
          </button>

          <button
            type="button"
            onClick={() => setNightMode((p) => !p)}
            className={`flex flex-col items-center justify-center gap-1 border py-2 text-[11px] min-h-[52px] ${
              nightMode ? 'border-white bg-white text-black font-semibold' : 'border-neutral-700 text-white'
            }`}
          >
            <Moon className="h-4 w-4" />
            <span>Night</span>
          </button>

          <button
            type="button"
            onClick={() => setMicEnabled((p) => !p)}
            className={`flex flex-col items-center justify-center gap-1 border py-2 text-[11px] min-h-[52px] ${
              micEnabled ? 'border-neutral-700 text-white' : 'border-white bg-white text-black font-semibold'
            }`}
          >
            {micEnabled ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            <span>{micEnabled ? 'Mic On' : 'Muted'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings(true)}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-700 py-2 text-[11px] text-white hover:border-white min-h-[52px]"
          >
            <Settings className="h-4 w-4" />
            <span>Setup</span>
          </button>
        </div>
      </footer>

      {/* OLED Black Screensaver Overlay */}
      {screensaver && (
        <div
          onClick={handleScreensaverTap}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black select-none"
        >
          <p className="text-[11px] text-neutral-800">Double-tap anywhere to wake screen</p>
        </div>
      )}

      {/* Camera Setup Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/90 p-4">
          <div className="w-full max-w-sm border border-white bg-black p-5 text-white">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Camera Settings</h2>
              <button type="button" onClick={() => setShowSettings(false)} className="p-1">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-left text-xs">
              <div>
                <label className="block text-neutral-400">Camera Label</label>
                <input
                  type="text"
                  value={cameraName}
                  onChange={(e) => setCameraName(e.target.value)}
                  className="mt-1 w-full border border-neutral-600 bg-black px-3 py-2 text-sm text-white focus:border-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-neutral-400">Bandwidth Preset</label>
                <select
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as BandwidthPreset)}
                  className="mt-1 w-full border border-neutral-600 bg-black px-3 py-2 text-sm text-white focus:border-white focus:outline-none"
                >
                  {Object.values(BANDWIDTH_PROFILES).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span>Motion Detection</span>
                <button
                  type="button"
                  onClick={() => setMotionDetect((p) => !p)}
                  className={`border px-3 py-1.5 text-xs font-semibold ${
                    motionDetect ? 'border-white bg-white text-black' : 'border-neutral-600 text-white'
                  }`}
                >
                  {motionDetect ? 'Enabled' : 'Disabled'}
                </button>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span>Test Siren Speaker</span>
                <button
                  type="button"
                  onClick={playSiren}
                  className="inline-flex items-center gap-1 border border-neutral-600 px-3 py-1.5 text-xs hover:border-white"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  Beep
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSaveSettings}
              className="mt-5 w-full border border-white bg-white py-2.5 text-sm font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              Save &amp; Apply
            </button>
          </div>
        </div>
      )}

      {/* Offline Bluetooth Tethering / PAN Direct Peer Modal */}
      {showOfflinePanel && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/90 p-4 overflow-y-auto">
          <div className="w-full max-w-md border border-white bg-black p-5 text-white">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Offline Bluetooth PAN Camera Link</h2>
              <button type="button" onClick={() => setShowOfflinePanel(false)} className="p-1">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="mt-2 text-xs text-neutral-300 leading-relaxed">
              Turn on Bluetooth Tethering between the two phones (no internet needed), then exchange the codes below.
            </p>

            <div className="mt-3 border border-neutral-800 bg-neutral-950 p-2 text-xs font-mono">
              Status: {offlineStatus}
            </div>

            <button
              type="button"
              onClick={createOfflineBluetoothOffer}
              className="mt-3 w-full border border-white bg-white py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              1. Generate Camera Offer Code
            </button>

            {offlineOfferCode && (
              <div className="mt-3 space-y-2">
                <textarea
                  readOnly
                  value={offlineOfferCode}
                  rows={3}
                  className="w-full border border-neutral-700 bg-neutral-950 p-2 font-mono text-[11px] text-white"
                />
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(offlineOfferCode)}
                  className="w-full border border-neutral-600 py-2 text-xs hover:border-white"
                >
                  Copy Camera Offer Code
                </button>
              </div>
            )}

            <div className="mt-4">
              <label className="block text-xs text-neutral-400">2. Paste Viewer Answer Code</label>
              <textarea
                value={offlineAnswerInput}
                onChange={(e) => setOfflineAnswerInput(e.target.value)}
                rows={3}
                placeholder="Paste MC1:... answer from Viewer phone"
                className="mt-1 w-full border border-neutral-700 bg-black p-2 font-mono text-[11px] text-white"
              />
              <button
                type="button"
                onClick={acceptOfflineAnswer}
                className="mt-2 w-full border border-white bg-white py-2.5 text-xs font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
              >
                Connect Offline Stream
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
