// Transports the hospital uses to reach the two services. Each call records
// the bytes that went up and down and the wall-clock time, so the page and the
// benchmark can show them.

import { pack, unpack } from './wire.js';

export function meter() {
  const log = [];
  return {
    log,
    wrap(send) {
      return async (route, msg) => {
        const up = msg === undefined ? new Uint8Array(0) : pack(msg);
        const t = performance.now();
        const down = await send(route, msg === undefined ? null : up);
        const ms = performance.now() - t;
        const out = unpack(down);
        log.push({ route, up: up.length, down: down.length, ms });
        if (out.error) throw new Error(out.error);
        return out;
      };
    },
  };
}

// Over HTTP to server/app.mjs.
export const httpSend = (base) => async (route, body) => {
  const res = await fetch(`${base.replace(/\/$/, '')}/api/${route}`, body
    ? { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body }
    : { method: 'GET' });
  return new Uint8Array(await res.arrayBuffer());
};

// In-process, straight to a (method, route, bytes) handler from services.js.
export const localSend = (handlers) => async (route, body) => {
  const svc = handlers[route.split('/')[0]];
  const out = await svc(body ? 'POST' : 'GET', route, body || undefined);
  return out.body;
};
