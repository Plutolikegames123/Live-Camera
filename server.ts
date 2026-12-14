import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import {WebSocket, WebSocketServer} from 'ws';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const VIEWER_BACKPRESSURE_LIMIT = 96 * 1024; // Drop relay frames above 96KB queued to keep <100kbps lag-free

interface CameraTelemetry {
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

interface ViewerClient {
  id: string;
  label: string;
  ws: WebSocket;
  joinedAt: number;
  authorized: boolean;
}

interface CameraRoom {
  roomId: string;
  cameraName: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  pinHash: Buffer | null;
  cameraWs: WebSocket | null;
  viewers: Map<string, ViewerClient>;
  telemetry: CameraTelemetry;
  lastSnapshot: string | null;
  lastSnapshotAt: number;
  createdAt: number;
}

interface ClientMeta {
  clientId: string;
  role: 'camera' | 'viewer' | null;
  roomId: string | null;
  isAlive: boolean;
}

const rooms = new Map<string, CameraRoom>();
const clientMeta = new WeakMap<WebSocket, ClientMeta>();
const geocodeCache = new Map<string, {address: string; ts: number}>();

const ROOM_ID_RE = /^[A-Z0-9_-]{3,24}$/;

function normalizeRoomId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase();
  return ROOM_ID_RE.test(cleaned) ? cleaned : null;
}

function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().replace(/[\r\n\t]/g, ' ');
  return trimmed.length > 0 ? trimmed.slice(0, 40) : fallback;
}

function hashPin(pin: string): Buffer {
  return crypto.createHash('sha256').update(`monocam:${pin}`).digest();
}

function verifyPin(pinHash: Buffer | null, candidate: unknown): boolean {
  if (!pinHash) return true;
  if (typeof candidate !== 'string' || !candidate) return false;
  const candidateHash = hashPin(candidate.trim());
  if (candidateHash.length !== pinHash.length) return false;
  return crypto.timingSafeEqual(pinHash, candidateHash);
}

function safeSend(ws: WebSocket | null | undefined, data: unknown): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

function sanitizeAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/[\r\n\t]/g, ' ');
  return trimmed.length > 0 ? trimmed.slice(0, 180) : null;
}

function parseCoord(raw: unknown, min: number, max: number): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw < min || raw > max) return null;
  return Number(raw.toFixed(6));
}

function authorizedViewerCount(room: CameraRoom): number {
  let count = 0;
  for (const v of room.viewers.values()) {
    if (v.authorized) count++;
  }
  return count;
}

function getOrCreateRoom(roomId: string): CameraRoom {
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      roomId,
      cameraName: roomId,
      address: null,
      lat: null,
      lng: null,
      pinHash: null,
      cameraWs: null,
      viewers: new Map(),
      telemetry: {
        battery: null,
        charging: false,
        lens: 'environment',
        torch: false,
        night: false,
        motion: false,
        resolution: '320x240',
        fps: 0,
        kbps: 0,
        lastLog: Date.now(),
        deviceName: roomId,
        address: null,
        lat: null,
        lng: null,
      },
      lastSnapshot: null,
      lastSnapshotAt: 0,
      createdAt: Date.now(),
    };
    rooms.set(roomId, room);
  }
  return room;
}

function cleanupClientFromRoom(ws: WebSocket) {
  const meta = clientMeta.get(ws);
  if (!meta || !meta.roomId) return;
  const room = rooms.get(meta.roomId);
  if (!room) return;

  if (meta.role === 'camera' && room.cameraWs === ws) {
    room.cameraWs = null;
    room.telemetry.kbps = 0;
    room.telemetry.fps = 0;
    for (const viewer of room.viewers.values()) {
      if (viewer.authorized) {
        safeSend(viewer.ws, {
          type: 'camera:offline',
          roomId: room.roomId,
          ts: Date.now(),
        });
      }
    }
  } else if (meta.role === 'viewer') {
    if (room.viewers.delete(meta.clientId)) {
      safeSend(room.cameraWs, {
        type: 'viewer:left',
        viewerId: meta.clientId,
        viewerCount: authorizedViewerCount(room),
      });
    }
  }

  // Prune completely idle rooms older than 10 minutes
  if (!room.cameraWs && room.viewers.size === 0 && Date.now() - room.telemetry.lastLog > 600_000) {
    rooms.delete(room.roomId);
  }
}

