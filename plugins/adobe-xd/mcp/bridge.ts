import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { serveMcp } from './server.ts';

export async function startMcpBridge(home: string, directory = join(homedir(), '.orca-adobe-xd-mcp')) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
    throw Error('The Adobe XD MCP bridge directory must be private to the current user.');
  }

  const key = randomBytes(32).toString('hex');
  const proof = (side: 'client' | 'server') => createHmac('sha256', key).update(`adobe-xd-mcp-${side}`).digest('hex') + '\n';
  const header = Buffer.from(proof('client'));
  const reply = proof('server');
  const sockets = new Set<Socket>();
  const listener = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    let pending = Buffer.alloc(0);
    function authenticate(chunk: Buffer) {
      const data = Buffer.concat([pending, chunk]);
      if (data.length < header.length) {
        pending = data;
        return;
      }
      if (!timingSafeEqual(data.subarray(0, header.length), header)) {
        socket.destroy();
        return;
      }
      socket.setTimeout(0);
      socket.pause();
      socket.off('data', authenticate);
      socket.unshift(data.subarray(header.length));
      void serveMcp(home, socket, socket).then(server => {
        if (socket.destroyed) return server.close();
        socket.once('close', () => { void server.close().catch(() => {}); });
        socket.write(reply);
        socket.resume();
      }).catch(() => socket.destroy());
    }
    socket.on('data', authenticate);
  });
  const close = () => new Promise<void>(resolve => {
    listener.close(() => resolve());
    for (const socket of sockets) socket.destroy();
  });
  await new Promise<void>((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  // The stable locator is published atomically; each worker retires only its own descriptor.
  const name = `bridge-${randomBytes(16).toString('hex')}.json`;
  const descriptor = join(directory, name);
  const temporary = descriptor + '.tmp';
  try {
    const address = listener.address();
    if (!address || typeof address === 'string') throw Error('Adobe XD MCP bridge has no port.');
    await writeFile(descriptor, JSON.stringify({ port: address.port, key }), { mode: 0o600, flag: 'wx' });
    await writeFile(temporary, name, { mode: 0o600, flag: 'wx' });
    await rename(temporary, join(directory, 'bridge.json'));
  } catch (error) {
    await close();
    await rm(temporary, { force: true }).catch(() => {});
    await rm(descriptor, { force: true }).catch(() => {});
    throw error;
  }
  return async () => {
    try { await rm(descriptor, { force: true }); }
    finally { await close(); }
  };
}
