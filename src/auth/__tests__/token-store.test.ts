import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { TokenStore } from '../token-store.js';

it('protects a live writer and lets competing writers recover after it dies', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'threads-token-lock-'));
  const path = join(workspace, 'token.json');
  const tsx = createRequire(import.meta.url).resolve('tsx');
  const lockModule = new URL('../token-lock.ts', import.meta.url);
  const child = spawn(
    process.execPath,
    [
      '--import',
      tsx,
      '--input-type=module',
      '-e',
      `import { withTokenWriteLock } from ${JSON.stringify(lockModule.href)};
    await withTokenWriteLock(process.argv[1], async () => {
      console.log('locked');
      await new Promise(() => setInterval(() => {}, 60_000));
    });`,
      path,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] }
  );
  const exited = once(child, 'exit');
  try {
    await expect(
      Promise.race([
        once(child.stdout, 'data').then(([data]) => String(data).trim()),
        exited.then(([code]) => {
          throw new Error(`Lock holder exited early: ${code}`);
        }),
      ])
    ).resolves.toBe('locked');
    const store = new TokenStore('app-id', path);
    const token = { accessToken: 'test-token', userId: '123', expiresAt: Date.now() + 60_000 };
    await expect(store.saveLogin(token)).rejects.toThrow(/OAuth token store is locked/);
    await expect(store.load()).resolves.toBeNull();

    child.kill('SIGKILL');
    await exited;
    const other = new TokenStore('app-id', path);
    await Promise.all([store.saveLogin(token), other.saveLogin(token)]);
    await expect(store.load()).resolves.toEqual(token);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    await rm(workspace, { recursive: true, force: true });
  }
});
