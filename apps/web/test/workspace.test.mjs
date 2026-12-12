import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createMarketingApp } from '@nampham1106/thrd/dist/marketing/app.js';
import { MetaThreadsPublisher } from '@nampham1106/thrd/dist/marketing/meta-publisher.js';

function input(html, name) {
  const value = new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1];
  assert.ok(value, `Rendered form is missing ${name}`);
  return value;
}

async function loopbackPort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test(
  'startup fails with a nonzero exit status when the workspace port is occupied',
  { timeout: 15_000 },
  async () => {
    const listener = createServer();
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    const { port } = listener.address();
    const origin = `http://127.0.0.1:${port}`;
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../server.mjs', import.meta.url))],
      {
        env: {
          ...process.env,
          NODE_ENV: 'production',
          THRD_MARKETING_HOST: '127.0.0.1',
          THRD_MARKETING_PORT: String(port),
          THRD_MARKETING_ORIGIN: origin,
          THRD_MARKETING_SETUP_TOKEN: 'workspace-test-setup-key-long-enough',
          THREADS_APP_ID: '',
          THREADS_APP_SECRET: '',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 10_000,
      }
    );
    let log = '';
    child.stderr.on('data', (chunk) => {
      log += chunk;
    });
    try {
      const [status] = await once(child, 'close');
      assert.match(log, /EADDRINUSE/);
      assert.equal(status, 1);
    } finally {
      await new Promise((resolve) => listener.close(resolve));
    }
  }
);

