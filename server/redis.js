// Minimal Redis pub/sub over RESP (redis:// and rediss://). Optional: used to fan chat out across instances.
import net from 'node:net';
import tls from 'node:tls';

const encode = (args) => `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;

export function parseResp(buf, at = 0) {
  const end = buf.indexOf('\r\n', at);
  if (end < 0) return null;
  const type = String.fromCharCode(buf[at]);
  const head = buf.toString('utf8', at + 1, end);
  let next = end + 2;
  if (type === '+' || type === ':' || type === '-') return [type === '-' ? new Error(head) : head, next];
  const n = Number(head);
  if (type === '$') {
    if (n < 0) return [null, next];
    return buf.length < next + n + 2 ? null : [buf.toString('utf8', next, next + n), next + n + 2];
  }
  const items = [];
  for (let i = 0; i < n; i++) {
    const item = parseResp(buf, next);
    if (!item) return null;
    items.push(item[0]);
    next = item[1];
  }
  return [items, next];
}

function connection(url, onReply, onOpen) {
  const u = new URL(url);
  let socket, buffer = Buffer.alloc(0), closed = false, ready = false;
  const open = () => {
    const options = { host: u.hostname, port: Number(u.port || 6379), servername: u.hostname };
    socket = u.protocol === 'rediss:' ? tls.connect(options) : net.connect(options);
    socket.once(u.protocol === 'rediss:' ? 'secureConnect' : 'connect', () => {
      ready = true;
      if (u.password) socket.write(encode(['AUTH', decodeURIComponent(u.username || 'default'), decodeURIComponent(u.password)]));
      onOpen?.();
    });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let r; (r = parseResp(buffer)); ) { buffer = buffer.subarray(r[1]); onReply(r[0]); }
    });
    socket.on('error', (e) => console.warn('redis:', e.message));
    socket.on('close', () => { ready = false; buffer = Buffer.alloc(0); if (!closed) setTimeout(open, 2000).unref(); });
  };
  open();
  return {
    send: (args) => { if (ready) socket.write(encode(args)); return ready; },
    close: () => { closed = true; socket.destroy(); },
  };
}

export function createRedisBus(url, channel, onMessage) {
  const sub = connection(url, (r) => { if (Array.isArray(r) && r[0] === 'message') onMessage(r[2]); },
    () => sub.send(['SUBSCRIBE', channel]));
  const pub = connection(url, (r) => { if (r instanceof Error) console.warn('redis:', r.message); });
  return {
    publish: (message) => pub.send(['PUBLISH', channel, message]),
    close: () => { sub.close(); pub.close(); },
  };
}
