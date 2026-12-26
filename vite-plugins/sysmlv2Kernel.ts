/**
 * Development server only: starts the SysML v2 kernel on first use and proxies `/sysmlv2-kernel/*` to it.
 * The server listens on all interfaces, so only loopback clients asking from the same origin are served.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Plugin } from 'vite';

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function isTrustedKernelRequest(req: Pick<IncomingMessage, 'headers' | 'socket'>): boolean {
  if (!LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? '')) return false;
  const host = req.headers.host ?? '';
  // A foreign name that resolves to this machine (DNS rebinding) is refused.
  if (!LOOPBACK_HOSTS.has(host.replace(/:\d+$/, ''))) return false;
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return false;
  const origin = req.headers.origin;
  return origin === undefined || origin === `http://${host}` || origin === `https://${host}`;
}

export function sysmlv2Kernel(): Plugin {
  return {
    name: 'adia-sysmlv2-kernel',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root;
      let host: any = null;
      const kernel = () => {
        if (!host) {
          const load = createRequire(path.join(root, 'package.json'));
          const { createKernelHost } = load('./src/sysmlv2Kernel/kernelProcess.cjs');
          host = createKernelHost({ appRoot: root, dataDir: path.join(root, 'sysmlv2-kernel', 'build', 'dev-data'), log: (m: string) => server.config.logger.warn(m) });
        }
        return host;
      };
      server.httpServer?.once('close', () => host?.stop());

      server.middlewares.use('/sysmlv2-kernel', (req, res) => {
        const reply = (status: number, value: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.setHeader('x-adia-kernel', '1');
          res.end(JSON.stringify(value));
        };
        if (!isTrustedKernelRequest(req)) {
          reply(403, { status: 403, body: { error: { code: 'FORBIDDEN', message: 'Local same-origin requests only' } } });
          return;
        }
        if (req.method === 'GET' && (req.url === '/status' || req.url === '/status?retry')) {
          reply(200, { status: 200, body: kernel().status({ retry: req.url.endsWith('?retry') }) });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= 32 * 1024 * 1024) chunks.push(chunk);
        });
        req.on('end', () => {
          if (size > 32 * 1024 * 1024) {
            reply(200, { status: 413, body: { error: { code: 'TOO_LARGE', message: 'The request is larger than 32 MB' } } });
            return;
          }
          let body: unknown;
          try {
            body = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
          } catch {
            reply(200, { status: 400, body: { error: { code: 'BAD_REQUEST', message: 'The body is not JSON' } } });
            return;
          }
          kernel().request({ method: req.method, path: req.url, body })
            .then((result: unknown) => reply(200, result))
            .catch((error: Error) => reply(200, { status: 0, body: null, unavailable: { reason: 'crashed', message: error.message } }));
        });
      });
    },
  };
}
