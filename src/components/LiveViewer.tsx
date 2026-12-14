import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Battery,
  Camera,
  Disc,
  Ear,
  Flashlight,
  Loader2,
  MapPin,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Moon,
  RefreshCw,
  ShieldX,
  SlidersHorizontal,
  Smartphone,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {capSdpBitrate, INTERNET_ICE_SERVERS} from '../lib/webrtc';
import {loadSavedStorageTarget, saveHourlySegment} from '../lib/storageManager';
import {SignalingClient} from '../lib/wsClient';
import {
  BANDWIDTH_PROFILES,
  BandwidthPreset,
  CameraTelemetry,
  RemoteCommand,
  StorageTarget,
} from '../types/cctv';

interface LiveViewerProps {
  mode: 'internet' | 'bluetooth_pan' | 'bluetooth_ble';
  roomId: string;
  cameraName: string;
  initialAddress?: string | null;
  initialLat?: number | null;
  initialLng?: number | null;
  storageTarget?: StorageTarget;
  externalStream?: MediaStream | null;
  bleFrameUrl?: string | null;
  bleBattery?: number | null;
  onSendBleCommand?: (cmd: string) => Promise<void>;
  onCameraMetadata?: (meta: {
    name?: string;
    address?: string | null;
    lat?: number | null;
    lng?: number | null;
  }) => void;
  onRecordingSaved: () => void;
  onClose: () => void;
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export const LiveViewer: React.FC<LiveViewerProps> = ({
  mode,
  roomId,
  cameraName,
  initialAddress = null,
  initialLat = null,
  initialLng = null,
  storageTarget,
  externalStream = null,
  bleFrameUrl = null,
  bleBattery = null,
  onSendBleCommand,
  onCameraMetadata,
  onRecordingSaved,
  onClose,
}) => {
  const effectiveStorage = storageTarget ?? loadSavedStorageTarget();

  const [displayName, setDisplayName] = useState(cameraName);
  const [camAddress, setCamAddress] = useState<string | null>(initialAddress);
  const [camLat, setCamLat] = useState<number | null>(initialLat);
  const [camLng, setCamLng] = useState<number | null>(initialLng);

  const [authStatus, setAuthStatus] = useState<'pending' | 'authorized' | 'denied'>(
    mode === 'internet' ? 'pending' : 'authorized'
  );
  const [denyReason, setDenyReason] = useState<string | null>(null);
  const [cameraOnline, setCameraOnline] = useState(mode !== 'internet');
  const [telemetry, setTelemetry] = useState<CameraTelemetry | null>(null);
  const [transport, setTransport] = useState<'auto' | 'relay' | 'webrtc'>('auto');
  const [activeFeed, setActiveFeed] = useState<'relay' | 'webrtc' | 'ble'>(
    mode === 'bluetooth_ble' ? 'ble' : mode === 'bluetooth_pan' ? 'webrtc' : 'relay'
  );
  const [relayFrame, setRelayFrame] = useState<string | null>(null);
  const [resolution, setResolution] = useState('426x320');
  const [kbps, setKbps] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);

