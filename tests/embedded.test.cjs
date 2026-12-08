'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const { startEmbedded } = require('../packages/plugin/embedded.cjs');
const { tempDir, rawSocket } = require('./support.cjs');

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1'); await once(server, 'listening');
  const { port } = server.address(); await new Promise(resolve => server.close(resolve)); return port;
}

test('embedded loopback endpoint keeps local host auth private and serves the QR to its owner', async t => {
  const dir = await tempDir(t); const opts = { publicUrl: 'wss://desktop.example.test/v06', port: await freePort() };
  const e = await startEmbedded(opts, dir); t.after(() => e.close());
  const local = new URL(e.transportUrl.replace('ws:', 'http:'));
  assert.equal(local.hostname, '127.0.0.1');
  assert.equal((await fetch(new URL('/v06/api/claim-token', local), {method:'POST'})).status, 403);
  const p = await rawSocket(t,e.transportUrl); p.send({t:'hello', role:'host', protocol:1, hostId:'test-desktop', token:e.token});
  await p.next('hello-ok'); p.send({t:'pair-begin', pairingToken:'123456'}); await p.next('pair-ready');
  const path = new URL('/v06/code?token=123456',local);
  assert.equal((await fetch(path)).status,403);
  const response = await fetch(path,{headers:{Authorization:'Bearer '+e.token}});
  assert.equal(response.status,200); assert.equal(response.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await response.arrayBuffer()).readUInt32BE(),0x89504e47);
  await e.close(); const again=await startEmbedded(opts,dir); t.after(()=>again.close()); assert.notEqual(again.token,e.token);
});

test('embedded mode rejects unsafe endpoint configuration', async t => {
  const dir=await tempDir(t); await assert.rejects(startEmbedded({publicUrl:'ws://desktop.example.test/v06'},dir));
  await assert.rejects(startEmbedded({publicUrl:'wss://desktop.example.test/v06',port:65536},dir));
});
