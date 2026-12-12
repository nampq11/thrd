import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createMarketingOAuth } from './accounts.js';
import { createMarketingApp } from './app.js';
import { MetaThreadsPublisher } from './meta-publisher.js';
import { createMarketingServer } from './web.js';

function publicOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Set THRD_MARKETING_ORIGIN to the public HTTPS origin.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('THRD_MARKETING_ORIGIN must be an HTTPS origin or a loopback HTTP origin.');
  }
  return url.origin;
}

export async function runMarketingRuntime(
  command: 'serve' | 'worker',
  once = false,
  env: NodeJS.ProcessEnv = process.env
) {
  if (command === 'worker') {
    const app = createMarketingApp({
      directory: env.THRD_MARKETING_DATA_DIR || join(homedir(), '.thrd-marketing'),
      publisher: new MetaThreadsPublisher(),
      setupToken: randomUUID(),
      workerToken: env.THRD_MARKETING_WORKER_TOKEN,
    });
    if (once) {
      const processed = await app.runWorker();
      console.log(`Processed ${processed} scheduled job(s).`);
      return;
    }
    const shutdown = new AbortController();
    const stop = () => shutdown.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      while (!shutdown.signal.aborted) {
        await app.runWorker();
        if (!shutdown.signal.aborted) await delay(5_000, undefined, { signal: shutdown.signal });
      }
    } catch (error) {
      if (!shutdown.signal.aborted || !(error instanceof Error) || error.name !== 'AbortError')
        throw error;
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
    return;
  }

  const { app, origin, host, port } = configureMarketingWeb(env);
  const server = createMarketingServer(app, origin);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log(`Marketing workspace available at ${origin}`);
}

export function configureMarketingWeb(env: NodeJS.ProcessEnv) {
  const port = Number(env.THRD_MARKETING_PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error('THRD_MARKETING_PORT must be a valid TCP port.');
  const origin = publicOrigin(env.THRD_MARKETING_ORIGIN || `http://127.0.0.1:${port}`);
  const appId = env.THREADS_APP_ID;
  const appSecret = env.THREADS_APP_SECRET;
  if (Boolean(appId) !== Boolean(appSecret))
    throw new Error('Set both THREADS_APP_ID and THREADS_APP_SECRET to enable OAuth.');
  const oauth =
    appId && appSecret
      ? createMarketingOAuth(
          { appId, appSecret, redirectUri: `${origin}/oauth/threads/callback` },
          {
            includeReplyScopes: env.THRD_MARKETING_REPLY_SCOPES === 'true',
            includeMentionScope: env.THRD_MARKETING_MENTION_SCOPE === 'true',
            includeInsightsScope: env.THRD_MARKETING_INSIGHTS_SCOPE === 'true',
          }
        )
      : undefined;
  const app = createMarketingApp({
    directory: env.THRD_MARKETING_DATA_DIR || join(homedir(), '.thrd-marketing'),
    publisher: new MetaThreadsPublisher(),
    setupToken: env.THRD_MARKETING_SETUP_TOKEN || '',
    oauth,
    enableThreadMetrics: env.THRD_MARKETING_INSIGHTS_SCOPE === 'true',
  });
  const host = env.THRD_MARKETING_HOST || '127.0.0.1';
  return { app, host, port, origin };
}
