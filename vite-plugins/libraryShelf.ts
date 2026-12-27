/**
 * Development server only: the library shelf at `POST /sysmlv2-libraries`, for loopback clients asking from the same
 * origin only. There is no native dialog here, so the folder is given as a path.
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { isTrustedKernelRequest } from './sysmlv2Kernel';

/** An archive of 32 MB as base64, or its texts as JSON. */
const MAX_BYTES = 70 * 1024 * 1024;

export function libraryShelf(): Plugin {
  return {
    name: 'adia-library-shelf',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root;
      let host: any = null;
      const shelf = () => {
        if (!host) {
          const load = createRequire(path.join(root, 'package.json'));
          const { createLibraryShelf } = load('./src/libraryShelf/shelf.cjs');
          // Outside the served folder.
          const data = path.join(os.homedir(), '.adia-dev');
          host = createLibraryShelf({ dataDir: data, defaultFolder: path.join(data, 'libraries'), log: (message: string) => server.config.logger.warn(message) });
        }
        return host;
      };

      server.middlewares.use('/sysmlv2-libraries', (req, res) => {
        const reply = (status: number, value: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify(value));
        };
        if (!isTrustedKernelRequest(req)) {
          reply(403, { ok: false, code: 'BAD_REQUEST', message: 'Local same-origin requests only' });
          return;
        }
        if (req.method !== 'POST') {
          reply(405, { ok: false, code: 'BAD_REQUEST', message: 'POST only' });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_BYTES) chunks.push(chunk);
        });
        req.on('end', () => {
          if (size > MAX_BYTES) return reply(200, { ok: false, code: 'TOO_LARGE', message: 'The request is too large' });
          let body: unknown;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            body = null;
          }
          shelf().request(body).then((result: unknown) => reply(200, result));
        });
      });
    },
  };
}
