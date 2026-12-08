'use strict';
const { join } = require('node:path');
const { hostname } = require('node:os');
const { randomBytes } = require('node:crypto');
const { createRelay } = require('../relay/index.cjs');
const { createHost, read, write } = require('./host.cjs');
const { createKernel } = require('./harness.cjs');
const { interfaces, listenWifi } = require('./wifi.cjs');
const { tailUrl } = require('../protocol/wifi.cjs');

// Both entrances terminate at the same private host and pairing database. Keep the
// historical directory AND host URL: changing either would orphan existing pairings.
function wifiMode(ctx, root, hostId, config, log, advertised = '') {
  const stateDir = join(root, 'wifi-v1'),
    file = join(stateDir, 'access.json');
  const tail = tailUrl(advertised) ? advertised : '';
  let host,
    relay,
    listener,
    image,
    address = '',
    queue = Promise.resolve();
  const serial = (fn) => {
    const work = queue.then(fn);
    queue = work.catch(() => {});
    return work;
  };
  async function stop() {
    image = null;
    await listener?.close();
    listener = null;
    await host?.stop();
    host = null;
    await relay?.close();
    relay = null;
    address = '';
  }
  async function start(ip) {
    const token = randomBytes(32).toString('hex');
    try {
      relay = createRelay({ singleHost: true, masterToken: token, stateFile: join(stateDir, 'relay.json') });
      const local = await relay.start();
      host = createHost({
        url: 'ws://127.0.0.1/wifi-v1',
        transportUrl: local.ws,
        hostId,
        token,
        stateDir,
        log,
        kernel: createKernel(ctx, { stateDir, newSessionCwd: config.newSessionCwd, log }),
      });
      await host.start();
      listener = await listenWifi({
        address: ip,
        tail,
        backend: local.ws,
        host,
        label: (config.hostLabel || hostname()).slice(0, 64),
      });
      address = ip;
    } catch (e) {
      await stop();
      throw e;
    }
  }
  function status() {
    const h = host?.status();
    const url = listener?.url || '';
    return {
      interfaces: interfaces().map(({ name, address }) => ({ name, address })),
      enabled: !!listener,
      url,
      tail: listener ? tail : '',
      tailAvailable: !!tail,
      stale: !!address && !url,
      paired: h?.paired || 0,
      sas: h?.sas || '',
      online: h?.onlinePhones || 0,
      ready: h?.state === 'online' && !!(url || tail),
    };
  }
  return {
    status,
    get host() {
      return host;
    },
    stop: () => serial(stop),
    restore: () =>
      serial(async () => {
        const cfg = read(file);
        if (cfg?.enabled !== true || listener) return;
        const match = interfaces().find((i) => i.name === cfg.iface && i.address === cfg.address);
        if (match || tail) await start(match?.address || '');
      }),
    upgrade(req, s, h) {
      if (listener && tail) listener.upgrade(req, s, h);
      else s.destroy();
    },
    action: (patch) =>
      serial(async () => {
        if (patch.action === 'off') {
          write(file, { enabled: false });
          await stop();
        } else if (patch.action === 'on') {
          if (listener) throw Error('请先关闭原私网入口');
          const i = interfaces().find((x) => x.address === patch.address);
          if (!i && !(tail && patch.address === '')) throw Error('请选择当前网卡或仅 Tailscale');
          await start(i?.address || '');
          write(file, { enabled: true, address: i?.address || '', iface: i?.name || '' });
        } else if (patch.action === 'invite' && listener) image = await listener.image();
        else if (patch.action === 'unpair' && listener) {
          await host.unpairAll();
          write(file, { enabled: false });
          await stop();
        } else throw Error('无效的私网操作');
        return { ...status(), ...(patch.action === 'invite' ? { expiresAt: image.expiresAt } : {}) };
      }),
    image() {
      if (!image || image.expiresAt <= Date.now()) throw Error('邀请已过期');
      return image.body;
    },
  };
}
module.exports = { wifiMode };
