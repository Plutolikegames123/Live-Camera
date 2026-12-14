export type WsListener = (msg: Record<string, unknown>) => void;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsListener>();
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private shouldReconnect = true;
  private pendingMessages: string[] = [];
  private onStatusChange?: (connected: boolean) => void;

  constructor(onStatusChange?: (connected: boolean) => void) {
    this.onStatusChange = onStatusChange;
  }

  connect() {
    this.shouldReconnect = true;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.onopen = () => {
      this.onStatusChange?.(true);
      while (this.pendingMessages.length > 0 && socket.readyState === WebSocket.OPEN) {
        const next = this.pendingMessages.shift();
        if (next) socket.send(next);
      }
      if (this.pingTimer) window.clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({type: 'ping'}));
        }
      }, 15_000);
    };

    socket.onmessage = (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as Record<string, unknown>;
        this.listeners.forEach((cb) => cb(parsed));
      } catch {
        // ignore invalid frame
      }
    };

    socket.onclose = () => {
      this.onStatusChange?.(false);
      if (this.pingTimer) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.shouldReconnect) {
        if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = window.setTimeout(() => this.connect(), 2000);
      }
    };

    socket.onerror = () => {
      // handled in onclose
    };
  }

  disconnect() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.onStatusChange?.(false);
  }

  send(payload: Record<string, unknown>) {
    const serialized = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      // Drop relay frames if socket is already backed up (> 64KB) so <100kbps upload stays smooth
      if (payload.type === 'relay:frame' && this.ws.bufferedAmount > 64 * 1024) {
        return false;
      }
      this.ws.send(serialized);
      return true;
    }
    if (payload.type !== 'relay:frame' && payload.type !== 'relay:audio') {
      this.pendingMessages.push(serialized);
    }
    return false;
  }

  subscribe(listener: WsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getBufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }
}
