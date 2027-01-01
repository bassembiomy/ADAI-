/**
 * Development server only: opens generated code for review in Visual Studio Code at `POST /code-review`, for loopback
 * clients asking from the same origin only. The desktop application does it in its main process (src/codeReview/ipc.cjs).
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { isTrustedKernelRequest } from './sysmlv2Kernel';

const MAX_BYTES = 160 * 1024 * 1024;

export function codeReview(): Plugin {
  return {
    name: 'adia-code-review',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root;
      let host: any = null;
      const review = () => {
        if (!host) {
          const load = createRequire(path.join(root, 'package.json'));
          const { createCodeReview } = load('./src/codeReview/host.cjs');
          const dataDir = path.join(os.homedir(), '.adia-dev');
          host = createCodeReview({ folder: path.join(dataDir, 'Code Review'), dataDir });
        }
        return host;
      };

      server.middlewares.use('/code-review', (req, res) => {
        const reply = (status: number, value: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.end(JSON.stringify(value));
        };
        if (!isTrustedKernelRequest(req)) {
          reply(403, { ok: false, code: 'BAD_REQUEST', message: 'Open ADIA at http://localhost on the computer that runs the development server to review code.' });
          return;
        }
        // JSON only: a form of another page cannot send it.
        if (req.method !== 'POST' || !/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
          reply(405, { ok: false, code: 'BAD_REQUEST', message: 'POST of JSON only' });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_BYTES) chunks.push(chunk);
        });
        req.on('end', () => {
          if (size > MAX_BYTES) return reply(200, { ok: false, code: 'BAD_REQUEST', message: 'The package is too large' });
          let body: unknown;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            body = null;
          }
          review().request(body).then((result: unknown) => reply(200, result));
        });
      });
    },
  };
}
