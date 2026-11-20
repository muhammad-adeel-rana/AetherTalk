const { PeerServer } = require('peer');

const port = Number(process.env.PORT) || 9000;
const path = process.env.PEER_PATH || '/myapp';

// Signaling only: this server brokers WebRTC handshakes and never sees chat content.
const peerServer = PeerServer({
  port,
  path,
  proxied: process.env.PROXIED !== 'false', // true when behind nginx / a PaaS proxy
  allow_discovery: false,                   // don't expose the list of connected IDs
  corsOptions: { origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true },
});

peerServer.on('connection', (client) => console.log(`+ ${client.getId()}`));
peerServer.on('disconnect', (client) => console.log(`- ${client.getId()}`));

console.log(`Signaling server listening on :${port}${path}`);
