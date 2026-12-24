import { WebSocket } from 'ws';

export interface Conn extends WebSocket {
  userId?: string; reliable?: boolean; alive?: boolean; tokens?: number; lastRefill?: number;
}

export const sendFrame = (ws: WebSocket, frame: unknown) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
};

/** Tracks live sockets per user (a user may have several tabs/devices). */
export class ConnectionRegistry {
  private online = new Map<string, Set<Conn>>();

  add(userId: string, ws: Conn) {
    if (!this.online.has(userId)) this.online.set(userId, new Set());
    this.online.get(userId)!.add(ws);
  }

  remove(userId: string, ws: Conn) {
    const set = this.online.get(userId);
    set?.delete(ws);
    if (set && set.size === 0) this.online.delete(userId);
  }

  /** Pushes a frame to all of a user's sockets. Returns true if the user was online. */
  sendToUser(userId: string, frame: unknown) {
    this.online.get(userId)?.forEach(ws => {
      sendFrame(ws, ws.reliable ? { type: 'sync_needed' } : frame);
    });
  }
}