const RECORDINGS_DIR = path.resolve(__dirname, 'recordings');
if (!fs.existsSync(RECORDINGS_DIR)) {
  fs.mkdirSync(RECORDINGS_DIR, {recursive: true});
}

interface CloudRecordingMeta {
  id: string;
  fileName: string;
  cameraId: string;
  cameraName: string;
  createdAt: number;
  durationSec: number;
  sizeBytes: number;
  mimeType: string;
}

function safeRecordingId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  return /^[a-zA-Z0-9_-]{4,64}$/.test(cleaned) ? cleaned : null;
}

function listCloudRecordingsFromDisk(): CloudRecordingMeta[] {
  if (!fs.existsSync(RECORDINGS_DIR)) return [];
  const entries = fs.readdirSync(RECORDINGS_DIR);
  const items: CloudRecordingMeta[] = [];
  for (const name of entries) {
    if (!name.endsWith('.json')) continue;
    const metaPath = path.resolve(RECORDINGS_DIR, name);
    if (!metaPath.startsWith(RECORDINGS_DIR + path.sep)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CloudRecordingMeta;
      const vidPath = path.resolve(RECORDINGS_DIR, parsed.fileName);
      if (vidPath.startsWith(RECORDINGS_DIR + path.sep) && fs.existsSync(vidPath)) {
        items.push(parsed);
      }
    } catch {
      // skip corrupt metadata
    }
  }
  items.sort((a, b) => b.createdAt - a.createdAt);
  return items;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({limit: '1mb'}));

  app.get('/api/health', (_req, res) => {
    res.json({ok: true, rooms: rooms.size, ts: Date.now()});
  });

  app.get('/api/apk-status', (_req, res) => {
    const downloadsDir = path.resolve(__dirname, 'public', 'downloads');
    const checkApk = (fileName: string) => {
      const fullPath = path.resolve(downloadsDir, fileName);
      if (!fullPath.startsWith(downloadsDir + path.sep) || !fs.existsSync(fullPath)) {
        return {available: false, sizeBytes: 0, url: null};
      }
      const stat = fs.statSync(fullPath);
      if (!stat.isFile() || stat.size < 1024) {
        return {available: false, sizeBytes: 0, url: null};
      }
      return {available: true, sizeBytes: stat.size, url: `/downloads/${fileName}`};
    };

    res.json({
      camera: checkApk('camera-release.apk'),
      viewer: checkApk('viewer-release.apk'),
      buildEnvironment: 'web-nodejs-no-android-sdk',
    });
  });

  app.get('/api/recordings', (_req, res) => {
    res.json({recordings: listCloudRecordingsFromDisk()});
  });

  app.post(
    '/api/recordings',
    express.raw({type: ['video/*', 'application/octet-stream'], limit: '150mb'}),
    (req, res) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({error: 'Empty recording payload'});
        return;
      }
      const cameraId = normalizeRoomId(req.header('x-camera-id')) || '000';
      const cameraName = sanitizeName(req.header('x-camera-name'), cameraId);
      const durationSec = Math.max(1, Math.min(86400, Number(req.header('x-duration-sec')) || 1));
      const mimeHeader = (req.header('content-type') || 'video/webm').split(';')[0].trim();
      const mimeType = mimeHeader.startsWith('video/') ? mimeHeader : 'video/webm';
      const ext = mimeType.includes('mp4') ? 'mp4' : 'webm';
      const id = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const fileName = `CCTV-${cameraId}-${id}.${ext}`;

      const videoPath = path.resolve(RECORDINGS_DIR, fileName);
      const metaPath = path.resolve(RECORDINGS_DIR, `${id}.json`);
      if (
        !videoPath.startsWith(RECORDINGS_DIR + path.sep) ||
        !metaPath.startsWith(RECORDINGS_DIR + path.sep)
      ) {
        res.status(400).json({error: 'Invalid recording path'});
        return;
      }

      const meta: CloudRecordingMeta = {
        id,
        fileName,
        cameraId,
        cameraName,
        createdAt: Date.now(),
        durationSec,
        sizeBytes: body.length,
        mimeType,
      };

      fs.writeFileSync(videoPath, body);
      fs.writeFileSync(metaPath, JSON.stringify(meta));
      res.status(201).json({recording: meta});
    }
  );

  app.get('/api/recordings/:id', (req, res) => {
    const id = safeRecordingId(req.params.id);
    if (!id) {
      res.status(400).json({error: 'Invalid recording ID'});
      return;
    }
    const metaPath = path.resolve(RECORDINGS_DIR, `${id}.json`);
    if (!metaPath.startsWith(RECORDINGS_DIR + path.sep) || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Recording not found'});
      return;
    }
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CloudRecordingMeta;
      const videoPath = path.resolve(RECORDINGS_DIR, meta.fileName);
      if (!videoPath.startsWith(RECORDINGS_DIR + path.sep) || !fs.existsSync(videoPath)) {
        res.status(404).json({error: 'Video file missing'});
        return;
      }
      res.type(meta.mimeType || 'video/webm');
      res.sendFile(videoPath);
    } catch {
      res.status(500).json({error: 'Failed to read recording'});
    }
  });

  app.delete('/api/recordings/:id', (req, res) => {
    const id = safeRecordingId(req.params.id);
    if (!id) {
      res.status(400).json({error: 'Invalid recording ID'});
      return;
    }
    const metaPath = path.resolve(RECORDINGS_DIR, `${id}.json`);
    if (!metaPath.startsWith(RECORDINGS_DIR + path.sep) || !fs.existsSync(metaPath)) {
      res.status(404).json({error: 'Recording not found'});
      return;
    }
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as CloudRecordingMeta;
      const videoPath = path.resolve(RECORDINGS_DIR, meta.fileName);
      if (videoPath.startsWith(RECORDINGS_DIR + path.sep) && fs.existsSync(videoPath)) {
        fs.unlinkSync(videoPath);
      }
      fs.unlinkSync(metaPath);
      res.json({deleted: true, id});
    } catch {
      res.status(500).json({error: 'Failed to delete recording'});
    }
  });

  app.get('/api/geocode', async (req, res) => {
    const latNum = Number(req.query.lat);
    const lngNum = Number(req.query.lng);
    const lat = parseCoord(latNum, -90, 90);
    const lng = parseCoord(lngNum, -180, 180);
    if (lat === null || lng === null) {
      res.status(400).json({error: 'Invalid coordinates'});
      return;
    }

    const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const cached = geocodeCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 3600_000) {
      res.json({address: cached.address, lat, lng});
      return;
    }

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}&zoom=16`;
      const upstream = await fetch(url, {
        headers: {
          'User-Agent': 'MonoCam-CCTV/1.0',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(4000),
      });
      if (!upstream.ok) {
        res.json({address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng, fallback: true});
        return;
      }
      const data = (await upstream.json()) as {display_name?: string};
      const address =
        sanitizeAddress(data.display_name) || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
      if (geocodeCache.size > 500) {
        geocodeCache.clear();
      }
      geocodeCache.set(cacheKey, {address, ts: Date.now()});
      res.json({address, lat, lng});
    } catch {
      res.json({address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng, fallback: true});
    }
  });

  app.get('/api/rooms/:roomId/status', (req, res) => {
    const roomId = normalizeRoomId(req.params.roomId);
    if (!roomId) {
      res.status(400).json({error: 'Invalid camera ID format'});
      return;
    }
    const room = rooms.get(roomId);
    if (!room) {
      res.json({
        roomId,
        online: false,
        cameraName: roomId,
        requiresPin: false,
        telemetry: null,
        lastSnapshot: null,
        viewerCount: 0,
      });
      return;
    }
    // Only expose non-location summary on unauthenticated HTTP status polling;
    // full address/GPS location is delivered after Camera authorizes the Viewer.
    const {address: _addr, lat: _lat, lng: _lng, ...publicTelemetry} = room.telemetry;
    res.json({
      roomId: room.roomId,
      online: Boolean(room.cameraWs && room.cameraWs.readyState === WebSocket.OPEN),
      cameraName: room.cameraName,
      requiresPin: Boolean(room.pinHash),
      telemetry: publicTelemetry,
      lastSnapshot: room.lastSnapshot,
      viewerCount: authorizedViewerCount(room),
    });
  });

  const server = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: {
          server,
          path: '/vite-hmr',
        },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname === '/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    }
  });

  wss.on('connection', (ws) => {
    const clientId = crypto.randomUUID();
    clientMeta.set(ws, {
      clientId,
      role: null,
      roomId: null,
      isAlive: true,
    });

    safeSend(ws, {type: 'connected', clientId, ts: Date.now()});

    ws.on('pong', () => {
      const meta = clientMeta.get(ws);
      if (meta) meta.isAlive = true;
    });

    ws.on('message', (rawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (!msg || typeof msg.type !== 'string') return;
      const meta = clientMeta.get(ws);
      if (!meta) return;
      meta.isAlive = true;

      if (msg.type === 'ping') {
        safeSend(ws, {type: 'pong', ts: Date.now()});
        return;
      }

      const roomId = normalizeRoomId(msg.roomId);
      if (!roomId) {
        safeSend(ws, {type: 'error', message: 'Invalid camera ID (use 3-24 letters/numbers)'});
        return;
      }

      if (msg.type === 'camera:register') {
        if (meta.roomId && meta.roomId !== roomId) {
          cleanupClientFromRoom(ws);
        }
        const room = getOrCreateRoom(roomId);
        if (room.cameraWs && room.cameraWs !== ws && room.cameraWs.readyState === WebSocket.OPEN) {
          safeSend(room.cameraWs, {type: 'camera:replaced', roomId});
          room.cameraWs.close(4001, 'Replaced by another camera session');
        }
        room.cameraWs = ws;
        room.cameraName = sanitizeName(msg.name, roomId);
        const regAddr = sanitizeAddress(msg.address);
        const regLat = parseCoord(msg.lat, -90, 90);
        const regLng = parseCoord(msg.lng, -180, 180);
        room.address = regAddr;
        room.lat = regLat;
        room.lng = regLng;
        room.telemetry.deviceName = room.cameraName;
        room.telemetry.address = room.address;
        room.telemetry.lat = room.lat;
        room.telemetry.lng = room.lng;

        const pin = typeof msg.pin === 'string' ? msg.pin.trim() : '';
        room.pinHash = pin.length > 0 ? hashPin(pin) : null;
        room.telemetry.lastLog = Date.now();

        meta.role = 'camera';
        meta.roomId = roomId;

        const authorizedIds: string[] = [];
        const pendingRequests: Array<{viewerId: string; viewerLabel: string; requestedAt: number}> = [];
        for (const v of room.viewers.values()) {
          if (v.authorized) {
            authorizedIds.push(v.id);
          } else {
            pendingRequests.push({
              viewerId: v.id,
              viewerLabel: v.label,
              requestedAt: v.joinedAt,
            });
          }
        }

        safeSend(ws, {
          type: 'camera:registered',
          roomId,
          cameraName: room.cameraName,
          viewerCount: authorizedIds.length,
          viewers: authorizedIds,
          pendingViewers: pendingRequests,
        });

        for (const viewer of room.viewers.values()) {
          if (viewer.authorized) {
            safeSend(viewer.ws, {
              type: 'camera:online',
              roomId,
              cameraName: room.cameraName,
              address: room.address,
              lat: room.lat,
              lng: room.lng,
              telemetry: room.telemetry,
            });
          } else {
            safeSend(viewer.ws, {
              type: 'viewer:pending',
              roomId,
              viewerId: viewer.id,
              cameraOnline: true,
              cameraName: room.cameraName,
            });
          }
        }
        return;
      }

      if (msg.type === 'viewer:join') {
        const room = getOrCreateRoom(roomId);
        if (!verifyPin(room.pinHash, msg.pin)) {
          safeSend(ws, {type: 'viewer:pin_required', roomId});
          return;
        }
        if (meta.roomId && meta.roomId !== roomId) {
          cleanupClientFromRoom(ws);
        }
        meta.role = 'viewer';
        meta.roomId = roomId;
        const existingViewer = room.viewers.get(meta.clientId);
        const alreadyAuthorized = Boolean(existingViewer?.authorized);
        const viewerLabel = sanitizeName(msg.viewerLabel, 'Viewer Device');

        room.viewers.set(meta.clientId, {
          id: meta.clientId,
          label: viewerLabel,
          ws,
          joinedAt: Date.now(),
          authorized: alreadyAuthorized,
        });

        const cameraOnline = Boolean(room.cameraWs && room.cameraWs.readyState === WebSocket.OPEN);

        if (alreadyAuthorized) {
          safeSend(ws, {
            type: 'viewer:authorized',
            roomId,
            viewerId: meta.clientId,
            cameraOnline,
            cameraName: room.cameraName,
            address: room.address,
            lat: room.lat,
            lng: room.lng,
            telemetry: room.telemetry,
            lastSnapshot: room.lastSnapshot,
          });
          if (cameraOnline) {
            safeSend(room.cameraWs, {
              type: 'viewer:joined',
              viewerId: meta.clientId,
              viewerCount: authorizedViewerCount(room),
            });
          }
        } else {
          safeSend(ws, {
            type: 'viewer:pending',
            roomId,
            viewerId: meta.clientId,
            cameraOnline,
            cameraName: room.cameraName,
          });
          if (cameraOnline) {
            safeSend(room.cameraWs, {
              type: 'viewer:authorize_request',
              roomId,
              viewerId: meta.clientId,
              viewerLabel,
              requestedAt: Date.now(),
            });
          }
        }
        return;
      }

      if (msg.type === 'viewer:leave') {
        cleanupClientFromRoom(ws);
        meta.roomId = null;
        meta.role = null;
        return;
      }

      const room = rooms.get(roomId);
      if (!room) return;

      if (msg.type === 'camera:authorize' && meta.role === 'camera' && room.cameraWs === ws) {
        const targetId = typeof msg.viewerId === 'string' ? msg.viewerId : '';
        const targetViewer = room.viewers.get(targetId);
        if (!targetViewer) return;

        const approved = Boolean(msg.approved);
        if (approved) {
          targetViewer.authorized = true;
          safeSend(targetViewer.ws, {
            type: 'viewer:authorized',
            roomId,
            viewerId: targetId,
            cameraOnline: true,
            cameraName: room.cameraName,
            address: room.address,
            lat: room.lat,
            lng: room.lng,
            telemetry: room.telemetry,
            lastSnapshot: room.lastSnapshot,
          });
          safeSend(room.cameraWs, {
            type: 'viewer:joined',
            viewerId: targetId,
            viewerCount: authorizedViewerCount(room),
          });
        } else {
          room.viewers.delete(targetId);
          const targetMeta = clientMeta.get(targetViewer.ws);
          if (targetMeta) {
            targetMeta.roomId = null;
            targetMeta.role = null;
          }
          safeSend(targetViewer.ws, {
            type: 'viewer:denied',
            roomId,
            reason: 'Access denied by camera phone.',
          });
        }
        return;
      }

      if (msg.type === 'camera:telemetry' && meta.role === 'camera' && room.cameraWs === ws) {
        const t = msg.telemetry as Partial<CameraTelemetry> | undefined;
        if (t && typeof t === 'object') {
          const nextName = t.deviceName ? sanitizeName(t.deviceName, room.cameraName) : room.cameraName;
          const nextAddr = t.address !== undefined ? sanitizeAddress(t.address) : room.address;
          const nextLat = t.lat !== undefined ? parseCoord(t.lat, -90, 90) : room.lat;
          const nextLng = t.lng !== undefined ? parseCoord(t.lng, -180, 180) : room.lng;

          room.cameraName = nextName;
          room.address = nextAddr;
          room.lat = nextLat;
          room.lng = nextLng;

          room.telemetry = {
            battery: typeof t.battery === 'number' ? t.battery : room.telemetry.battery,
            charging: typeof t.charging === 'boolean' ? t.charging : room.telemetry.charging,
            lens: t.lens === 'user' ? 'user' : 'environment',
            torch: Boolean(t.torch),
            night: Boolean(t.night),
            motion: Boolean(t.motion),
            resolution: typeof t.resolution === 'string' ? t.resolution.slice(0, 20) : room.telemetry.resolution,
            fps: typeof t.fps === 'number' ? t.fps : room.telemetry.fps,
            kbps: typeof t.kbps === 'number' ? t.kbps : room.telemetry.kbps,
            lastLog: Date.now(),
            deviceName: nextName,
            address: nextAddr,
            lat: nextLat,
            lng: nextLng,
          };
          for (const viewer of room.viewers.values()) {
            if (!viewer.authorized) continue;
            safeSend(viewer.ws, {
              type: 'room:telemetry',
              roomId,
              cameraName: room.cameraName,
              address: room.address,
              lat: room.lat,
              lng: room.lng,
              telemetry: room.telemetry,
            });
          }
        }
        return;
      }

      if (msg.type === 'relay:frame' && meta.role === 'camera' && room.cameraWs === ws) {
        if (typeof msg.frame !== 'string' || msg.frame.length > 180_000) return;
        const now = Date.now();
        if (now - room.lastSnapshotAt > 12_000) {
          room.lastSnapshot = msg.frame;
          room.lastSnapshotAt = now;
        }
        room.telemetry.lastLog = now;

        const payload = JSON.stringify({
          type: 'relay:frame',
          roomId,
          frame: msg.frame,
          width: msg.width,
          height: msg.height,
          seq: msg.seq,
          motion: Boolean(msg.motion),
          ts: now,
        });

        for (const viewer of room.viewers.values()) {
          if (!viewer.authorized) continue;
          // Drop frames for congested <100kbps sockets so live video never lags or buffers
          if (viewer.ws.readyState === WebSocket.OPEN && viewer.ws.bufferedAmount < VIEWER_BACKPRESSURE_LIMIT) {
            try {
              viewer.ws.send(payload);
            } catch {
              // ignore transient send error
            }
          }
        }
        return;
      }

      if (msg.type === 'relay:audio') {
        if (typeof msg.chunk !== 'string' || msg.chunk.length > 96_000) return;
        if (meta.role === 'camera' && room.cameraWs === ws) {
          const payload = JSON.stringify({
            type: 'relay:audio',
            roomId,
            from: 'camera',
            chunk: msg.chunk,
            mimeType: typeof msg.mimeType === 'string' ? msg.mimeType : 'audio/webm',
          });
          for (const viewer of room.viewers.values()) {
            if (!viewer.authorized) continue;
            if (viewer.ws.readyState === WebSocket.OPEN && viewer.ws.bufferedAmount < VIEWER_BACKPRESSURE_LIMIT) {
              try {
                viewer.ws.send(payload);
              } catch {
                // ignore
              }
            }
          }
        } else if (meta.role === 'viewer') {
          const viewer = room.viewers.get(meta.clientId);
          if (!viewer || !viewer.authorized) return;
          safeSend(room.cameraWs, {
            type: 'relay:audio',
            roomId,
            from: 'viewer',
            viewerId: meta.clientId,
            chunk: msg.chunk,
            mimeType: typeof msg.mimeType === 'string' ? msg.mimeType : 'audio/webm',
          });
        }
        return;
      }

      if (msg.type === 'viewer:command' && meta.role === 'viewer') {
        const viewer = room.viewers.get(meta.clientId);
        if (!viewer || !viewer.authorized) return;
        safeSend(room.cameraWs, {
          type: 'viewer:command',
          roomId,
          viewerId: meta.clientId,
          command: msg.command,
          value: msg.value,
        });
        return;
      }

      if (msg.type === 'rtc:offer' || msg.type === 'rtc:answer' || msg.type === 'rtc:ice') {
        if (meta.role === 'camera' && room.cameraWs === ws && typeof msg.targetId === 'string') {
          const targetViewer = room.viewers.get(msg.targetId);
          if (targetViewer && targetViewer.authorized) {
            safeSend(targetViewer.ws, {
              type: msg.type,
              roomId,
              senderId: 'camera',
              payload: msg.payload,
            });
          }
        } else if (meta.role === 'viewer') {
          const viewer = room.viewers.get(meta.clientId);
          if (!viewer || !viewer.authorized) return;
          safeSend(room.cameraWs, {
            type: msg.type,
            roomId,
            senderId: meta.clientId,
            payload: msg.payload,
          });
        }
      }
    });

    ws.on('close', () => {
      cleanupClientFromRoom(ws);
    });

    ws.on('error', () => {
      cleanupClientFromRoom(ws);
    });
  });

  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
      const meta = clientMeta.get(ws);
      if (!meta) return;
      if (!meta.isAlive) {
        cleanupClientFromRoom(ws);
        ws.terminate();
        return;
      }
      meta.isAlive = false;
      try {
        ws.ping();
      } catch {
        // ignore
      }
    });
  }, 20_000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`MonoCam CCTV server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
