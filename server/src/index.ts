import { createServer } from 'node:http';
import { PeerServer } from 'peer';
import { createApp } from './app';
import { config } from './config/env';
import { buildContainer } from './container';
import { migrate } from './database/migrate';
import { createPool } from './database/pool';
import { attachRealtime } from './realtime';

const pool = createPool(config.DATABASE_URL);
const applied = await migrate(pool);
if (applied.length) console.log('Applied migrations:', applied.join(', '));

const container = buildContainer(config, pool);
const server = createServer(createApp(config, container));
attachRealtime(server, config, container);
server.listen(config.PORT, () => console.log(`API + realtime on :${config.PORT}  (REST, ws://…/ws)`));

// WebRTC signaling (PeerJS): only brokers handshakes, never sees chat content
const peer = PeerServer({
  port: config.PEER_PORT,
  path: config.PEER_PATH,
  proxied: process.env.PROXIED === 'true',
  allow_discovery: false,
  corsOptions: { origin: config.CORS_ORIGIN.split(',') },
});
peer.on('connection', c => console.log(`+ peer ${c.getId()}`));
peer.on('disconnect', c => console.log(`- peer ${c.getId()}`));
console.log(`PeerJS signaling on :${config.PEER_PORT}${config.PEER_PATH}`);

const shutdown = async () => { server.close(); await pool.end(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
