'use strict';
const {wifiUrl} = require('../protocol/wifi.cjs');

// Read the public opening challenge only. No client hello, invite, key, or proof is sent.
function probeWifi(open, url, timeoutMs = 6000) {
  if (!wifiUrl(url)) return Promise.resolve('地址无效：请使用 Mac 面板中的完整局域网 ws:// 地址');
  return new Promise(resolve => {
    let task, done = false, opened = false;
    function finish(message) {
      if (done) return;
      done = true; clearTimeout(timer); task?.close(); resolve(message);
    }
    const timer = setTimeout(() => finish(opened ? 'W2：WebSocket 已打开，但没有收到 DSH 握手消息' : 'W0：连接超时，未建立 WebSocket'), timeoutMs);
    try {
      task = open(url, {
        open() { opened = true; },
        message(raw) {
          let a; try { if (typeof raw === 'string' && raw.length < 128) a = JSON.parse(raw).a; } catch {}
          finish(typeof a === 'string' && /^[A-Za-z0-9+/]{32}$/.test(a) ? 'W3：已收到 DSH 握手消息。局域网入口可达，未使用配对码。' : 'W2：已连接，但首条消息不是预期的 DSH 握手');
        },
        close(code) { finish((opened ? 'W2：收到 DSH 握手前连接关闭' : 'W0：WebSocket 建立前连接关闭') + (Number.isInteger(code) ? '（' + code + '）' : '')); },
        error(e) {
          const msg = String(e?.errMsg || e?.message || '');
          const reason = /domain list|合法域名/i.test(msg) ? '微信报告域名列表不匹配' : /denied|permission|not allowed/i.test(msg) ? '微信报告访问受限' : /refused/i.test(msg) ? '连接被拒绝' : /timeout|timed out/i.test(msg) ? '连接超时' : '微信报告网络错误';
          finish((opened ? 'W2：连接打开后，' : 'W0：未建立 WebSocket，') + reason);
        },
      });
      if (done) task?.close(); // Some adapters fail before returning the task.
    } catch { finish('W0：微信未能创建 WebSocket'); }
  });
}
module.exports = {probeWifi};
