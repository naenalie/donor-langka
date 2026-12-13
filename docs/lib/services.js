// The two back-end services as plain (route, bytes) -> bytes handlers.
// server/app.mjs mounts them on HTTP; docs/js/*-worker.js mount them in Web Workers.

import { pack, unpack } from './wire.js';

export function judgeService(judge) {
  const routes = {
    'GET judge/meta': () => judge.meta(),
    'GET judge/audit': () => ({ audit: judge.audit.slice(0, 50) }),
    'POST judge/begin': (m) => judge.begin(m),
    'POST judge/finish': (m) => judge.finish(m),
  };
  return handler(routes);
}

export function bankService(bank) {
  const routes = {
    'GET bank/meta': () => bank.meta(),
    'GET bank/requests': () => ({ requests: bank.requests.slice(0, 50) }),
    'POST bank/start': (m) => bank.start(m),
    'POST bank/finish': (m) => bank.finish(m),
  };
  return handler(routes);
}

function handler(routes) {
  return async (method, route, body) => {
    const fn = routes[`${method} ${route}`];
    if (!fn) return { status: 404, body: pack({ error: 'rute tidak ada' }) };
    try {
      const msg = method === 'POST' ? unpack(body) : undefined;
      return { status: 200, body: pack(await fn(msg)) };
    } catch (e) {
      return { status: 400, body: pack({ error: String(e.message || e) }) };
    }
  };
}
