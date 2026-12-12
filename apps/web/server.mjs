import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { isMarketingView, openMarketingWeb } from '@nampham1106/thrd/marketing';
import next from 'next';

const dev = process.argv.includes('--dev');
const dir = fileURLToPath(new URL('.', import.meta.url));
const app = next({ dev, dir });
async function start() {
  await app.prepare();
  const { host, port, origin, handle } = openMarketingWeb(process.env);
  const render = app.getRequestHandler();

  const server = createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', origin);
    } catch {
      handle(req, res);
      return;
    }
    const { pathname } = url;
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (url.origin !== origin || !read) {
      handle(req, res);
      return;
    }
    if (isMarketingView(pathname)) {
      // Only Next's own scripts may run; the legacy routes keep their script-free policy.
      const nonce = randomBytes(16).toString('base64');
      const policy = [
        "default-src 'none'",
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        "form-action 'self'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join('; ');
      req.headers['content-security-policy'] = policy;
      res.setHeader('Content-Security-Policy', policy);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
    } else if (!pathname.startsWith('/_next/static/') && !(dev && pathname.startsWith('/_next/'))) {
      handle(req, res);
      return;
    }
    void render(req, res).catch((error) => {
      console.error(
        'Workspace rendering failed:',
        error instanceof Error ? error.name : typeof error
      );
      if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Không thể hiển thị trang.');
    });
  });
  if (dev) server.on('upgrade', app.getUpgradeHandler());
  server.listen(port, host);
  await once(server, 'listening');
  console.log(`Marketing workspace available at ${origin}`);
}

try {
  await start();
} catch (error) {
  process.exitCode = 1;
  console.error('Could not start the workspace:', error instanceof Error ? error.message : error);
  await app
    .close()
    .catch((closeError) => console.error('Could not close the web runtime:', closeError));
}