test(
  'the built web app uses the existing session and publication workflow',
  { timeout: 30_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'thrd-next-web-'));
    const port = await loopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const setupToken = 'workspace-test-setup-key-long-enough';
    const server = spawn(process.execPath, ['server.mjs'], {
      cwd: new URL('..', import.meta.url),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        THRD_MARKETING_ORIGIN: origin,
        THRD_MARKETING_PORT: String(port),
        THRD_MARKETING_HOST: '127.0.0.1',
        THRD_MARKETING_DATA_DIR: directory,
        THRD_MARKETING_SETUP_TOKEN: setupToken,
        THREADS_APP_ID: '',
        THREADS_APP_SECRET: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    server.stdout.on('data', (chunk) => {
      log += chunk;
    });
    server.stderr.on('data', (chunk) => {
      log += chunk;
    });
    const closed = once(server, 'close');
    let cookie = '';
    function request(path, fields, overrides = {}) {
      return fetch(`${origin}${path}`, {
        method: fields ? 'POST' : 'GET',
        redirect: 'manual',
        headers: {
          Cookie: cookie,
          ...(fields && { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' }),
          ...overrides,
        },
        body: fields && new URLSearchParams(fields),
        signal: AbortSignal.timeout(5000),
      });
    }

    try {
      for (
        let attempt = 0;
        attempt < 100 && !log.includes(`available at ${origin}`);
        attempt += 1
      ) {
        if (server.exitCode !== null) break;
        await delay(100);
      }
      assert.match(log, /Marketing workspace available/);
      const login = await request('/');
      assert.equal(login.status, 200);
      const landing = await login.text();
      assert.match(landing, /Khóa chủ sở hữu/);
      const css = /href="(\/_next\/static\/[^\"]+\.css)"/.exec(landing)?.[1];
      assert.ok(css);
      const stylesheet = await request(css);
      assert.equal(stylesheet.status, 200);
      assert.match(stylesheet.headers.get('content-type'), /text\/css/);
      await stylesheet.body?.cancel();

      const setup = await request('/setup', {
        setupToken,
        name: 'Studio Mây',
        timeZone: 'Asia/Ho_Chi_Minh',
      });
      assert.equal(setup.status, 200);
      cookie = setup.headers.get('set-cookie').split(';')[0];
      const setupHtml = await setup.text();
      const csrf = input(setupHtml, 'csrf');
      const [, base, workspaceId] = /href="(\/workspaces\/([\w-]+))"/.exec(setupHtml);

      // Only Meta OAuth is replaced: the web app and fixture use the same live store.
      const fixture = createMarketingApp({
        directory,
        setupToken,
        publisher: new MetaThreadsPublisher(),
        oauth: {
          authorizationUrl: (state) => `https://threads.example/authorize?state=${state}`,
          complete: async () => ({
            username: 'studio_may',
            threadsUserId: '42',
            accessToken: 'fixture-meta-token',
            expiresIn: 86_400,
          }),
        },
      });
      const actor = await fixture.accounts.authenticate(cookie.split('=')[1]);
      assert.equal(actor?.channel, 'web');
      const authorization = await fixture.accounts.beginConnection(actor, workspaceId);
      const state = new URL(authorization).searchParams.get('state');
      const account = await fixture.accounts.completeConnection(actor, state, 'fixture');
      const draftsPath = `${base}/accounts/${account.accountId}/drafts`;
      assert.equal((await request(base, { csrf, name: 'Ra mắt' })).status, 303);
      const campaign = (await fixture.drafts.listCampaigns(actor.actorId, { workspaceId }))
        .campaigns[0];

      const overview = await request(base);
      assert.equal(overview.status, 200);
      assert.match(overview.headers.get('cache-control'), /no-store/);
      assert.match(await overview.text(), /@studio_may/);
      assert.equal(
        (await request(draftsPath, undefined, { Cookie: '' })).headers.get('location'),
        '/'
      );
      assert.equal((await request(`${base}/today`)).status, 200);
      const listing = await (await request(draftsPath)).text();
      const create = {
        csrf: input(listing, 'csrf'),
        intent: 'create',
        campaignId: campaign.campaignId,
        idempotencyKey: input(listing, 'idempotencyKey'),
        objective: 'Bài thử',
        text: 'Mây & mưa',
        callToAction: 'Kể một điều mới',
        mediaType: 'image',
        mediaUrl: 'https://studio.example/cover.png',
      };
      assert.equal(
        (await request(draftsPath, create, { Origin: 'https://different.example' })).status,
        403
      );
      const created = await request(draftsPath, create);
      assert.equal(created.status, 303);
      const path = created.headers.get('location');
      const review = await request(path);
      assert.equal(review.status, 200);
      const nonce = /'nonce-([^']+)'/.exec(review.headers.get('content-security-policy'))?.[1];
      assert.ok(nonce);
      const preview = (await review.text()).replaceAll('<!-- -->', '');
      assert.ok(preview.includes(`nonce="${nonce}"`));
      for (const content of [
        'Xem trước · Phiên bản 1',
        'Mây &amp; mưa',
        'Kể một điều mới',
        'Xem ảnh đính kèm',
      ]) {
        assert.ok(preview.includes(content), `Preview is missing ${content}`);
      }
      assert.ok(!preview.includes('fixture-meta-token'));
      const revision = input(preview, 'expectedRevision');
      const approve = {
        csrf,
        intent: 'approve',
        expectedRevision: revision,
        idempotencyKey: input(preview, 'idempotencyKey'),
      };
      assert.equal((await request(path, { ...approve, csrf: 'invalid' })).status, 403);
      assert.equal((await request(path, approve)).status, 303);
      assert.equal(
        (await request(path, { ...approve, idempotencyKey: 'stale-revision' })).status,
        409
      );
      const approved = (await (await request(path)).text()).replaceAll('<!-- -->', '');
      assert.match(approved, /Giờ đăng \(Asia\/Ho_Chi_Minh\)/);
      assert.equal(
        (
          await request(path, {
            csrf,
            intent: 'schedule',
            expectedRevision: input(approved, 'expectedRevision'),
            idempotencyKey: input(approved, 'idempotencyKey'),
            publishAt: '2099-12-12T19:00',
          })
        ).status,
        303
      );
      const scheduled = await fixture.drafts.get(actor.actorId, {
        workspaceId,
        accountId: account.accountId,
        draftId: path.split('/').at(-1),
      });
      assert.equal(scheduled.draft.status, 'scheduled');
    } catch (error) {
      t.diagnostic(`Server log:\n${log}`);
      throw error;
    } finally {
      server.kill();
      await closed;
      await rm(directory, { recursive: true, force: true });
    }
  }
);
