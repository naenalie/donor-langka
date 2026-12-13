// Shared glue for the two service workers: (method, route, bytes) in, bytes out.
export function host(service, extra = {}) {
  self.onmessage = async ({ data }) => {
    const { id, op } = data;
    try {
      if (op === 'call') {
        const out = await service()(data.method, data.route, data.body ? new Uint8Array(data.body) : undefined);
        self.postMessage({ id, body: out.body.buffer }, [out.body.buffer]);
      } else {
        self.postMessage({ id, result: await extra[op](...(data.args || [])) });
      }
    } catch (e) {
      self.postMessage({ id, error: String(e.message || e) });
    }
  };
}
