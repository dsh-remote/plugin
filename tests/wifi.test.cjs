'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { join } = require('node:path');
const { PNG } = require('pngjs');
const jsQR = require('jsqr');
const { records } = require('../packages/protocol/wifi-record.cjs');
const { invitation, wifiUrl } = require('../packages/protocol/wifi.cjs');
const { interfaces, listenWifi, sameNetwork } = require('../packages/plugin/wifi.cjs');
const { createHost } = require('../packages/plugin/host.cjs');
const { createRelay } = require('../packages/relay/index.cjs');
const { createClient } = require('../packages/client/client.cjs');
const { random, until, tempDir, memoryStore, nodeSocket, masterToken } = require('./support.cjs');
const b64 = (n) => randomBytes(n).toString('base64');

test('Wi-Fi invitation rejects non-LAN destinations, ambiguous addresses and expired codes', () => {
  const i = {
    v: 1,
    url: 'ws://192.168.1.2:18796/wifi-v1',
    code: '000123',
    name: 'desktop',
    key: b64(32),
    until: Date.now() + 60000,
  };
  const parse = (fields) => invitation('DSH-WIFI:' + JSON.stringify({ ...i, ...fields }));
  assert.equal(parse({}).url, i.url);
  assert.throws(() => parse({ until: 1 }));
  assert.throws(() => parse({ url: 'ws://example.test:8/wifi-v1' }));
  for (const host of ['0.0.0.0', '127.0.0.1', '100.64.0.1', '192.168.001.2', '10.0.0.256', '169.254.169.254'])
    assert.equal(wifiUrl(`ws://${host}:80/wifi-v1`), false);
  assert.equal(sameNetwork('192.168.2.2', { address: '192.168.1.2', netmask: '255.255.255.0' }), false);
});
test('LAN records are ordered and scoped to connection, direction and secret', () => {
  const a = b64(24),
    b = b64(24),
    key = b64(32),
    client = records(key, a, b, false),
    server = records(key, a, b, true);
  const first = client.send('open');
  assert.throws(() => records(b64(32), a, b, true).read(first));
  assert.throws(() => records(key, b64(24), b, true).read(first));
  assert.throws(() => client.read(first));
  assert.equal(server.read(first), 'open');
  assert.throws(() => server.read(first));
  assert.equal(client.read(server.send('ready')), 'ready');
});
test(
  'Wi-Fi journey: decode actual QR, verify SAS, read fixture, reconnect without invite and stop',
  { skip: !process.env.DRC_TEST_LAN_ADDRESS },
  async (t) => {
    const address = process.env.DRC_TEST_LAN_ADDRESS;
    assert.ok(interfaces().some((i) => i.address === address));
    const dir = await tempDir(t),
      relay = createRelay({ singleHost: true, masterToken });
    const local = await relay.start();
    const host = createHost({
      url: local.ws,
      hostId: 'fixture-desktop',
      token: masterToken,
      stateDir: join(dir, 'host'),
      kernel: {
        listSessions: async () => [
          { id: 'fixture', title: 'test fixture', state: 'idle', updatedAt: new Date().toISOString() },
        ],
      },
    });
    let lan, phone;
    const tail='wss://desktop.private.test/v06/private-v1';
    const ingress=createRelay({singleHost:true,masterToken,privateUpgrade:(r,s,h)=>lan.upgrade(r,s,h)});
    const ingressLocal=await ingress.start();
    let offlineLan=false;const dials=[];
    t.after(async () => {
      phone?.disconnect();
      await lan?.close();
      await ingress.close();
      await host.stop();
      await relay.close();
    });
    await host.start();
    await until(() => host.status().state === 'online', 'host');
    lan = await listenWifi({ address, backend: local.ws, host, label: 'Fixture', tail, port: 0 });
    const image = PNG.sync.read((await lan.image()).body);
    const v = invitation(jsQR(new Uint8ClampedArray(image.data), image.width, image.height).data);
    const store = memoryStore();
    const fresh = () => createClient({ socket:(url,e)=>{
      dials.push(url);
      if (offlineLan && url===v.url) return {send:()=>false,close(){}}; // silent drop, not an instant refusal
      return nodeSocket(url===tail?ingressLocal.ws+'/v06/private-v1':url,e);
    }, random, storage: store, reconnectDelay: 40 });
    phone = fresh();
    assert.equal(v.tail,tail);
    await phone.pair(v.url, v.code, v.key); // legacy pairing; discovers tail only after authentication
    const o = await until(() => phone.snapshot().offer, 'offer');
    assert.equal(o.sas, host.status().sas);
    assert.equal(phone.confirm(o.id), true);
    await until(() => phone.snapshot().sessions.some((s) => s.id === 'fixture'), 'list');
    await assert.rejects(lan.image(), /已通过 Wi-Fi 配对/);
    phone.disconnect();
    await until(() => host.status().onlinePhones === 0, 'disconnected');
    phone = fresh();
    await phone.connect();
    await until(() => host.status().onlinePhones === 1, 'cold resume');
    assert.equal(phone.snapshot().selectedPath,v.url);
    phone.disconnect(); await until(()=>host.status().onlinePhones===0,'second disconnect');
    offlineLan=true; dials.length=0; phone=fresh(); await phone.connect();
    await until(()=>host.status().onlinePhones===1,'automatic fallback via private Upgrade');
    assert.deepEqual(dials,[v.url,tail]);assert.equal(phone.snapshot().selectedPath,tail);assert.equal(host.status().paired,1);
    phone.disconnect();await until(()=>host.status().onlinePhones===0,'tail disconnected');offlineLan=false;
    phone=fresh();await phone.connect();await until(()=>host.status().onlinePhones===1,'LAN preferred again');
    assert.equal(phone.snapshot().selectedPath,v.url);
  },
);
