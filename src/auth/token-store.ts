import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { withTokenWriteLock } from './token-lock.js';
import type { StoredToken } from './oauth.js';

const tokenFile = z.object({
  appId: z.string().min(1),
  accessToken: z.string().min(1),
  expiresAt: z.number().int().min(0).max(8.64e15),
  userId: z.string().min(1),
});

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

class TokenStoreError extends Error {
  constructor(
    readonly code: 'INVALID_TOKEN_FILE' | 'OAUTH_ACCOUNT_CHANGED' | 'OAUTH_TOKEN_MISSING',
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
  }
}

export class TokenStore {
  readonly path: string;

  constructor(
    private readonly appId: string,
    location?: string
  ) {
    this.path =
      location ||
      join(homedir(), '.threads-mcp', `app-${encodeURIComponent(appId)}`, '.threads-token.json');
  }

  async load(): Promise<StoredToken | null> {
    let data: string;
    try {
      data = await readFile(this.path, 'utf-8');
    } catch (error) {
      // Only a missing file means there is no saved session. Permissions and I/O failures propagate.
      if (hasCode(error, 'ENOENT')) return null;
      throw error;
    }
    let record: z.infer<typeof tokenFile>;
    try {
      record = tokenFile.parse(JSON.parse(data));
    } catch (error) {
      // JSON syntax and schema errors may include file contents. Report the path, not the data.
      throw new TokenStoreError(
        'INVALID_TOKEN_FILE',
        `Invalid OAuth token file at ${this.path}. Move it aside or set THREADS_TOKEN_PATH to a different file before signing in.`,
        { cause: error }
      );
    }
    if (record.appId !== this.appId) {
      throw new Error(
        'The OAuth token belongs to a different Meta app. Use a separate THREADS_TOKEN_PATH.'
      );
    }
    const { accessToken, expiresAt, userId } = record;
    return { accessToken, expiresAt, userId };
  }

  async loadForUser(userId: string): Promise<StoredToken> {
    const token = await this.load();
    if (!token) {
      throw new TokenStoreError(
        'OAUTH_TOKEN_MISSING',
        'The saved OAuth session is missing. Run `threads-mcp auth login`.'
      );
    }
    if (token.userId !== userId) {
      throw new TokenStoreError(
        'OAUTH_ACCOUNT_CHANGED',
        'The signed-in Threads account changed. Restart MCP or rerun the CLI command.'
      );
    }
    return token;
  }

  async saveLogin(token: StoredToken): Promise<void> {
    await this.withWriteLock(async () => {
      await this.load();
      await this.write(token);
    });
  }

  async saveRefresh(previous: StoredToken, updated: StoredToken): Promise<StoredToken> {
    return this.withWriteLock(async () => {
      const current = await this.loadForUser(previous.userId);
      // Login or another refresh may have won while the request to Meta was in flight.
      if (
        current.accessToken !== previous.accessToken ||
        current.expiresAt !== previous.expiresAt
      ) {
        return current;
      }
      await this.write(updated);
      return updated;
    });
  }

  private async withWriteLock<T>(write: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    return withTokenWriteLock(this.path, write);
  }

  private async write(token: StoredToken): Promise<void> {
    const record = tokenFile.parse({ ...token, appId: this.appId });
    if (record.expiresAt <= Date.now()) throw new Error('Cannot save an expired OAuth token.');
    const temp = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
    // Lock the read/compare/write sequence; rename also keeps lock-free readers safe.
    try {
      await writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      await rename(temp, this.path);
    } finally {
      await rm(temp, { force: true });
    }
  }
}
