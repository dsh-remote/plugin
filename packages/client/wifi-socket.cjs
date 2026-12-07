'use strict';
const { records } = require('../protocol/wifi-record.cjs');
const { toBase64 } = require('../protocol/crypto.cjs');
function wifiSocket(open, random, url, events, auth) {
  if (!auth) throw Error('请扫描电脑上的 Wi-Fi 邀请');
  let boxes,
    ready = false,
    closed = false,
    started = false;
  const underlying = open(url, {
    open() {},
    error: events.error,
    close() {
      closed = true;
      events.close();
    },
    async message(raw) {
      if (closed) return;
      try {
        if (!started) {
          started = true;
          if (typeof raw !== 'string' || raw.length > 80) throw Error();
          const { a } = JSON.parse(raw),
            b = toBase64(await random(24));
          if (closed) return;
          boxes = records(auth.key, a, b, false);
          underlying.send(JSON.stringify({ id: auth.id, b, proof: boxes.send('open') }));
        } else if (!ready) {
          if (boxes.read(raw) !== 'ready') throw Error();
          ready = true;
          events.open();
        } else events.message(boxes.read(raw));
      } catch {
        underlying.close();
      }
    },
  });
  return {
    send(raw) {
      return ready && !closed && underlying.send(boxes.send(raw));
    },
    close() {
      closed = true;
      underlying.close();
    },
  };
}
module.exports = { wifiSocket };
