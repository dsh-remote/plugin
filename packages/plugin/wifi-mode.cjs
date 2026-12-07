'use strict';
const { join } = require('node:path');
const { hostname } = require('node:os');
const { randomBytes } = require('node:crypto');
const { createRelay } = require('../relay/index.cjs');
const { createHost } = require('./host.cjs');
const { createKernel } = require('./harness.cjs');
const { interfaces, listenWifi } = require('./wifi.cjs');

function wifiMode(ctx, root, hostId, config, log) {
  const stateDir = join(root, 'wifi-v1');
  let host, relay, listener, image;
  let queue = Promise.resolve();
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
  }
  function status() {
    const h = host?.status();
    return {
      interfaces: interfaces().map(({ name, address }) => ({ name, address })),
      url: listener?.url || '',
      paired: h?.paired || 0,
      sas: h?.sas || '',
      online: h?.onlinePhones || 0,
      ready: h?.state === 'online',
    };
  }
  return {
    status,
    get host() {
      return host;
    },
    stop: () => serial(stop),
    action: (patch) =>
      serial(async () => {
        if (patch.action === 'off') await stop();
        else if (patch.action === 'on') {
          if (listener) throw Error('请先关闭原局域网入口');
          if (!interfaces().some((x) => x.address === patch.address)) throw Error('局域网地址不可用');
          const masterToken = randomBytes(32).toString('hex');
          try {
            relay = createRelay({ singleHost: true, masterToken, stateFile: join(stateDir, 'relay.json') });
            const local = await relay.start();
            host = createHost({
              url: 'ws://127.0.0.1/wifi-v1',
              transportUrl: local.ws,
              hostId,
              token: masterToken,
              stateDir,
              log,
              kernel: createKernel(ctx, { stateDir, newSessionCwd: config.newSessionCwd, log }),
            });
            await host.start();
            listener = await listenWifi({
              address: patch.address,
              backend: local.ws,
              host,
              label: (config.hostLabel || hostname()).slice(0, 64),
            });
          } catch (error) {
            await stop();
            throw error;
          }
        } else if (patch.action === 'invite' && listener) image = await listener.image();
        else if (patch.action === 'unpair' && listener) {
          await host.unpairAll();
          await stop();
        } else throw Error('无效的局域网操作');
        return { ...status(), ...(patch.action === 'invite' ? { expiresAt: image.expiresAt } : {}) };
      }),
    image() {
      if (!image || image.expiresAt <= Date.now()) throw Error('邀请已过期');
      return image.body;
    },
  };
}
module.exports = { wifiMode };
