import { createServer, type Server } from 'node:http';
import express from 'express';
import { ExpressPeerServer } from 'peer';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { buildContainer } from './container.js';
import { migrate } from './database/migrate.js';
import { createPool } from './database/pool.js';
import { attachRealtime } from './realtime/index.js';

const config = loadConfig();
const pool = createPool(config.DATABASE_URL);
pool.on('error', error => console.error('Idle database connection failed:', error));

try {
  const applied = await migrate(pool);
  if (applied.length) console.log('Applied migrations:', applied.join(', '));

  const container = buildContainer(config, pool);
  const server = createServer(createApp(config, container));
  const realtime = attachRealtime(server, config, container);

  const peerApp = express();
  peerApp.disable('x-powered-by');
  const peerServer = createServer(peerApp);
  let peerSockets: WebSocketServer | undefined;
  const peer = ExpressPeerServer(peerServer, {
    path: config.PEER_PATH,
    allow_discovery: false,
    corsOptions: { origin: config.CORS_ORIGIN.split(',').map(origin => origin.trim()) },
    createWebSocketServer: options => {
      peerSockets = new WebSocketServer({ ...options, maxPayload: 128 * 1024 });
      return peerSockets;
    },
  });
  peer.on('error', error => console.warn('PeerJS signaling error:', error.message));
  peerApp.use(peer);

  let stopping = false;
  const closeServer = (httpServer: Server) => new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
  });
  const shutdown = async (exitCode: number) => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(1), 10_000).unref();

    try {
      const httpClosed = [closeServer(server), closeServer(peerServer)];
      peerSockets?.clients.forEach(socket => socket.terminate());
      peerSockets?.close();
      await Promise.all([...httpClosed, realtime.close()]);
      await pool.end();
      process.exit(exitCode);
    } catch (error) {
      console.error('Shutdown failed:', error);
      process.exit(1);
    }
  };

  process.once('SIGINT', () => { void shutdown(0); });
  process.once('SIGTERM', () => { void shutdown(0); });
  for (const listener of [server, peerServer]) {
    listener.on('error', error => {
      console.error('HTTP listener failed:', error);
      void shutdown(1);
    });
  }
  server.listen(config.PORT, () => console.log(`API and WebSocket relay on :${config.PORT}`));
  peerServer.listen(config.PEER_PORT, () => console.log(`PeerJS signaling on :${config.PEER_PORT}${config.PEER_PATH}`));
} catch (error) {
  console.error('Server startup failed:', error);
  await pool.end();
  process.exitCode = 1;
}
