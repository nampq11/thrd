import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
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
    return this.read();
  }

  private async read({ replaceInvalid = false } = {}): Promise<StoredToken | null> {
    let data: string;
    try {
      data = await readFile(this.path, 'utf-8');
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return null;
      throw error;
    }
    let record: z.infer<typeof tokenFile>;
    try {
      record = tokenFile.parse(JSON.parse(data));
    } catch {
      if (replaceInvalid) return null;
      throw new Error(
        'The OAuth token file is invalid or from an older version. Run `threads-mcp auth login`.'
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

  async saveLogin(token: StoredToken): Promise<void> {
    await this.withWriteLock(async () => {
      await this.read({ replaceInvalid: true });
      await this.write(token);
    });
  }

  async saveRefresh(previous: StoredToken, updated: StoredToken): Promise<void> {
    await this.withWriteLock(async () => {
      const current = await this.load();
      // Login or another refresh may have won while the request to Meta was in flight.
      if (
        current?.accessToken === previous.accessToken &&
        current.expiresAt === previous.expiresAt &&
        current.userId === previous.userId
      ) {
        await this.write(updated);
      }
    });
  }

  private async withWriteLock(write: () => Promise<void>): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    const lock = `${this.path}.lock`;
    let handle: Awaited<ReturnType<typeof open>>;
    for (let attempt = 0; ; attempt++) {
      try {
        handle = await open(lock, 'wx', 0o600);
        break;
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error;
        if (attempt >= 20) {
          throw new Error(
            `OAuth token store is locked at ${lock}. Retry, or remove the lock if no process is writing.`
          );
        }
        await sleep(50);
      }
    }
    try {
      await write();
    } finally {
      await handle.close();
      await rm(lock);
    }
  }

  private async write(token: StoredToken): Promise<void> {
    const temp = `${this.path}.${randomBytes(8).toString('hex')}.tmp`;
    // Lock the read/compare/write sequence; rename also keeps lock-free readers safe.
    try {
      await writeFile(temp, JSON.stringify({ appId: this.appId, ...token }), {
        flag: 'wx',
        mode: 0o600,
      });
      await rename(temp, this.path);
    } finally {
      await rm(temp, { force: true });
    }
  }
}
