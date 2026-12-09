import { describe, it, expect, vi, beforeEach, afterEach, afterAll, type Mock } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import * as http from 'http';
import * as https from 'https';
import { AxiosError } from 'axios';
import { OAuthServer, parseOAuthServerConfig } from '../oauth-server';
import { ThreadsOAuth } from '../oauth';
import { TokenStore } from '../token-store';

interface Response {
  statusCode: number;
  body: string;
}

function request(port: number, pathname: string, secure: boolean): Promise<Response> {
  return new Promise((resolve, reject) => {
    const options: https.RequestOptions = {
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'GET',
    };
    if (secure) {
      options.rejectUnauthorized = false;
    }
    const req = (secure ? https : http).request(options, (res) => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

// The callback server starts listening asynchronously inside authenticate()
async function waitForServer(port: number, secure: boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await request(port, '/not-found', secure);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  throw new Error('OAuth callback server never started listening');
}

describe('parseOAuthServerConfig', () => {
  it('defaults to plain HTTP on localhost:48810', () => {
    expect(parseOAuthServerConfig({})).toEqual({
      port: 48810,
      host: 'localhost',
      tls: undefined,
      redirectUri: 'http://localhost:48810/callback',
    });
  });

  it('builds an HTTPS redirect URI when TLS and a host are configured', () => {
    const config = parseOAuthServerConfig({
      THREADS_OAUTH_HOST: 'threads-mcp.test',
      THREADS_TLS_CERT: '/certs/threads-mcp.test.pem',
      THREADS_TLS_KEY: '/certs/threads-mcp.test-key.pem',
    });

    expect(config.tls).toEqual({
      cert: '/certs/threads-mcp.test.pem',
      key: '/certs/threads-mcp.test-key.pem',
    });
    expect(config.redirectUri).toBe('https://threads-mcp.test:48810/callback');
  });

  it('honours an explicit redirect URI and port', () => {
    const config = parseOAuthServerConfig({
      THREADS_REDIRECT_URI: 'https://example.com/auth/',
      THREADS_OAUTH_PORT: '12345',
    });

    expect(config.port).toBe(12345);
    expect(config.redirectUri).toBe('https://example.com/auth/');
  });

  it('rejects a port that is not a valid TCP port', () => {
    expect(() => parseOAuthServerConfig({ THREADS_OAUTH_PORT: 'abc' })).toThrow(
      /THREADS_OAUTH_PORT/
    );
    expect(() => parseOAuthServerConfig({ THREADS_OAUTH_PORT: '70000' })).toThrow(
      /THREADS_OAUTH_PORT/
    );
  });

  it('requires the TLS cert and key to be configured together', () => {
    expect(() => parseOAuthServerConfig({ THREADS_TLS_CERT: '/certs/cert.pem' })).toThrow(
      /THREADS_TLS_CERT and THREADS_TLS_KEY/
    );
    expect(() => parseOAuthServerConfig({ THREADS_TLS_KEY: '/certs/key.pem' })).toThrow(
      /THREADS_TLS_CERT and THREADS_TLS_KEY/
    );
  });
});

describe('OAuthServer', () => {
  let tmpDir: string;
  let certPath: string;
  let keyPath: string;
  let tokenStorePath: string;
  let server: OAuthServer | null = null;
  let openBrowser: Mock<(url: string) => Promise<void>>;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'threads-mcp-oauth-'));
    certPath = path.join(tmpDir, 'threads-mcp.test.pem');
    keyPath = path.join(tmpDir, 'threads-mcp.test-key.pem');
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '2',
        '-subj',
        '/CN=threads-mcp.test',
        '-addext',
        'subjectAltName=DNS:threads-mcp.test',
      ],
      { stdio: 'ignore' }
    );
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(ThreadsOAuth.prototype, 'completeOAuthFlow').mockResolvedValue({
      accessToken: 'long-lived-token',
      userId: '17841405793187218',
      expiresIn: 5184000,
    });
    openBrowser = vi.fn(async () => undefined);
    tokenStorePath = path.join(tmpDir, `token-${Date.now()}-${Math.random()}.json`);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.stop();
    server = null;
  });

  it('serves the OAuth callback over HTTPS and stores the exchanged token', async () => {
    const port = await getFreePort();
    server = new OAuthServer({
      appId: 'app-id',
      appSecret: 'app-secret',
      port,
      host: 'threads-mcp.test',
      tls: { cert: certPath, key: keyPath },
      tokenStorePath,
      openBrowser,
    });

    const auth = server.authenticate();
    await waitForServer(port, true);

    expect(openBrowser).toHaveBeenCalledTimes(1);
    const authUrl = openBrowser.mock.calls[0][0];
    expect(authUrl).toContain(
      `redirect_uri=${encodeURIComponent('https://threads-mcp.test:' + port + '/callback')}`
    );

    const state = new URL(authUrl).searchParams.get('state');
    const invalid = await request(port, '/callback?code=wrong&state=invalid', true);
    expect(invalid.statusCode).toBe(400);
    expect(ThreadsOAuth.prototype.completeOAuthFlow).not.toHaveBeenCalled();

    const response = await request(port, `/callback?code=auth-code&state=${state}`, true);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('Authentication Successful');

    await expect(auth).resolves.toEqual({
      accessToken: 'long-lived-token',
      userId: '17841405793187218',
      expiresAt: expect.any(Number),
    });
    expect(JSON.parse(await fs.readFile(tokenStorePath, 'utf-8'))).toMatchObject({
      accessToken: 'long-lived-token',
      userId: '17841405793187218',
    });
    expect(ThreadsOAuth.prototype.completeOAuthFlow).toHaveBeenCalledWith('auth-code');
  });

  it('rejects authentication when the user denies authorization', async () => {
    const port = await getFreePort();
    server = new OAuthServer({
      appId: 'app-id',
      appSecret: 'app-secret',
      port,
      host: 'threads-mcp.test',
      tls: { cert: certPath, key: keyPath },
      tokenStorePath,
      openBrowser,
    });

    const auth = server.authenticate();
    await waitForServer(port, true);

    const rejection = expect(auth).rejects.toThrow('OAuth error: access_denied');
    const state = new URL(openBrowser.mock.calls[0][0]).searchParams.get('state');
    const response = await request(port, `/callback?error=access_denied&state=${state}`, true);
    expect(response.statusCode).toBe(400);

    await rejection;
    await expect(fs.access(tokenStorePath)).rejects.toThrow();
  });

  it('does not overwrite an invalid token file or open authorization for it', async () => {
    const original = 'not a token file';
    await fs.writeFile(tokenStorePath, original);
    const store = new TokenStore('app-id', tokenStorePath);
    await expect(
      store.saveLogin({ accessToken: 'new-token', userId: '123', expiresAt: Date.now() + 60_000 })
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN_FILE' });
    server = new OAuthServer({ appId: 'app-id', appSecret: 'secret', tokenStorePath, openBrowser });
    await expect(server.authenticate({ reuse: false })).rejects.toMatchObject({
      code: 'INVALID_TOKEN_FILE',
    });
    expect(openBrowser).not.toHaveBeenCalled();
    await expect(fs.readFile(tokenStorePath, 'utf-8')).resolves.toBe(original);
  });

  it('keeps a valid session when Meta supplies a negative login lifetime', async () => {
    const port = await getFreePort();
    const store = new TokenStore('app-id', tokenStorePath);
    const current = { accessToken: 'current-token', userId: '123', expiresAt: Date.now() + 60_000 };
    await store.saveLogin(current);
    vi.mocked(ThreadsOAuth.prototype.completeOAuthFlow).mockResolvedValueOnce({
      accessToken: 'unusable-token',
      userId: '123',
      expiresIn: -5,
    });
    server = new OAuthServer({
      appId: 'app-id',
      appSecret: 'secret',
      tokenStorePath,
      openBrowser,
      port,
    });
    const auth = expect(server.authenticate({ reuse: false })).rejects.toThrow(/expired/);
    await waitForServer(port, false);
    const state = new URL(openBrowser.mock.calls[0][0]).searchParams.get('state');
    expect((await request(port, `/callback?code=auth-code&state=${state}`, false)).statusCode).toBe(
      500
    );
    await auth;
    await expect(store.load()).resolves.toEqual(current);
  });

  it('persists an automatic refresh for the next process without starting a callback', async () => {
    const config = { appId: 'app-id', appSecret: 'app-secret', tokenStorePath, openBrowser };
    await fs.writeFile(
      tokenStorePath,
      JSON.stringify({
        appId: 'app-id',
        accessToken: 'old-token',
        userId: '123',
        expiresAt: Date.now() + 60_000,
      })
    );
    const refresh = vi.spyOn(ThreadsOAuth.prototype, 'refreshLongLivedToken').mockResolvedValue({
      access_token: 'new-token',
      expires_in: 5_184_000,
      token_type: 'bearer',
    });

    const first = await new OAuthServer(config).getTokenManager({ interactive: false });
    const cached = await new OAuthServer(config).getTokenManager({ interactive: false });
    await expect(first.getToken()).resolves.toBe('new-token');
    await expect(cached.getToken()).resolves.toBe('new-token');
    const next = await new OAuthServer(config).getTokenManager({ interactive: false });
    await expect(next.getToken()).resolves.toBe('new-token');

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(openBrowser).not.toHaveBeenCalled();
    if (process.platform !== 'win32') {
      expect((await fs.stat(tokenStorePath)).mode & 0o777).toBe(0o600);
    }
  });

  it('uses the latest token for the same account without switching accounts', async () => {
    const store = new TokenStore('app-id', tokenStorePath);
    const expiresAt = Date.now() + 60 * 24 * 60 * 60 * 1000;
    await store.saveLogin({ accessToken: 'first-token', userId: '123', expiresAt });
    const oauth = new OAuthServer({ appId: 'app-id', appSecret: 'secret', tokenStorePath });
    const running = await oauth.getTokenManager({ interactive: false });
    await expect(running.getToken()).resolves.toBe('first-token');

    await store.saveLogin({ accessToken: 'new-token', userId: '123', expiresAt });
    await expect(running.getToken()).resolves.toBe('new-token');

    await store.saveLogin({ accessToken: 'other-token', userId: '456', expiresAt });
    await expect(running.getToken()).rejects.toThrow(/account changed.*restart MCP/i);
  });

  it('rejects a cached token owned by a different Meta app', async () => {
    await fs.writeFile(
      tokenStorePath,
      JSON.stringify({
        appId: 'other-app',
        accessToken: 'token',
        userId: '123',
        expiresAt: Date.now() + 60_000,
      })
    );
    const oauth = new OAuthServer({ appId: 'app-id', appSecret: 'secret', tokenStorePath });
    await expect(oauth.getTokenManager({ interactive: false })).rejects.toThrow(
      /different Meta app/
    );
    const store = new TokenStore('app-id', tokenStorePath);
    await expect(
      store.saveLogin({ accessToken: 'new-token', userId: '456', expiresAt: Date.now() + 60_000 })
    ).rejects.toThrow(/different Meta app/);
    await expect(new TokenStore('other-app', tokenStorePath).load()).resolves.toMatchObject({
      userId: '123',
    });
  });

  it.each([false, true])(
    'uses the token from a newer login when an earlier refresh finishes (fails: %s)',
    async (refreshFails) => {
      const port = await getFreePort();
      const config = { appId: 'app-id', appSecret: 'secret', tokenStorePath, openBrowser, port };
      await fs.writeFile(
        tokenStorePath,
        JSON.stringify({
          appId: 'app-id',
          accessToken: 'old-token',
          userId: '123',
          expiresAt: Date.now() + 60_000,
        })
      );
      let finishRefresh: () => void = () => undefined;
      let startRefresh: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        startRefresh = resolve;
      });
      const refresh = new Promise<void>((resolve) => {
        finishRefresh = resolve;
      });
      vi.spyOn(ThreadsOAuth.prototype, 'refreshLongLivedToken').mockImplementation(async () => {
        startRefresh();
        await refresh;
        if (refreshFails) throw new AxiosError('Old token was rotated');
        return { access_token: 'refreshed-old-token', expires_in: 5_184_000, token_type: 'bearer' };
      });

      const first = await new OAuthServer(config).getTokenManager({ interactive: false });
      const token = first.getToken();
      vi.mocked(ThreadsOAuth.prototype.completeOAuthFlow).mockResolvedValueOnce({
        accessToken: 'long-lived-token',
        userId: '123',
        expiresIn: 5_184_000,
      });
      server = new OAuthServer(config);
      try {
        await started;
        const login = server.authenticate({ reuse: false });
        await waitForServer(port, false);
        const state = new URL(openBrowser.mock.calls[0][0]).searchParams.get('state');
        const response = await request(port, `/callback?code=auth-code&state=${state}`, false);
        expect(response.statusCode).toBe(200);
        await login;
      } finally {
        finishRefresh();
        await expect(token).resolves.toBe('long-lived-token');
      }

      const next = await new OAuthServer(config).getTokenManager({ interactive: false });
      await expect(next.getToken()).resolves.toBe('long-lived-token');
    }
  );

  it('does not commit a login when the exchange finishes after the callback server stops', async () => {
    const port = await getFreePort();
    server = new OAuthServer({
      appId: 'app-id',
      appSecret: 'secret',
      tokenStorePath,
      openBrowser,
      port,
    });
    let finishExchange: () => void = () => undefined;
    let exchangeStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      exchangeStarted = resolve;
    });
    const exchange = new Promise<void>((resolve) => {
      finishExchange = resolve;
    });
    const saveLogin = vi.spyOn(TokenStore.prototype, 'saveLogin');
    vi.mocked(ThreadsOAuth.prototype.completeOAuthFlow).mockImplementation(async () => {
      exchangeStarted();
      await exchange;
      return { accessToken: 'late-token', userId: '123', expiresIn: 5_184_000 };
    });

    const auth = expect(server.authenticate()).rejects.toThrow('OAuth server stopped');
    await waitForServer(port, false);
    const state = new URL(openBrowser.mock.calls[0][0]).searchParams.get('state');
    const callback = expect(
      request(port, `/callback?code=auth-code&state=${state}`, false)
    ).rejects.toThrow();
    await started;
    try {
      await server.stop();
      await auth;
      await callback;
    } finally {
      finishExchange();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(saveLogin).not.toHaveBeenCalled();
    await expect(fs.access(tokenStorePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('lets an in-progress token commit settle the login before stopping', async () => {
    const port = await getFreePort();
    server = new OAuthServer({
      appId: 'app-id',
      appSecret: 'secret',
      tokenStorePath,
      openBrowser,
      port,
    });
    let finishCommit: () => void = () => undefined;
    let commitStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      commitStarted = resolve;
    });
    const commit = new Promise<void>((resolve) => {
      finishCommit = resolve;
    });
    const saveLogin = TokenStore.prototype.saveLogin;
    vi.spyOn(TokenStore.prototype, 'saveLogin').mockImplementationOnce(async function (
      this: TokenStore,
      token
    ) {
      commitStarted();
      await commit;
      return saveLogin.call(this, token);
    });

    const auth = expect(server.authenticate()).resolves.toMatchObject({
      accessToken: 'long-lived-token',
    });
    await waitForServer(port, false);
    const state = new URL(openBrowser.mock.calls[0][0]).searchParams.get('state');
    const callback = expect(
      request(port, `/callback?code=auth-code&state=${state}`, false)
    ).resolves.toMatchObject({ statusCode: 200 });
    await started;
    const stop = server.stop();
    finishCommit();
    await Promise.all([auth, callback, stop]);
    await expect(new TokenStore('app-id', tokenStorePath).load()).resolves.toMatchObject({
      accessToken: 'long-lived-token',
    });
  });

  it('falls back to plain HTTP and localhost when no TLS is configured', async () => {
    const port = await getFreePort();
    server = new OAuthServer({
      appId: 'app-id',
      appSecret: 'app-secret',
      port,
      tokenStorePath,
      openBrowser,
    });

    const auth = server.authenticate();
    await waitForServer(port, false);

    const authUrl = openBrowser.mock.calls[0][0];
    expect(authUrl).toContain(
      `redirect_uri=${encodeURIComponent(`http://localhost:${port}/callback`)}`
    );

    const response = await request(port, '/other', false);
    expect(response.statusCode).toBe(404);

    const rejection = expect(auth).rejects.toThrow(/stopped/i);
    await server.stop();
    await rejection;
  });
});
