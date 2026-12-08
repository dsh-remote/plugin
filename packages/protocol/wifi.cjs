'use strict';

// A LAN URL is not a generic fetch target. Accept canonical RFC1918 literals only.
function privateIP(ip) {
  if (typeof ip !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(ip)) return false;
  const o = ip.split('.').map(Number);
  return (
    o.every((n) => n < 256) &&
    (o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168))
  );
}
function wifiUrl(url) {
  const m = typeof url === 'string' && /^ws:\/\/([\d.]+):([1-9]\d{0,4})\/wifi-v1$/.exec(url);
  return !!m && privateIP(m[1]) && Number(m[2]) <= 65535;
}
function tailUrl(url) {
  return typeof url === 'string' && url.length < 260 && /^wss:\/\/(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.)+[a-z][a-z0-9-]*\/v06\/private-v1$/i.test(url);
}
function privateRoutes(value) {
  const lan = wifiUrl(value?.lan) ? value.lan : '';
  const tail = tailUrl(value?.tail) ? value.tail : '';
  return {lan, tail};
}
function invitation(raw, now = Date.now()) {
  if (typeof raw !== 'string' || raw.length > 750 || !raw.startsWith('DSH-WIFI:')) return null;
  let v;
  try {
    v = JSON.parse(raw.slice(9));
  } catch {}
  if (
    v?.v !== 1 ||
    !(wifiUrl(v.url) || tailUrl(v.url)) ||
    (v.tail !== undefined && !tailUrl(v.tail)) ||
    !/^[0-9]{6}$/.test(v.code) ||
    typeof v.key !== 'string' ||
    !/^[A-Za-z0-9+/]{43}=$/.test(v.key) ||
    typeof v.name !== 'string' ||
    v.name.length > 64 ||
    /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v.name) ||
    !Number.isSafeInteger(v.until) ||
    v.until <= now ||
    v.until > now + 5 * 60000
  )
    throw new Error('局域网邀请无效或已过期，请在电脑上重新生成');
  return v;
}
module.exports = { privateIP, wifiUrl, tailUrl, privateRoutes, invitation };
