import { execFile as execFileCallback } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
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
  await writeFile(join(directory, 'settings.json'), contents, { mode: 0o600 });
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

  async function withMarketingMcp(check: (client: Client) => Promise<void>) {
    const mcp = new Client({ name: 'marketing-integration-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...launchArgs, 'marketing', 'mcp'],
      env,
      cwd: workspace,
      stderr: 'pipe',
    });
    let stderr = '';
    transport.stderr?.on('data', (chunk) => (stderr += chunk));
    try {
      await mcp.connect(transport, { timeout: 3000 });
      await check(mcp);
    } finally {
      await transport.close();
      expect(stderr).not.toContain('do-not-print');
    }
  }

  it('starts marketing MCP without a local Threads session', async () => {
    await withMarketingMcp(async (mcp) => {
      const { tools } = await mcp.listTools();
      expect(tools.map((tool) => tool.name)).toContain('marketing_workspace_status');
    });
  });

  describe('marketing workspace settings', () => {
    const token = 'do-not-print-file-token';
    const statusTool = { name: 'marketing_workspace_status', arguments: {} };
    const requests: (string | undefined)[] = [];
    let server: ReturnType<typeof createServer>;
    let url: string;

    beforeEach(async () => {
      requests.length = 0;
      server = createServer((request, response) => {
        requests.push(request.headers.authorization);
        response.end(JSON.stringify({ ok: true }));
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test port');
      url = `http://127.0.0.1:${address.port}`;
    });

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it.each(['settings', 'env over settings', 'env over invalid JSON'])(
      'uses %s for CLI and MCP',
      async (source) => {
        await writeSettings(
          source === 'env over invalid JSON'
            ? '{"marketing": "do-not-print-invalid'
            : JSON.stringify({
                appId: 'app',
                appSecret: 'do-not-print-oauth',
                marketing: { url: source === 'settings' ? url : 'http://127.0.0.1:1', token },
              })
        );
        if (source !== 'settings') {
          env.THRD_MARKETING_URL = url;
          env.THRD_MARKETING_TOKEN = 'do-not-print-env-token';
        }
        const { stdout, stderr } = await run('marketing', 'workspace.status', '--json');
        expect(stderr).toBe('');
        expect(JSON.parse(stdout)).toEqual({ ok: true });
        await withMarketingMcp(async (mcp) => {
          const result = await mcp.callTool(statusTool);
          expect(result.structuredContent).toEqual({ ok: true });
          expect(JSON.stringify(result)).not.toContain('do-not-print');
        });
        expect(requests).toEqual(Array(2).fill(`Bearer ${env.THRD_MARKETING_TOKEN ?? token}`));
      }
    );

    async function expectConfigError(message: RegExp) {
      const cli = run('marketing', 'workspace.status', '--json');
      await expect(cli).rejects.toMatchObject({
        code: 1,
        stdout: '',
        stderr: expect.stringMatching(message),
      });
      await expect(cli).rejects.toMatchObject({
        stderr: expect.not.stringContaining('do-not-print'),
      });
      await withMarketingMcp(async (mcp) => {
        const call = mcp.callTool(statusTool);
        await expect(call).rejects.toThrow(message);
        await expect(call).rejects.not.toThrow(/do-not-print/);
      });
      expect(requests).toEqual([]);
    }

    it.each(['URL', 'TOKEN'])('never pairs an env %s with a saved credential', async (field) => {
      await writeSettings(JSON.stringify({ marketing: { url, token } }));
      env[`THRD_MARKETING_${field}`] = field === 'URL' ? url : 'do-not-print-env-token';
      await expectConfigError(/THRD_MARKETING_URL.*THRD_MARKETING_TOKEN/);
    });

    it.each([
      ['missing file', undefined, /THRD_MARKETING_TOKEN/],
      ['malformed JSON', '{"marketing":"do-not-print-invalid', /Invalid JSON/],
    ] as const)('reports %s without printing secrets', async (_, file, message) => {
      if (file !== undefined) await writeSettings(file);
      await expectConfigError(message);
    });

    it('rejects a non-string token without printing it', async () => {
      await writeSettings(JSON.stringify({ marketing: { url, token: [token] } }));
      await expectConfigError(/marketing\.token/);
    });

    it('rejects a saved URL with a path without forwarding its token', async () => {
      await writeSettings(
        JSON.stringify({ marketing: { url: `${url}/do-not-print-path`, token } })
      );
      await expectConfigError(/marketing\.url/);
    });

    it.skipIf(process.platform === 'win32')('rejects group-readable credentials', async () => {
      await writeSettings(JSON.stringify({ marketing: { url, token } }));
      await chmod(join(home, '.thrd', 'settings.json'), 0o640);
      await expectConfigError(/chmod 600/);
    });
  });
});
