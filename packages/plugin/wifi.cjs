'use strict';
const os = require('node:os');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { WebSocket, WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { privateIP, tailUrl } = require('../protocol/wifi.cjs');
const { records } = require('../protocol/wifi-record.cjs');
const { CONVERSATION, MAX_FRAME } = require('../protocol/wire.cjs');

function interfaces() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, rows]) =>
    (rows || [])
      .filter((r) => !r.internal && r.family === 'IPv4' && privateIP(r.address))
      .map((r) => ({ name, address: r.address, netmask: r.netmask })),
  );
}
function sameNetwork(ip, item) {
  const bits = (s) => s.split('.').reduce((a, n) => (a << 8) | Number(n), 0);
  return (
    privateIP(ip) &&
    !!bits(item.netmask) &&
    (bits(ip) & bits(item.netmask)) === (bits(item.address) & bits(item.netmask))
  );
}
async function listenWifi({ address, backend, host, label, tail = '', port = 18796 }) {
  if (tail && !tailUrl(tail)) throw Error('无效的 Tailscale WSS 入口');
  const item = interfaces().find((x) => x.address === address);
  if (!item && (address || !tail)) throw Error('请选择这台电脑当前的局域网 IPv4 地址');
  const front = http.createServer({ headersTimeout: 5000, requestTimeout: 5000 }, (_q, r) => {
    r.writeHead(404);
    r.end();
  });
  front.maxConnections = 24;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * MAX_FRAME, perMessageDeflate: false });
  let invite,
    closing = false;
  front.on('upgrade', (q, s, h) => {
    if (
      closing ||
      q.url !== '/wifi-v1' ||
      !visibleLan() || !sameNetwork(s.remoteAddress, item) ||
      wss.clients.size >= 8 ||
      q.headers.host !== address + ':' + front.address().port
    )
      return s.destroy();
    wss.handleUpgrade(q, s, h, (ws) => wss.emit('connection', ws));
  });
  wss.on('connection', (ws) => {
    const a = randomBytes(24).toString('base64');
    let crypto,
      upstream,
      confirmed = false;
    const timer = setTimeout(() => ws.terminate(), 6000);
    timer.unref();
    ws.on('error', () => {});
    ws.on('close', () => {
      clearTimeout(timer);
      upstream?.terminate();
    });
    ws.send(JSON.stringify({ a }));
    ws.on('message', (raw, binary) => {
      try {
        if (binary) throw Error();
        if (!crypto) {
          if (raw.length > 500) throw Error();
          const { id, b, proof, routes } = JSON.parse(String(raw));
          const fresh = typeof id === 'string' && invite && id === 'invite' && Date.now() < invite.until;
          const secret = fresh
            ? invite.key
            : typeof id === 'string' && CONVERSATION.test(id) && host.wifiResumeKey(id);
          if (!secret) throw Error();
          crypto = records(secret, a, b, true);
          if (crypto.read(proof) !== 'open') throw Error();
          if (fresh) invite = null;
          upstream = new WebSocket(backend, {
            perMessageDeflate: false,
            maxPayload: MAX_FRAME,
            handshakeTimeout: 3000,
          });
          upstream.on('error', () => ws.terminate());
          upstream.on('close', () => ws.terminate());
          upstream.on('open', () => {
            if (ws.readyState !== 1) return upstream.terminate();
            clearTimeout(timer);
            ws.send(crypto.send('ready'));
            if (routes === 1) ws.send(crypto.send(JSON.stringify({t:'private.routes',lan:visibleLan(),tail})));
          });
          upstream.on('message', (data) => {
            if (ws.readyState === 1 && ws.bufferedAmount < 4 * MAX_FRAME) ws.send(crypto.send(String(data)));
            else ws.terminate();
          });
        } else {
          if (upstream?.readyState !== 1 || upstream.bufferedAmount > 4 * MAX_FRAME) throw Error();
          const text = crypto.read(String(raw));
          const f = JSON.parse(text);
          if ((!confirmed && (f.t !== 'hello' || f.role !== 'client')) || (confirmed && f.t === 'hello'))
            throw Error();
          confirmed = true;
          upstream.send(text);
        }
      } catch {
        ws.terminate();
      }
    });
  });
  if (item) { front.listen(port, address); await once(front, 'listening'); }
  function visibleLan() {
    return front.listening && interfaces().some(i => i.name === item.name && i.address === address && i.netmask === item.netmask)
      ? 'ws://' + address + ':' + front.address().port + '/wifi-v1' : '';
  }
  return {
    get url(){ return visibleLan(); },
    upgrade(req,socket,head) {
      if (!tail || closing || req.url !== '/v06/private-v1' || wss.clients.size >= 8) return socket.destroy();
      wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
    },
    async image() {
      if (host.status().paired)
        throw Error('这台电脑已通过 Wi-Fi 配对。要更换手机，请先在电脑上解除 Wi-Fi 配对。');
      const url=visibleLan() || tail;
      if (!url) throw Error('局域网地址已变，请重新选择网卡');
      const { token, expiresAt } = await host.issueCode();
      const next = {
        v: 1,
        name: label,
        url, ...(tail ? {tail} : {}),
        hostId: host.status().hostId,
        code: token,
        until: expiresAt,
        key: randomBytes(32).toString('base64'),
      };
      const body = await QRCode.toBuffer('DSH-WIFI:' + JSON.stringify(next));
      invite = next;
      return { body, expiresAt };
    },
    close() {
      closing = true;
      invite = null;
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      front.closeAllConnections();
      return front.listening ? new Promise((r) => front.close(r)) : Promise.resolve();
    },
  };
}
module.exports = { interfaces, listenWifi, sameNetwork };
