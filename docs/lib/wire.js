// Binary message format shared by the Node server and the Web Workers.
//
//   [u32 header length][header: UTF-8 JSON][blob area]
//
// Byte strings never go through JSON: the header holds {"$b": [offset, length]}
// in their place, so a 48-byte point costs 48 bytes on the wire. Arrays of
// equal-length byte strings are packed back to back as {"$v": [offset, count, size]}.

const te = new TextEncoder();
const td = new TextDecoder();

export function pack(obj) {
  const blobs = [];
  let size = 0;
  const add = (u8) => { const off = size; blobs.push(u8); size += u8.length; return off; };
  const walk = (v) => {
    if (v instanceof Uint8Array) return { $b: [add(v), v.length] };
    if (Array.isArray(v)) {
      if (v.length > 0 && v.every((x) => x instanceof Uint8Array && x.length === v[0].length)) {
        const off = size;
        for (const x of v) add(x);
        return { $v: [off, v.length, v[0].length] };
      }
      return v.map(walk);
    }
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  const header = te.encode(JSON.stringify(walk(obj)));
  const out = new Uint8Array(4 + header.length + size);
  new DataView(out.buffer).setUint32(0, header.length);
  out.set(header, 4);
  let p = 4 + header.length;
  for (const b of blobs) { out.set(b, p); p += b.length; }
  return out;
}

export function unpack(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 4) throw new Error('pesan terlalu pendek');
  const hlen = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(0);
  if (4 + hlen > u8.length) throw new Error('header rusak');
  const base = 4 + hlen;
  const area = u8.subarray(base);
  const slice = (off, len) => {
    if (off < 0 || len < 0 || off + len > area.length) throw new Error('blob di luar batas');
    return area.slice(off, off + len);
  };
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      if (v.$b) return slice(v.$b[0], v.$b[1]);
      if (v.$v) {
        const [off, n, sz] = v.$v;
        const list = [];
        for (let i = 0; i < n; i++) list.push(slice(off + i * sz, sz));
        return list;
      }
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  return walk(JSON.parse(td.decode(u8.subarray(4, base))));
}

export const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
export const unhex = (s) => {
  if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error('hex tidak sah');
  return Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
};
export const utf8 = (s) => te.encode(s);