  // Viewer Controls state (all 11 tools live exclusively on Viewer)
  const [listenAudio, setListenAudio] = useState(true);
  const [talkActive, setTalkActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [recStatus, setRecStatus] = useState<string | null>(null);
  const [nightLocal, setNightLocal] = useState(false);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [preset, setPreset] = useState<BandwidthPreset>('low');
  const [showDisplayPanel, setShowDisplayPanel] = useState(false);
  const [showTtsModal, setShowTtsModal] = useState(false);
  const [ttsText, setTtsText] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [motionAlert, setMotionAlert] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const wsRef = useRef<SignalingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const talkStreamRef = useRef<MediaStream | null>(null);
  const talkRecorderRef = useRef<MediaRecorder | null>(null);
  const webrtcHasVideoRef = useRef(false);

  const recCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const recTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recStartAtRef = useRef<number>(0);

  const bytesWindowRef = useRef(0);
  const prevRtcBytesRef = useRef(0);

  const livePrefsRef = useRef({
    transport,
    preset,
    listenAudio,
    effectiveStorage,
    onCameraMetadata,
  });
  livePrefsRef.current = {
    transport,
    preset,
    listenAudio,
    effectiveStorage,
    onCameraMetadata,
  };

  useEffect(() => {
    if (authStatus !== 'authorized') return;
    const t = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [authStatus]);

  useEffect(() => {
    if (!isRecording) {
      setRecSec(0);
      return;
    }
    const t = window.setInterval(() => setRecSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [isRecording]);

  useEffect(() => {
    if (mode === 'bluetooth_pan' && externalStream && videoRef.current) {
      remoteStreamRef.current = externalStream;
      videoRef.current.srcObject = externalStream;
      videoRef.current.muted = !listenAudio;
      videoRef.current.play().catch(() => {});
      setActiveFeed('webrtc');
      setCameraOnline(true);
      setAuthStatus('authorized');
    }
  }, [mode, externalStream, listenAudio]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = !listenAudio;
    }
  }, [listenAudio]);

  useEffect(() => {
    const id = window.setInterval(async () => {
      if (activeFeed === 'webrtc' && pcRef.current) {
        try {
          const stats = await pcRef.current.getStats();
          let bytesNow = 0;
          stats.forEach((report) => {
            if (report.type === 'inbound-rtp' && report.kind === 'video') {
              bytesNow += Number(report.bytesReceived || 0);
              if (report.frameWidth && report.frameHeight) {
                setResolution(`${report.frameWidth}x${report.frameHeight}`);
              }
            }
          });
          const delta = Math.max(0, bytesNow - prevRtcBytesRef.current);
          prevRtcBytesRef.current = bytesNow;
          if (delta > 0) {
            setKbps(Math.round((delta * 8) / 1000 / 1.5));
            setTotalBytes((b) => b + delta);
          }
          return;
        } catch {
          // fallback
        }
      }
      const delta = bytesWindowRef.current;
      bytesWindowRef.current = 0;
      setKbps(Math.round((delta * 8) / 1000 / 1.5));
    }, 1500);
    return () => window.clearInterval(id);
  }, [activeFeed]);

  // Internet Signaling + Authorization + WebRTC + Low-BW Relay
  useEffect(() => {
    if (mode !== 'internet') return;

    const viewerPlatform = /iPhone|iPad/i.test(navigator.userAgent)
      ? 'Viewer iOS'
      : /Android/i.test(navigator.userAgent)
      ? 'Viewer Android'
      : 'Viewer Device';

    const client = new SignalingClient((connected) => {
      if (connected) {
        client.send({
          type: 'viewer:join',
          roomId,
          viewerLabel: viewerPlatform,
        });
      }
    });
    wsRef.current = client;
    client.connect();

    const setupWebRtcOffer = async (offer: RTCSessionDescriptionInit) => {
      if (livePrefsRef.current.transport === 'relay') return;
      pcRef.current?.close();
      const pc = new RTCPeerConnection({iceServers: INTERNET_ICE_SERVERS});
      pcRef.current = pc;
      webrtcHasVideoRef.current = false;

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          client.send({
            type: 'rtc:ice',
            roomId,
            payload: ev.candidate,
          });
        }
      };

      pc.ontrack = (ev) => {
        const stream = ev.streams[0] || new MediaStream([ev.track]);
        remoteStreamRef.current = stream;
        if (ev.track.kind === 'video') {
          webrtcHasVideoRef.current = true;
          if (livePrefsRef.current.transport === 'webrtc' || livePrefsRef.current.transport === 'auto') {
            setActiveFeed('webrtc');
          }
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.muted = !livePrefsRef.current.listenAudio;
          videoRef.current.play().catch(() => {});
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          webrtcHasVideoRef.current = false;
          if (livePrefsRef.current.transport === 'auto') {
            setActiveFeed('relay');
          }
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      if (answer.sdp) {
        answer.sdp = capSdpBitrate(answer.sdp, BANDWIDTH_PROFILES[livePrefsRef.current.preset].maxKbps);
      }
      await pc.setLocalDescription(answer);

      client.send({
        type: 'rtc:answer',
        roomId,
        payload: pc.localDescription,
      });
    };

    const applyCameraMeta = (msg: Record<string, unknown>) => {
      const nextName = typeof msg.cameraName === 'string' ? msg.cameraName : undefined;
      const nextAddr = typeof msg.address === 'string' ? msg.address : undefined;
      const nextLat = typeof msg.lat === 'number' ? msg.lat : undefined;
      const nextLng = typeof msg.lng === 'number' ? msg.lng : undefined;

      if (nextName) setDisplayName(nextName);
      if (nextAddr !== undefined) setCamAddress(nextAddr);
      if (nextLat !== undefined) setCamLat(nextLat);
      if (nextLng !== undefined) setCamLng(nextLng);

      if (nextName || nextAddr !== undefined || nextLat !== undefined) {
        livePrefsRef.current.onCameraMetadata?.({
          name: nextName,
          address: nextAddr,
          lat: nextLat,
          lng: nextLng,
        });
      }
    };

    const unsub = client.subscribe(async (msg) => {
      const type = msg.type as string;
      if (type === 'viewer:pending') {
        setAuthStatus('pending');
        setCameraOnline(Boolean(msg.cameraOnline));
        if (typeof msg.cameraName === 'string') setDisplayName(msg.cameraName);
      } else if (type === 'viewer:denied') {
        setAuthStatus('denied');
        setDenyReason(typeof msg.reason === 'string' ? msg.reason : 'Access denied by camera phone.');
      } else if (type === 'viewer:authorized' || type === 'viewer:joined') {
        setAuthStatus('authorized');
        setCameraOnline(Boolean(msg.cameraOnline));
        applyCameraMeta(msg);
        if (msg.telemetry) {
          const t = msg.telemetry as CameraTelemetry;
          setTelemetry(t);
          if (t.address) setCamAddress(t.address);
          if (typeof t.lat === 'number') setCamLat(t.lat);
          if (typeof t.lng === 'number') setCamLng(t.lng);
        }
        if (typeof msg.lastSnapshot === 'string') setRelayFrame(msg.lastSnapshot);
      } else if (type === 'camera:online') {
        setCameraOnline(true);
        applyCameraMeta(msg);
        if (msg.telemetry) setTelemetry(msg.telemetry as CameraTelemetry);
      } else if (type === 'camera:offline') {
        setCameraOnline(false);
        setKbps(0);
      } else if (type === 'room:telemetry') {
        applyCameraMeta(msg);
        if (msg.telemetry) {
          const t = msg.telemetry as CameraTelemetry;
          setTelemetry(t);
          if (t.address) setCamAddress(t.address);
          if (typeof t.lat === 'number') setCamLat(t.lat);
          if (typeof t.lng === 'number') setCamLng(t.lng);
          if (t.motion) setMotionAlert(true);
        }
      } else if (type === 'relay:frame' && typeof msg.frame === 'string') {
        setAuthStatus('authorized');
        if (livePrefsRef.current.transport === 'webrtc' && webrtcHasVideoRef.current) return;
        setCameraOnline(true);
        setRelayFrame(msg.frame);
        if (msg.width && msg.height) {
          setResolution(`${msg.width}x${msg.height}`);
        }
        const approxBytes = Math.round((msg.frame.length * 3) / 4);
        bytesWindowRef.current += approxBytes;
        setTotalBytes((b) => b + approxBytes);
        if (msg.motion) {
          setMotionAlert(true);
          window.setTimeout(() => setMotionAlert(false), 1800);
        }
        if (livePrefsRef.current.transport === 'relay' || !webrtcHasVideoRef.current) {
          setActiveFeed('relay');
        }
      } else if (type === 'relay:audio' && msg.from === 'camera' && typeof msg.chunk === 'string') {
        if (livePrefsRef.current.listenAudio && !(webrtcHasVideoRef.current && activeFeed === 'webrtc')) {
          const audio = new Audio(msg.chunk);
          audio.play().catch(() => {});
        }
      } else if (type === 'rtc:offer' && msg.payload) {
        setAuthStatus('authorized');
        await setupWebRtcOffer(msg.payload as RTCSessionDescriptionInit);
      } else if (type === 'rtc:ice' && msg.payload && pcRef.current) {
        try {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
        } catch {
          // ignore
        }
      }
    });

    return () => {
      unsub();
      client.send({type: 'viewer:leave', roomId});
      pcRef.current?.close();
      client.disconnect();
    };
  }, [mode, roomId, activeFeed]);

  useEffect(() => {
    if (mode === 'bluetooth_ble' && bleFrameUrl) {
      setActiveFeed('ble');
      setCameraOnline(true);
      setAuthStatus('authorized');
    }
  }, [mode, bleFrameUrl]);

  const sendCommand = useCallback(
    (command: RemoteCommand, value?: unknown) => {
      if (mode === 'bluetooth_ble' && onSendBleCommand) {
        void onSendBleCommand(value ? `${command.toUpperCase()}:${String(value)}` : command.toUpperCase());
        return;
      }
      wsRef.current?.send({
        type: 'viewer:command',
        roomId,
        command,
        value,
      });
    },
    [mode, roomId, onSendBleCommand]
  );

  const stopTalk = useCallback(() => {
    if (talkRecorderRef.current && talkRecorderRef.current.state === 'recording') {
      talkRecorderRef.current.stop();
    }
    talkStreamRef.current?.getTracks().forEach((t) => t.stop());
    talkStreamRef.current = null;
    setTalkActive(false);
  }, []);

  const toggleTalk = async () => {
    if (talkActive) {
      stopTalk();
      return;
    }
    try {
      const mic = await navigator.mediaDevices.getUserMedia({audio: true});
      talkStreamRef.current = mic;
      setTalkActive(true);

      if (pcRef.current && pcRef.current.connectionState === 'connected') {
        const audioTrack = mic.getAudioTracks()[0];
        if (audioTrack) pcRef.current.addTrack(audioTrack, mic);
      }

      if (wsRef.current && typeof MediaRecorder !== 'undefined') {
        const mr = new MediaRecorder(mic);
        talkRecorderRef.current = mr;
        mr.ondataavailable = (ev) => {
          if (ev.data.size > 0 && wsRef.current?.isConnected()) {
            const reader = new FileReader();
            reader.onloadend = () => {
              if (typeof reader.result === 'string') {
                wsRef.current?.send({
                  type: 'relay:audio',
                  roomId,
                  chunk: reader.result,
                  mimeType: ev.data.type || 'audio/webm',
                });
              }
            };
            reader.readAsDataURL(ev.data);
          }
        };
        mr.start(1200);
      }
    } catch {
      setRecStatus('Microphone permission denied');
      window.setTimeout(() => setRecStatus(null), 2500);
    }
  };

  const handleMuteAll = () => {
    setListenAudio(false);
    stopTalk();
    setRecStatus('Audio muted');
    window.setTimeout(() => setRecStatus(null), 1500);
  };

  const toggleRecording = () => {
    if (isRecording) {
      if (recTimerRef.current) {
        window.clearInterval(recTimerRef.current);
        recTimerRef.current = null;
      }
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }

    const canvas = recCanvasRef.current || document.createElement('canvas');
    recCanvasRef.current = canvas;
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawLoop = () => {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.filter = `${nightLocal ? 'grayscale(1) ' : ''}brightness(${brightness}%) contrast(${contrast}%)`;

      if (activeFeed === 'webrtc' && videoRef.current && videoRef.current.readyState >= 2) {
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      } else if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
        ctx.drawImage(imgRef.current, 0, 0, canvas.width, canvas.height);
      }
      ctx.filter = 'none';

      ctx.fillStyle = 'rgba(0,0,0,0.75)';
      ctx.fillRect(8, canvas.height - 26, 250, 20);
      ctx.fillStyle = '#ffffff';
      ctx.font = '12px monospace';
      ctx.fillText(`ID:${roomId} ${new Date().toLocaleTimeString()}`, 12, canvas.height - 12);
    };

    drawLoop();
    recTimerRef.current = window.setInterval(drawLoop, 100);

    const stream = canvas.captureStream(10);
    if (remoteStreamRef.current) {
      const audioTrack = remoteStreamRef.current.getAudioTracks()[0];
      if (audioTrack) stream.addTrack(audioTrack);
    }

    const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
      ? 'video/webm;codecs=vp8'
      : 'video/webm';

    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 180_000,
    });
    recChunksRef.current = [];
    recStartAtRef.current = Date.now();

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) recChunksRef.current.push(ev.data);
    };

    recorder.onstop = async () => {
      const blob = new Blob(recChunksRef.current, {type: mimeType});
      const durationSec = Math.max(1, Math.round((Date.now() - recStartAtRef.current) / 1000));
      setRecStatus('Saving recording...');
      try {
        const res = await saveHourlySegment({
          target: livePrefsRef.current.effectiveStorage,
          blob,
          cameraId: roomId,
          cameraName: displayName,
          durationSec,
          mimeType,
          sdDirHandle: null,
        });
        setRecStatus(res.label);
      } catch {
        setRecStatus('Failed to save recording');
      }
      onRecordingSaved();
      window.setTimeout(() => setRecStatus(null), 4000);
    };

    mediaRecorderRef.current = recorder;
    recorder.start(500);
    setIsRecording(true);
  };

  const takeSnapshot = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (activeFeed === 'webrtc' && videoRef.current && videoRef.current.readyState >= 2) {
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    } else if (imgRef.current && imgRef.current.complete) {
      ctx.drawImage(imgRef.current, 0, 0, canvas.width, canvas.height);
    } else {
      return;
    }

    const url = canvas.toDataURL('image/jpeg', 0.88);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SNAP-${roomId}-${Date.now()}.jpg`;
    a.click();
    setRecStatus('Snapshot saved');
    window.setTimeout(() => setRecStatus(null), 2000);
  };

  const toggleFullscreen = async () => {
    if (!document.fullscreenElement && containerRef.current) {
      await containerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  const currentImageSrc = mode === 'bluetooth_ble' ? bleFrameUrl : relayFrame;
  const batteryPct = mode === 'bluetooth_ble' ? bleBattery : telemetry?.battery ?? null;
  const mbTransferred = (totalBytes / (1024 * 1024)).toFixed(2);
  const signalLabel =
    mode === 'bluetooth_ble'
      ? 'Bluetooth BLE'
      : mode === 'bluetooth_pan'
      ? 'Offline BT / Hotspot'
      : kbps === 0
      ? cameraOnline
        ? 'Connected'
        : 'Offline'
      : kbps <= 100
      ? `${kbps} kbps · Smooth <100k`
      : `${kbps} kbps`;

  const videoFilterStyle = {
    filter: `${nightLocal ? 'grayscale(1) ' : ''}brightness(${brightness}%) contrast(${contrast}%)`,
  };

  const coordsText =
    camLat !== null && camLng !== null ? `${camLat.toFixed(5)}, ${camLng.toFixed(5)}` : null;

  return (
    <div ref={containerRef} className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      {/* Top Header */}
      <header className="flex items-center justify-between border-b border-neutral-800 px-4 py-2.5">
        <div className="flex items-center gap-3 min-w-0">
          <span className="inline-flex items-center gap-1 text-xs font-mono tabular-nums text-neutral-300 shrink-0">
            <Battery className="h-4 w-4" />
            {batteryPct !== null ? `${batteryPct}%` : '--%'}
          </span>
          <span className="truncate text-xs font-semibold">
            ID:{roomId} · {displayName}
          </span>
          {isRecording && (
            <span className="shrink-0 border border-white bg-white px-1.5 py-0.5 text-[10px] font-bold text-black tabular-nums">
              REC {formatDuration(recSec)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label="Toggle Fullscreen"
            className="flex h-10 w-10 items-center justify-center border border-neutral-700 hover:border-white"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Viewer"
            className="flex h-10 w-10 items-center justify-center border border-neutral-700 hover:border-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Camera Identity, Phone Name, Address & Location Strip (visible once authorized) */}
      {authStatus === 'authorized' && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-neutral-900 bg-neutral-950 px-4 py-1.5 text-[11px] text-neutral-300">
          <div className="flex items-center gap-2 min-w-0">
            <Smartphone className="h-3.5 w-3.5 shrink-0 text-neutral-400" />
            <span className="font-mono font-bold text-white">ID:{roomId}</span>
            <span className="truncate">{displayName}</span>
          </div>
          <div className="flex items-center gap-1.5 min-w-0 text-neutral-400">
            <MapPin className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {camAddress || coordsText || 'Location unavailable'}
              {camAddress && coordsText ? ` (${coordsText})` : ''}
            </span>
          </div>
        </div>
      )}

      {/* Main Live Feed Viewport */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        {authStatus === 'pending' && (
          <div className="flex flex-col items-center justify-center gap-3 p-6 text-center max-w-xs">
            <Loader2 className="h-8 w-8 animate-spin text-white" />
            <div className="text-sm font-bold">Waiting for Camera Authorization</div>
            <p className="text-xs text-neutral-400">
              {cameraOnline
                ? `Tap "Authorize" on Camera phone (ID: ${roomId}) to start live viewing.`
                : `Waiting for Camera phone (ID: ${roomId}) to come online...`}
            </p>
          </div>
        )}

        {authStatus === 'denied' && (
          <div className="flex flex-col items-center justify-center gap-3 p-6 text-center max-w-xs border border-white bg-neutral-950">
            <ShieldX className="h-8 w-8 text-white" />
            <div className="text-sm font-bold">Connection Denied</div>
            <p className="text-xs text-neutral-400">
              {denyReason || 'The camera phone denied this connection request.'}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-1 border border-white bg-white px-5 py-2 text-xs font-bold text-black min-h-[40px]"
            >
              Back
            </button>
          </div>
        )}

        {authStatus === 'authorized' && (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted={!listenAudio}
              style={videoFilterStyle}
              className={`max-h-full max-w-full object-contain ${activeFeed === 'webrtc' ? 'block' : 'hidden'}`}
            />

            {activeFeed !== 'webrtc' && currentImageSrc && (
              <img
                ref={imgRef}
                src={currentImageSrc}
                alt={`${displayName} live feed`}
                style={videoFilterStyle}
                className="max-h-full max-w-full object-contain"
                referrerPolicy="no-referrer"
              />
            )}

            {!currentImageSrc && activeFeed !== 'webrtc' && (
              <div className="flex flex-col items-center justify-center gap-2 p-6 text-center text-xs text-neutral-400">
                <Loader2 className="h-8 w-8 animate-spin text-white" />
                <div className="font-semibold text-white">
                  {cameraOnline ? 'Receiving live stream...' : 'Waiting for camera connection...'}
                </div>
                <div className="font-mono">Camera ID: {roomId}</div>
              </div>
            )}

            {motionAlert && (
              <div className="pointer-events-none absolute inset-2 border-2 border-white">
                <span className="bg-white px-2 py-0.5 text-[10px] font-bold text-black">MOTION</span>
              </div>
            )}

            {recStatus && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 border border-white bg-black px-3 py-1.5 text-xs text-white">
                {recStatus}
              </div>
            )}
          </>
        )}
      </div>

      {/* Viewer Action Toolbar (All remote tools strictly on Viewer) */}
      <div className="border-t border-neutral-800 bg-black">
        <div className="flex items-center gap-1 overflow-x-auto px-2 py-2">
          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => setListenAudio((p) => !p)}
            className={`flex min-w-[68px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              listenAudio ? 'border-white bg-white text-black font-semibold' : 'border-neutral-800 text-neutral-300'
            }`}
          >
            <Ear className="h-4 w-4" />
            <span>EARPHONE</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={toggleTalk}
            className={`flex min-w-[68px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              talkActive ? 'border-white bg-white text-black font-semibold' : 'border-neutral-800 text-neutral-300'
            }`}
          >
            {talkActive ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            <span>{talkActive ? 'TALKING' : 'TALK'}</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={handleMuteAll}
            className={`flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              !listenAudio && !talkActive
                ? 'border-white bg-white text-black font-semibold'
                : 'border-neutral-800 text-neutral-300 hover:border-white'
            }`}
          >
            <VolumeX className="h-4 w-4" />
            <span>MUTE</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={toggleRecording}
            className={`flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              isRecording ? 'border-white bg-white text-black font-bold' : 'border-neutral-800 text-neutral-300'
            }`}
          >
            <Disc className="h-4 w-4" />
            <span>{isRecording ? 'STOP' : 'REC'}</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => sendCommand('flip')}
            className="flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-2 text-[10px] text-neutral-300 hover:border-white min-h-[54px] disabled:opacity-40"
          >
            <RefreshCw className="h-4 w-4" />
            <span>FLIP</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => setShowDisplayPanel((p) => !p)}
            className={`flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              showDisplayPanel ? 'border-white bg-white text-black font-semibold' : 'border-neutral-800 text-neutral-300'
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span>DISPLAY</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => sendCommand('torch')}
            className={`flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              telemetry?.torch ? 'border-white bg-white text-black font-semibold' : 'border-neutral-800 text-neutral-300'
            }`}
          >
            <Flashlight className="h-4 w-4" />
            <span>TORCH</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => {
              setNightLocal((p) => !p);
              sendCommand('night');
            }}
            className={`flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border py-2 px-2 text-[10px] min-h-[54px] disabled:opacity-40 ${
              nightLocal || telemetry?.night ? 'border-white bg-white text-black font-semibold' : 'border-neutral-800 text-neutral-300'
            }`}
          >
            <Moon className="h-4 w-4" />
            <span>NIGHT</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => setShowTtsModal(true)}
            className="flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-2 text-[10px] text-neutral-300 hover:border-white min-h-[54px] disabled:opacity-40"
          >
            <MessageSquare className="h-4 w-4" />
            <span>TTS</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={() => sendCommand('siren')}
            className="flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-2 text-[10px] text-neutral-300 hover:border-white min-h-[54px] disabled:opacity-40"
          >
            <Volume2 className="h-4 w-4" />
            <span>SIREN</span>
          </button>

          <button
            type="button"
            disabled={authStatus !== 'authorized'}
            onClick={takeSnapshot}
            className="flex min-w-[64px] shrink-0 flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-2 text-[10px] text-neutral-300 hover:border-white min-h-[54px] disabled:opacity-40"
          >
            <Camera className="h-4 w-4" />
            <span>SNAP</span>
          </button>
        </div>

        {/* Bottom Telemetry Status Strip */}
        <div className="flex items-center justify-between border-t border-neutral-900 px-3 py-2 text-[11px] font-mono tabular-nums text-neutral-400">
          <div className="truncate">
            <span className="font-semibold text-white">ID:{roomId}</span>
            <span className="ml-2">{activeFeed.toUpperCase()}</span>
          </div>
          <div className="text-center">
            <div className="text-white">{formatDuration(elapsedSec)}</div>
            <div className="text-[10px]">{resolution}</div>
          </div>
          <div className="text-right">
            <div className="text-white">{signalLabel}</div>
            <div className="text-[10px]">{mbTransferred} MB</div>
          </div>
        </div>
      </div>

      {/* Display & <100kbps Quality Drawer */}
      {showDisplayPanel && (
        <div className="fixed inset-x-0 bottom-28 z-40 mx-auto w-full max-w-md border border-white bg-black p-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold">Display &amp; Bandwidth (&lt;100 kbps)</span>
            <button type="button" onClick={() => setShowDisplayPanel(false)}>
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-3 space-y-3">
            <div>
              <div className="flex justify-between text-neutral-400">
                <span>Bandwidth Cap</span>
                <span className="text-white">{BANDWIDTH_PROFILES[preset].label}</span>
              </div>
              <div className="mt-1 grid grid-cols-4 gap-1">
                {(Object.keys(BANDWIDTH_PROFILES) as BandwidthPreset[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setPreset(key);
                      sendCommand('quality', key);
                    }}
                    className={`border py-1.5 text-[11px] ${
                      preset === key ? 'border-white bg-white text-black font-semibold' : 'border-neutral-700 text-white'
                    }`}
                  >
                    {BANDWIDTH_PROFILES[key].maxKbps}k
                  </button>
                ))}
              </div>
            </div>

            {mode === 'internet' && (
              <div>
                <div className="text-neutral-400">Transport Mode</div>
                <div className="mt-1 grid grid-cols-3 gap-1">
                  {(['auto', 'relay', 'webrtc'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setTransport(t);
                        if (t === 'relay') setActiveFeed('relay');
                      }}
                      className={`border py-1.5 text-[11px] uppercase ${
                        transport === t ? 'border-white bg-white text-black font-semibold' : 'border-neutral-700 text-white'
                      }`}
                    >
                      {t === 'relay' ? 'Low-BW Relay' : t}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="flex justify-between text-neutral-400">
                <span>Brightness</span>
                <span>{brightness}%</span>
              </div>
              <input
                type="range"
                min={60}
                max={200}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="w-full accent-white"
              />
            </div>

            <div>
              <div className="flex justify-between text-neutral-400">
                <span>Contrast</span>
                <span>{contrast}%</span>
              </div>
              <input
                type="range"
                min={70}
                max={200}
                value={contrast}
                onChange={(e) => setContrast(Number(e.target.value))}
                className="w-full accent-white"
              />
            </div>
          </div>
        </div>
      )}

      {/* TTS Modal */}
      {showTtsModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/90 p-4">
          <div className="w-full max-w-sm border border-white bg-black p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Speak via Camera Phone (TTS)</h3>
              <button type="button" onClick={() => setShowTtsModal(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              type="text"
              value={ttsText}
              onChange={(e) => setTtsText(e.target.value)}
              placeholder="Type message to speak aloud..."
              className="mt-3 w-full border border-neutral-600 bg-black px-3 py-2 text-sm text-white focus:border-white focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                if (ttsText.trim()) {
                  sendCommand('tts', ttsText.trim());
                  setTtsText('');
                  setShowTtsModal(false);
                }
              }}
              className="mt-3 w-full border border-white bg-white py-2.5 text-xs font-semibold text-black min-h-[44px]"
            >
              Send Voice Message
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
