'use strict';
const { wifiSocket } = require('./wifi-socket.cjs');
const { privateRoutes } = require('../protocol/wifi.cjs');

// Try one transport at a time. Do not replay application messages or send a
// one-time pairing proof twice if the result of the first submission is unknown.
function privateSocket(open, random, routes, events, auth, localBudget = 1800) {
  const { lan, tail } = privateRoutes(routes),
    candidates = [lan, tail].filter(Boolean);
  let stopped = false,
    next = 0,
    generation = 0,
    winner,
    current,
    timer;
  function start() {
    if (stopped) return;
    const dest = candidates[next++];
    if (!dest) {
      events.close();
      return;
    }
    const gen = ++generation;
    let submitted = false;
    const live = () => !stopped && gen === generation;
    const fail = () => {
      if (!live()) return;
      ++generation;
      clearTimeout(timer);
      current?.close();
      current = null;
      if (!winner && next < candidates.length && !(submitted && auth.id === 'invite'))
        queueMicrotaskSafe(start);
      else events.close();
    };
    if (next < candidates.length) timer = setTimeout(fail, localBudget);
    try {
      const socket = wifiSocket(
        open,
        random,
        dest,
        {
          open() {
            if (!live()) return;
            clearTimeout(timer);
            winner = dest;
            events.selected?.(dest);
            events.open();
          },
          proof() {
            if (live()) {
              submitted = true;
              if (auth.id === 'invite') clearTimeout(timer);
            }
          },
          message(raw) {
            if (live()) events.message(raw);
          },
          stage(s) {
            if (live()) events.stage?.(s);
          },
          close: fail,
          error: fail,
        },
        auth,
      );
      if (live()) current = socket;
      else socket.close();
    } catch {
      fail();
    }
  }
  function queueMicrotaskSafe(fn) {
    Promise.resolve().then(fn);
  }
  queueMicrotaskSafe(start);
  return {
    send(raw) {
      return !!winner && current?.send(raw) === true;
    },
    close() {
      stopped = true;
      ++generation;
      clearTimeout(timer);
      current?.close();
    },
  };
}
module.exports = { privateSocket };
