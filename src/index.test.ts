import { execFile as execFileCallback } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('shares a cached OAuth session with MCP started from another directory', async () => {
    Object.assign(env, { THREADS_APP_ID: 'app', THREADS_APP_SECRET: 'secret' });
    const credentialsDir = join(home, '.threads-mcp', 'app-app');
    const expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    await mkdir(credentialsDir, { recursive: true });
    await writeFile(
      join(credentialsDir, '.threads-token.json'),
      JSON.stringify({
        appId: 'app',
        accessToken: 'test-token',
        userId: '123',
        expiresAt: expiresAt.getTime(),
      })
    );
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
