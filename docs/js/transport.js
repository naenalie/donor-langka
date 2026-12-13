// The page talks to the doctor and the bank through Web Workers (the default,
// so the demo runs on GitHub Pages) or through a real server: ?server=http://localhost:8787
import { meter, httpSend } from '../lib/client.js';

class WorkerPeer {
  constructor(file) {
    this.w = new Worker(new URL(file, import.meta.url), { type: 'module' });
    this.pending = new Map();
    this.next = 1;
    this.w.onmessage = ({ data }) => {
      const p = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.error) p.reject(new Error(data.error));
      else p.resolve(data.body ? new Uint8Array(data.body) : data.result);
    };
  }
  post(msg, transfer = []) {
    const id = this.next++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.w.postMessage({ id, ...msg }, transfer); });
  }
  op(op, ...args) { return this.post({ op, args }); }
  send(route, body) {
    const copy = body ? body.slice().buffer : null;
    return this.post({ op: 'call', method: body ? 'POST' : 'GET', route, body: copy }, copy ? [copy] : []);
  }
}

export function workerTransport() {
  const judge = new WorkerPeer('./judge-worker.js');
  const bank = new WorkerPeer('./bank-worker.js');
  const m = meter();
  const send = (route, body) => (route.startsWith('judge/') ? judge : bank).send(route, body);
  return { kind: 'worker', judge, bank, meter: m, call: m.wrap(send) };
}

export function httpTransport(base) {
  const m = meter();
  return { kind: 'http', base, meter: m, call: m.wrap(httpSend(base)) };
}
