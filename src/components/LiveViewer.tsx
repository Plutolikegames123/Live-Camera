import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  Camera,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  PhoneOff,
  RefreshCw,
  Save,
  ShieldX,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {capSdpBitrate, INTERNET_ICE_SERVERS} from '../lib/webrtc';
import {
  loadAutoSavePhotos,
  loadPhotoStorageChoice,
  saveCapturedPhoto,
} from '../lib/storageManager';
import {SignalingClient} from '../lib/wsClient';
import {BANDWIDTH_PROFILES, CameraTelemetry, RemoteCommand} from '../types/cctv';

interface LiveViewerProps {
  mode: 'internet' | 'bluetooth_pan' | 'bluetooth_ble';
  roomId: string;
  cameraName: string;
  initialAddress?: string | null;
  initialLat?: number | null;
  initialLng?: number | null;
  externalStream?: MediaStream | null;
  bleFrameUrl?: string | null;
  onSendBleCommand?: (cmd: string) => Promise<void>;
  onCameraMetadata?: (meta: {
    name?: string;
    address?: string | null;
    lat?: number | null;
    lng?: number | null;
  }) => void;
  onPhotoSaved: () => void;
  onClose: () => void;
}

export const LiveViewer: React.FC<LiveViewerProps> = ({
  mode,
  roomId,
  cameraName,
  initialAddress = null,
  initialLat = null,
  initialLng = null,
  externalStream = null,
  bleFrameUrl = null,
  onSendBleCommand,
  onCameraMetadata,
  onPhotoSaved,
  onClose,
}) => {
  const [displayName, setDisplayName] = useState(cameraName);
  const [camAddress, setCamAddress] = useState<string | null>(initialAddress);
  const [camLat, setCamLat] = useState<number | null>(initialLat);
  const [camLng, setCamLng] = useState<number | null>(initialLng);

  const [connStatus, setConnStatus] = useState<
    'waiting' | 'connected' | 'rejected' | 'offline'
  >(mode === 'internet' ? 'waiting' : 'connected');
  const [retryTick, setRetryTick] = useState(0);

  const [telemetry, setTelemetry] = useState<CameraTelemetry | null>(null);
  const [activeFeed, setActiveFeed] = useState<'relay' | 'webrtc' | 'ble'>(
    mode === 'bluetooth_ble' ? 'ble' : mode === 'bluetooth_pan' ? 'webrtc' : 'relay'
  );
  const [relayFrame, setRelayFrame] = useState<string | null>(null);
  const [kbps, setKbps] = useState(0);

  // Working Viewer controls
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [lastCapturedBlob, setLastCapturedBlob] = useState<Blob | null>(null);
  const [lastCapturedPreview, setLastCapturedPreview] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const wsRef = useRef<SignalingClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const webrtcHasVideoRef = useRef(false);

  const bytesWindowRef = useRef(0);
  const prevRtcBytesRef = useRef(0);
  const livePrefsRef = useRef({onCameraMetadata});
  livePrefsRef.current = {onCameraMetadata};

  useEffect(() => {
    if (mode === 'bluetooth_pan' && externalStream && videoRef.current) {
      videoRef.current.srcObject = externalStream;
      videoRef.current.play().catch(() => {});
      setActiveFeed('webrtc');
      setConnStatus('connected');
    }
  }, [mode, externalStream]);

  useEffect(() => {
    if (mode === 'bluetooth_ble' && bleFrameUrl) {
      setActiveFeed('ble');
      setConnStatus('connected');
    }
  }, [mode, bleFrameUrl]);

  useEffect(() => {
    const id = window.setInterval(async () => {
      if (activeFeed === 'webrtc' && pcRef.current) {
        try {
          const stats = await pcRef.current.getStats();
          let bytesNow = 0;
          stats.forEach((report) => {
            if (report.type === 'inbound-rtp' && report.kind === 'video') {
              bytesNow += Number(report.bytesReceived || 0);
            }
          });
          const delta = Math.max(0, bytesNow - prevRtcBytesRef.current);
          prevRtcBytesRef.current = bytesNow;
          if (delta > 0) {
            setKbps(Math.round((delta * 8) / 1000 / 1.5));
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

    setConnStatus('waiting');
    let offlineTimer: number | null = null;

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
        if (ev.track.kind === 'video') {
          webrtcHasVideoRef.current = true;
          setActiveFeed('webrtc');
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          webrtcHasVideoRef.current = false;
          setActiveFeed('relay');
        }
      };

      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await pc.createAnswer();
      if (answer.sdp) {
        answer.sdp = capSdpBitrate(answer.sdp, BANDWIDTH_PROFILES.low.maxKbps);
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
      const nextAddr = typeof msg.address === 'string' ? msg.address : null;
      const nextLat = typeof msg.lat === 'number' ? msg.lat : null;
      const nextLng = typeof msg.lng === 'number' ? msg.lng : null;

      if (nextName) setDisplayName(nextName);
      setCamAddress(nextAddr);
      setCamLat(nextLat);
      setCamLng(nextLng);

      livePrefsRef.current.onCameraMetadata?.({
        name: nextName,
        address: nextAddr,
        lat: nextLat,
        lng: nextLng,
      });
    };

    const unsub = client.subscribe(async (msg) => {
      const type = msg.type as string;
      if (type === 'viewer:pending') {
        const online = Boolean(msg.cameraOnline);
        if (typeof msg.cameraName === 'string') setDisplayName(msg.cameraName);
        if (!online) {
          if (offlineTimer) window.clearTimeout(offlineTimer);
          offlineTimer = window.setTimeout(() => {
            setConnStatus((prev) => (prev === 'waiting' ? 'offline' : prev));
          }, 2500);
        } else {
          setConnStatus('waiting');
        }
      } else if (type === 'viewer:denied') {
        if (offlineTimer) window.clearTimeout(offlineTimer);
        setConnStatus('rejected');
      } else if (type === 'viewer:authorized' || type === 'viewer:joined') {
        if (offlineTimer) window.clearTimeout(offlineTimer);
        setConnStatus('connected');
        applyCameraMeta(msg);
        if (msg.telemetry) {
          setTelemetry(msg.telemetry as CameraTelemetry);
        }
        if (typeof msg.lastSnapshot === 'string') setRelayFrame(msg.lastSnapshot);
      } else if (type === 'camera:online') {
        if (offlineTimer) window.clearTimeout(offlineTimer);
        setConnStatus('connected');
        applyCameraMeta(msg);
        if (msg.telemetry) setTelemetry(msg.telemetry as CameraTelemetry);
      } else if (type === 'camera:offline') {
        setConnStatus('offline');
        setKbps(0);
      } else if (type === 'room:telemetry') {
        applyCameraMeta(msg);
        if (msg.telemetry) {
          setTelemetry(msg.telemetry as CameraTelemetry);
        }
      } else if (type === 'relay:frame' && typeof msg.frame === 'string') {
        setConnStatus('connected');
        if (webrtcHasVideoRef.current) return;
        setRelayFrame(msg.frame);
        const approxBytes = Math.round((msg.frame.length * 3) / 4);
        bytesWindowRef.current += approxBytes;
        setActiveFeed('relay');
      } else if (type === 'rtc:offer' && msg.payload) {
        setConnStatus('connected');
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
      if (offlineTimer) window.clearTimeout(offlineTimer);
      unsub();
      client.send({type: 'viewer:leave', roomId});
      pcRef.current?.close();
      client.disconnect();
    };
  }, [mode, roomId, retryTick]);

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

  const captureFrameBlob = (): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }

      if (activeFeed === 'webrtc' && videoRef.current && videoRef.current.readyState >= 2) {
        const vw = videoRef.current.videoWidth || 640;
        const vh = videoRef.current.videoHeight || 480;
        const sw = vw / zoom;
        const sh = vh / zoom;
        ctx.drawImage(videoRef.current, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, 640, 480);
      } else if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
        const iw = imgRef.current.naturalWidth;
        const ih = imgRef.current.naturalHeight;
        const sw = iw / zoom;
        const sh = ih / zoom;
        ctx.drawImage(imgRef.current, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, 640, 480);
      } else {
        resolve(null);
        return;
      }

      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9);
    });
  };

  const handleTakePhoto = async () => {
    const blob = await captureFrameBlob();
    if (!blob) {
      setActionMsg('Wait for live frame before capturing photo.');
      window.setTimeout(() => setActionMsg(null), 2000);
      return;
    }

    if (lastCapturedPreview) URL.revokeObjectURL(lastCapturedPreview);
    const previewUrl = URL.createObjectURL(blob);
    setLastCapturedBlob(blob);
    setLastCapturedPreview(previewUrl);

    if (loadAutoSavePhotos()) {
      const target = loadPhotoStorageChoice();
      const res = await saveCapturedPhoto({
        blob,
        cameraId: roomId,
        cameraName: displayName,
        target,
        triggerDownload: target === 'local',
      });
      onPhotoSaved();
      setActionMsg(`Photo captured & ${res.label}`);
    } else {
      setActionMsg('Photo captured — tap Save Photo to keep it.');
    }
    window.setTimeout(() => setActionMsg(null), 3000);
  };

  const handleSavePhoto = async () => {
    const blob = lastCapturedBlob || (await captureFrameBlob());
    if (!blob) {
      setActionMsg('No photo ready to save.');
      window.setTimeout(() => setActionMsg(null), 2000);
      return;
    }
    const target = loadPhotoStorageChoice();
    const res = await saveCapturedPhoto({
      blob,
      cameraId: roomId,
      cameraName: displayName,
      target,
      triggerDownload: true,
    });
    onPhotoSaved();
    setActionMsg(res.label);
    window.setTimeout(() => setActionMsg(null), 3000);
  };

  const handleZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.max(1, Math.min(3, Number((prev + delta).toFixed(2))));
      sendCommand('zoom', next);
      return next;
    });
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

  const handleDisconnect = () => {
    if (lastCapturedPreview) URL.revokeObjectURL(lastCapturedPreview);
    wsRef.current?.send({type: 'viewer:leave', roomId});
    pcRef.current?.close();
    wsRef.current?.disconnect();
    onClose();
  };

  const currentImageSrc = mode === 'bluetooth_ble' ? bleFrameUrl : relayFrame;
  const connTypeLabel =
    mode === 'bluetooth_ble'
      ? 'Bluetooth'
      : mode === 'bluetooth_pan'
      ? 'Local Wi-Fi / Hotspot'
      : activeFeed === 'webrtc'
      ? 'Online WebRTC'
      : 'Online Relay';

  const coordsText =
    camLat !== null && camLng !== null ? `${camLat.toFixed(5)}, ${camLng.toFixed(5)}` : null;

  return (
    <div ref={containerRef} className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      {/* Compact Device Info Header */}
      <header className="border-b border-neutral-800 px-3 py-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate font-bold">
              {displayName} <span className="font-mono text-neutral-400">· ID:{roomId}</span>
            </div>
            <div className="text-[11px] font-mono text-neutral-400">
              {connStatus.toUpperCase()} · {connTypeLabel} · {kbps > 0 ? `${kbps} kbps` : telemetry?.resolution || 'Auto'}
            </div>
          </div>
          <button
            type="button"
            onClick={handleDisconnect}
            className="inline-flex shrink-0 items-center gap-1 border border-white bg-black px-3 py-1.5 text-[11px] font-bold hover:bg-white hover:text-black min-h-[36px]"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            Disconnect
          </button>
        </div>

        {/* Location ONLY shown if Camera owner explicitly enabled & shared location */}
        {(camAddress || coordsText) && (
          <div className="mt-1 flex items-center gap-1 text-[11px] text-neutral-400">
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate">{camAddress || coordsText}</span>
          </div>
        )}
      </header>

      {/* Live Video Area (Occupies most of screen) */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        {connStatus === 'waiting' && (
          <div className="flex flex-col items-center justify-center gap-3 p-6 text-center max-w-xs">
            <Loader2 className="h-8 w-8 animate-spin text-white" />
            <div className="text-sm font-bold tracking-wider">WAITING FOR CAMERA AUTHORIZATION</div>
            <div className="font-mono text-xs text-neutral-400">CAMERA ID: {roomId}</div>
          </div>
        )}

        {connStatus === 'rejected' && (
          <div className="flex flex-col items-center justify-center gap-3 border border-white bg-neutral-950 p-6 text-center max-w-xs">
            <ShieldX className="h-8 w-8 text-white" />
            <div className="text-sm font-bold tracking-wider">CONNECTION REJECTED</div>
            <button
              type="button"
              onClick={() => setRetryTick((t) => t + 1)}
              className="w-full border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[42px]"
            >
              RETRY
            </button>
          </div>
        )}

        {connStatus === 'offline' && (
          <div className="flex flex-col items-center justify-center gap-3 border border-white bg-neutral-950 p-6 text-center max-w-xs">
            <WifiOff className="h-8 w-8 text-white" />
            <div className="text-sm font-bold tracking-wider">CAMERA OFFLINE</div>
            <div className="font-mono text-xs text-neutral-400">CAMERA ID: {roomId}</div>
            <button
              type="button"
              onClick={() => setRetryTick((t) => t + 1)}
              className="w-full border border-white bg-white py-2.5 text-xs font-bold text-black min-h-[42px]"
            >
              RETRY
            </button>
          </div>
        )}

        {connStatus === 'connected' && (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              style={{transform: `scale(${zoom})`, transformOrigin: 'center center'}}
              className={`max-h-full max-w-full object-contain transition-transform ${
                activeFeed === 'webrtc' ? 'block' : 'hidden'
              }`}
            />

            {activeFeed !== 'webrtc' && currentImageSrc && (
              <img
                ref={imgRef}
                src={currentImageSrc}
                alt={`${displayName} live feed`}
                style={{transform: `scale(${zoom})`, transformOrigin: 'center center'}}
                className="max-h-full max-w-full object-contain transition-transform"
                referrerPolicy="no-referrer"
              />
            )}

            {!currentImageSrc && activeFeed !== 'webrtc' && (
              <div className="flex flex-col items-center justify-center gap-2 text-xs text-neutral-400">
                <Loader2 className="h-7 w-7 animate-spin text-white" />
                <span>CONNECTED · Loading live stream...</span>
              </div>
            )}

            {zoom > 1 && (
              <div className="absolute top-2 left-2 bg-black/80 px-2 py-0.5 font-mono text-[11px]">
                {zoom.toFixed(2)}x
              </div>
            )}

            {lastCapturedPreview && (
              <div className="absolute bottom-2 right-2 border border-white bg-black p-1">
                <img
                  src={lastCapturedPreview}
                  alt="Captured photo"
                  className="h-14 w-18 object-cover"
                />
              </div>
            )}

            {actionMsg && (
              <div className="absolute top-2 left-1/2 -translate-x-1/2 border border-white bg-black px-3 py-1.5 text-xs">
                {actionMsg}
              </div>
            )}
          </>
        )}
      </div>

      {/* Exact 7 Working Controls Bar */}
      <footer className="border-t border-neutral-800 bg-black px-2 py-2">
        <div className="grid grid-cols-7 gap-1">
          <button
            type="button"
            disabled={connStatus !== 'connected'}
            onClick={() => void handleTakePhoto()}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-1 text-[10px] hover:border-white disabled:opacity-40 min-h-[54px]"
          >
            <Camera className="h-4 w-4" />
            <span className="truncate">Photo</span>
          </button>

          <button
            type="button"
            disabled={connStatus !== 'connected'}
            onClick={() => sendCommand('flip')}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-1 text-[10px] hover:border-white disabled:opacity-40 min-h-[54px]"
          >
            <RefreshCw className="h-4 w-4" />
            <span className="truncate">Flip</span>
          </button>

          <button
            type="button"
            disabled={connStatus !== 'connected' || zoom >= 3}
            onClick={() => handleZoom(0.25)}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-1 text-[10px] hover:border-white disabled:opacity-40 min-h-[54px]"
          >
            <ZoomIn className="h-4 w-4" />
            <span className="truncate">Zoom +</span>
          </button>

          <button
            type="button"
            disabled={connStatus !== 'connected' || zoom <= 1}
            onClick={() => handleZoom(-0.25)}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-1 text-[10px] hover:border-white disabled:opacity-40 min-h-[54px]"
          >
            <ZoomOut className="h-4 w-4" />
            <span className="truncate">Zoom -</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleFullscreen()}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-1 text-[10px] hover:border-white min-h-[54px]"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            <span className="truncate">Full</span>
          </button>

          <button
            type="button"
            disabled={connStatus !== 'connected'}
            onClick={() => void handleSavePhoto()}
            className="flex flex-col items-center justify-center gap-1 border border-neutral-800 py-2 px-1 text-[10px] hover:border-white disabled:opacity-40 min-h-[54px]"
          >
            <Save className="h-4 w-4" />
            <span className="truncate">Save</span>
          </button>

          <button
            type="button"
            onClick={handleDisconnect}
            className="flex flex-col items-center justify-center gap-1 border border-white bg-white py-2 px-1 text-[10px] font-bold text-black hover:bg-neutral-200 min-h-[54px]"
          >
            <PhoneOff className="h-4 w-4" />
            <span className="truncate">End</span>
          </button>
        </div>
      </footer>
    </div>
  );
};
