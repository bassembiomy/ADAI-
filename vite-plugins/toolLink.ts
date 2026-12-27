/**
 * Development server only: the tool host of the design link at `POST /sysmlv2-tools`, for loopback clients asking from
 * the same origin only. There is no native dialog here, so every question is answered "yes": whatever runs in a page of
 * this local development server may set up and run design tools. The packaged application asks the user (ipc.cjs).
 */
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { isTrustedKernelRequest } from './sysmlv2Kernel';

const MAX_BYTES = 4 * 1024 * 1024;

export function toolLink(): Plugin {
  return {
    name: 'adia-tool-link',
    apply: 'serve',
    configureServer(server) {
      const root = server.config.root;
      let host: any = null;
      const link = () => {
        if (!host) {
          const load = createRequire(path.join(root, 'package.json'));
          const { createToolLink } = load('./src/toolLink/toolLink.cjs');
          host = createToolLink({
            // Outside the served folder.
            dataDir: path.join(os.homedir(), '.adia-dev', 'tool-link'),
            scriptsDir: path.join(root, 'src', 'toolLink', 'adapters'),
            env: process.env,
            platform: process.platform,
            confirm: async () => true,
            pick: async () => ({ ok: false, code: 'NO_DIALOG', message: 'The development server has no file dialog; type the address of the file' }),
            log: (message: string) => server.config.logger.warn(message),
          });
        }
        return host;
      };
      server.httpServer?.once('close', () => host?.stop());

      server.middlewares.use('/sysmlv2-tools', (req, res) => {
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
          let body: unknown;
          try {
            body = size <= MAX_BYTES ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
          } catch {
            body = null;
          }
          link().request(body).then((result: unknown) => reply(200, result));
        });
      });
    },
  };
}
