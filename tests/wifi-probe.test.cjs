const {test}=require('node:test');
const assert=require('node:assert/strict');
const {probeWifi}=require('../packages/client/wifi-probe.cjs');
const target='ws://192.168.1.10:18796/wifi-v1';
test('probe never sends any payload or consumes an invite',async()=>{
  let closed=0;
  const result=await probeWifi((_,e)=>{queueMicrotask(()=>{e.open();e.message(JSON.stringify({a:'a'.repeat(32)}));});return {send(){assert.fail('unexpected write');},close(){closed++;}};},target);
  assert.match(result,/W3/);assert.equal(closed,1);
});
test('probe distinguishes API rejection, timeout and wrong first frame',async()=>{
  const run=fn=>probeWifi((_,e)=>{queueMicrotask(()=>fn(e));return {close(){}};},target,10);
  assert.match(await run(e=>e.error({errMsg:'url not in domain list'})),/W0.*域名/);
  assert.match(await run(e=>e.open()),/W2.*没有收到/);
  assert.match(await run(e=>{e.open();e.message('{}');}),/W2.*不是预期/);
  assert.match(await probeWifi(()=>assert.fail('unexpected dial'),'ws://www.example.org:80/wifi-v1'),/地址无效/);
});
