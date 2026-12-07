'use strict';
const nacl = require('tweetnacl');
const { Base64 } = require('js-base64');
const { fromBase64, toBase64 } = require('./crypto.cjs');

// A fresh challenge from EACH side on every connection, including reconnection.
// Domain-separated session key; monotonically ordered XSalsa20-Poly1305 records.
function records(secret, a, b, server) {
  const parts = [
    Base64.toUint8Array(Base64.encode('DSH-WIFI/1\0')),
    fromBase64(secret),
    fromBase64(a),
    fromBase64(b),
  ];
  if (![16, 32].includes(parts[1].length) || parts[2].length !== 24 || parts[3].length !== 24)
    throw Error('Invalid handshake');
  const material = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    material.set(p, off);
    off += p.length;
  }
  const key = nacl.hash(material).slice(0, 32);
  let tx = 0,
    rx = 0;
  function nonce(side, seq) {
    if (seq >= 0xffffffff) throw Error('Reconnect required');
    const n = new Uint8Array(24);
    n[0] = side;
    new DataView(n.buffer).setUint32(20, seq);
    return n;
  }
  return {
    send(text) {
      return toBase64(
        nacl.secretbox(Base64.toUint8Array(Base64.encode(text)), nonce(server ? 1 : 0, tx++), key),
      );
    },
    read(raw) {
      const clear = nacl.secretbox.open(fromBase64(raw), nonce(server ? 0 : 1, rx), key);
      if (!clear) throw Error('Invalid LAN record');
      rx++;
      return Base64.decode(toBase64(clear));
    },
  };
}
module.exports = { records };
