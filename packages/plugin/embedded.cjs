'use strict';

const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const QRCode = require('qrcode');
const { createRelay } = require('../relay/index.cjs');

// Only expose loopback. The operator decides which private interface can reach it.
// Socket binding and host authentication never depend on the advertised DNS name.
async function startEmbedded(config, stateDir, privateUpgrade) {
  const url = new URL(config.publicUrl);
  if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash ||
      !['/', '/v06'].includes(url.pathname)) throw new Error('Expected a private wss:// endpoint with path / or /v06');
  const port = config.port ?? 8788;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid embedded port');
  const secure = config.tls && { minVersion: 'TLSv1.2', handshakeTimeout: 8000,
    cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile) };
  const token = randomBytes(32).toString('hex');
  const relay = createRelay({ bind: '127.0.0.1', port: secure ? 0 : port, masterToken: token, singleHost: true,
    stateFile: join(stateDir, 'embedded-state.json'),
    privateUpgrade: config.tailnet === true ? privateUpgrade : undefined,
    miniProgramCode: async code => ({ contentType: 'image/png', body: await QRCode.toBuffer(code, { margin: 4 }) }) });
  const local = await relay.start();
  if (!secure) return { token, transportUrl: local.ws, close: () => relay.close() };
  // The plugin reaches its relay via loopback, never via the external TLS proxy.
  let front;
  const sockets = new Set();
  try {
    front = tls.createServer(secure, client => {
      const backend = net.connect(local.port, '127.0.0.1');
      client.once('close', () => backend.destroy()); backend.once('close', () => client.destroy());
      client.on('error', () => backend.destroy()); backend.on('error', () => client.destroy());
      client.pipe(backend).pipe(client);
    });
    front.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
    await new Promise((resolve, reject) => { front.once('error', reject); front.listen(port, '127.0.0.1', resolve); });
  } catch (error) { await relay.close(); throw error; }
  return { token, transportUrl: local.ws, async close() {
    const closed = new Promise(resolve => front.close(resolve));
    for (const socket of sockets) socket.destroy();
    await Promise.all([closed, relay.close()]);
  } };
}

module.exports = { startEmbedded };
