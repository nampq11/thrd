import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const execFile = promisify(execFileCallback);
const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
const tsx = createRequire(import.meta.url).resolve('tsx');
const launchArgs = ['--import', tsx, entry];

let home: string;
let workspace: string;
let env: Record<string, string>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'threads-mcp-cli-'));
  workspace = join(home, 'workspace');
  await mkdir(workspace);
  env = { HOME: home, USERPROFILE: home };
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function run(...args: string[]) {
  return execFile(process.execPath, [...launchArgs, ...args], {
    env,
    cwd: workspace,
    timeout: 4000,
  });
}

async function writeSettings(contents: string, base = home) {
  const directory = join(base, '.thrd');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'settings.json'), contents);
}

async function saveOAuthToken(path: string, appId: string, userId = '123'): Promise<Date> {
  const expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ appId, accessToken: 'test-token', userId, expiresAt: expiresAt.getTime() })
  );
  return expiresAt;
}

describe('thrd executable', () => {
  it('shows help and the agent guide without credentials', async () => {
    await expect(run('--help')).resolves.toMatchObject({
      stdout: expect.stringContaining('Usage: thrd [command]'),
      stderr: '',
    });
    await expect(run('skill')).resolves.toMatchObject({
      stdout: expect.stringContaining('posts list'),
      stderr: '',
    });
  });

  it('honors appended help without authenticating or executing the command', async () => {
    await expect(run('posts', 'get', '123', '--help')).resolves.toMatchObject({
      stdout: expect.stringContaining('Usage: thrd posts get <id>'),
      stderr: '',
    });
    await expect(run('auth', 'login', '--help')).resolves.toMatchObject({
      stdout: expect.stringContaining('Usage: thrd auth login'),
      stderr: '',
    });
  });

  it('rejects login without app credentials and tells CLI reads how to authenticate', async () => {
    await expect(run('auth', 'login')).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringMatching(/THREADS_APP_ID.*THREADS_APP_SECRET/),
    });
    Object.assign(env, { THREADS_APP_ID: 'app', THREADS_APP_SECRET: 'secret' });
    await expect(run('profile', '--json')).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining('thrd auth login'),
    });
  });

  it('validates options before authentication or network requests', async () => {
    await expect(run('posts', 'list', '--limit', '101', '--json')).rejects.toMatchObject({
      code: 2,
      stdout: '',
      stderr: expect.stringMatching(/limit:.*100/),
    });
  });

  it.each(['env', 'settings'])('shares a session via %s with MCP', async (source) => {
    const credentialsDir =
      source === 'settings' ? join(home, '.thrd') : join(home, '.threads-mcp', 'app-app');
    const tokenPath = join(credentialsDir, '.threads-token.json');
    if (source === 'settings') {
      await writeSettings(JSON.stringify({ appId: 'app', appSecret: 'secret', tokenPath }));
    } else {
      Object.assign(env, { THREADS_APP_ID: 'app', THREADS_APP_SECRET: 'secret' });
    }
    const expiresAt = await saveOAuthToken(tokenPath, 'app');
    const { stdout, stderr } = await run('auth', 'status', '--json');
    expect(stderr).toBe('');
    expect(JSON.parse(stdout)).toEqual({
      method: 'oauth',
      userId: '123',
      expiresAt: expiresAt.toISOString(),
    });

    const mcp = new Client({ name: 'integration-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: launchArgs,
      env,
      cwd: home,
      stderr: 'pipe',
    });
    try {
      await mcp.connect(transport, { timeout: 3000 });
      const { tools } = await mcp.listTools();
      expect(tools.map((tool) => tool.name)).toContain('threads_get_profile');
    } finally {
      await transport.close();
    }
  });

  it.each([
    ['THREADS_APP_ID', 'env-value'],
    ['THREADS_APP_SECRET', 'file-app'],
  ])(
    'rejects %s alone instead of completing the pair from the file',
    async (partial, tokenAppId) => {
      const tokenPath = join(home, 'oauth.json');
      await writeSettings(
        JSON.stringify({ appId: 'file-app', appSecret: 'file-secret', tokenPath })
      );
      await saveOAuthToken(tokenPath, tokenAppId);
      env[partial] = 'env-value';
      await expect(run('auth', 'status', '--json')).rejects.toMatchObject({
        code: 1,
        stdout: '',
        stderr: expect.stringContaining('Set both THREADS_APP_ID and THREADS_APP_SECRET'),
      });
    }
  );

  it('ranks a complete environment pair above manual credentials and the settings file', async () => {
    await writeSettings(JSON.stringify({ appId: 'file-app', appSecret: 'file-secret' }));
    // A partial pair cannot select OAuth, so complete manual credentials win over the file.
    env.THREADS_APP_ID = 'env-app';
    Object.assign(env, { THREADS_ACCESS_TOKEN: 'manual-token', THREADS_USER_ID: '456' });
    const manual = await run('auth', 'status', '--json');
    expect(JSON.parse(manual.stdout)).toEqual({ method: 'token', userId: '456' });

    env.THREADS_APP_SECRET = 'env-secret';
    const envTokenPath = join(home, 'env-oauth.json');
    env.THREADS_TOKEN_PATH = envTokenPath;
    await saveOAuthToken(envTokenPath, 'env-app', '789');
    await writeSettings('{invalid settings');
    const explicitOAuth = await run('auth', 'status', '--json');
    expect(JSON.parse(explicitOAuth.stdout)).toMatchObject({ method: 'oauth', userId: '789' });
  });

  it.each([
    ['invalid JSON', '{"appSecret":"do-not-print-this'],
    ['invalid fields', '{"appSecret":{"value":"do-not-print-this"}}'],
  ])('reports %s without exposing secrets and keeps help available', async (_, contents) => {
    await writeSettings(contents);
    await expect(run('--help')).resolves.toMatchObject({
      stdout: expect.stringContaining('Usage: thrd [command]'),
    });
    await expect(run('auth', 'status')).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining(join('.thrd', 'settings.json')),
      message: expect.not.stringContaining('do-not-print-this'),
    });
  });

  it('ignores unknown settings keys so older binaries read files from newer releases', async () => {
    const tokenPath = join(home, 'oauth.json');
    await writeSettings(
      JSON.stringify({ appId: 'app', appSecret: 'secret', tokenPath, futureKey: { nested: true } })
    );
    await saveOAuthToken(tokenPath, 'app');
    const { stdout, stderr } = await run('auth', 'status', '--json');
    expect(stderr).toBe('');
    expect(JSON.parse(stdout)).toMatchObject({ method: 'oauth', userId: '123' });
  });

  it('names the expected type for mistyped settings', async () => {
    await writeSettings('{"oauthPort":"48810"}');
    await expect(run('auth', 'status', '--json')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('Check: oauthPort (expected number).'),
    });
  });

  it('explains why incomplete manual credentials block home OAuth', async () => {
    await writeSettings(
      JSON.stringify({ appId: 'app', appSecret: 'secret', tlsCert: join(home, 'cert.pem') })
    );
    env.THREADS_USER_ID = '456';
    for (const command of ['login', 'status']) {
      await expect(run('auth', command)).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining('Unset both to use ~/.thrd/settings.json'),
      });
    }
  });

  it('validates HTTPS callback settings before using the session', async () => {
    await writeSettings(
      JSON.stringify({
        appId: 'app',
        appSecret: 'secret',
        tlsCert: join(home, 'cert.pem'),
      })
    );
    await expect(run('auth', 'status')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('THREADS_TLS_CERT and THREADS_TLS_KEY must be set together'),
    });
  });

  it('does not load settings from the current directory', async () => {
    await writeSettings(JSON.stringify({ appId: 'local-app', appSecret: 'secret' }), workspace);
    await expect(run('auth', 'status')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('THREADS_APP_ID'),
    });
  });

  it('starts marketing MCP without a local Threads session', async () => {
    const mcp = new Client({ name: 'marketing-integration-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...launchArgs, 'marketing', 'mcp'],
      env,
      cwd: workspace,
      stderr: 'pipe',
    });
    try {
      await mcp.connect(transport, { timeout: 3000 });
      const { tools } = await mcp.listTools();
      expect(tools.map((tool) => tool.name)).toContain('marketing_workspace_status');
    } finally {
      await transport.close();
    }
  });
});
