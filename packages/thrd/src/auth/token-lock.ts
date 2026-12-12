import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_LOCK_ATTEMPTS = 20;
const LOCK_RETRY_DELAY_MS = 50;
const OWNER_PATTERN = /^([a-f0-9]{16})-([1-9]\d*)-[a-f0-9]{32}$/;

type LockState =
  | { kind: 'missing' }
  | { kind: 'empty' }
  | { kind: 'held'; owner: string; host: string; pid: number };

export function hasErrorCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  );
}

async function readLockState(lock: string): Promise<LockState> {
  try {
    const [owner, ...unexpected] = await readdir(lock);
    if (unexpected.length) {
      throw new Error(`Unexpected OAuth lock contents at ${lock}.`);
    }
    if (!owner) return { kind: 'empty' };
    const match = OWNER_PATTERN.exec(owner);
    if (!match) throw new Error(`Unexpected OAuth lock contents at ${lock}.`);
    return { kind: 'held', owner, host: match[1], pid: Number(match[2]) };
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return { kind: 'missing' }; // The other writer released its lock.
    if (hasErrorCode(error, 'ENOTDIR')) {
      throw new Error(
        `Unrecognized OAuth lock at ${lock}. Remove it only after stopping all CLI and MCP processes using this store.`,
        { cause: error }
      );
    }
    throw error;
  }
}

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (hasErrorCode(error, 'ESRCH')) return true;
    if (hasErrorCode(error, 'EPERM')) return false; // The process exists but belongs to another user.
    throw error;
  }
}

async function release(lock: string, owner?: string): Promise<void> {
  if (owner) {
    try {
      await unlink(join(lock, owner));
    } catch (error) {
      // Another reclaimer may already have removed this exact dead-owner marker.
      if (!hasErrorCode(error, 'ENOENT')) throw error;
    }
  }
  try {
    await rmdir(lock);
  } catch (error) {
    // Never remove a replacement directory: it already contains its live owner's marker.
    if (!hasErrorCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST')) throw error;
  }
}

export async function withTokenWriteLock<T>(
  tokenPath: string,
  write: () => Promise<T>
): Promise<T> {
  const lock = `${tokenPath}.lock`;
  const candidate = await mkdtemp(`${lock}.pending-`);
  const host = createHash('sha256').update(hostname()).digest('hex').slice(0, 16);
  const owner = `${host}-${process.pid}-${randomBytes(16).toString('hex')}`;
  try {
    await writeFile(join(candidate, owner), '', { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; attempt <= MAX_LOCK_ATTEMPTS; attempt++) {
      try {
        // Acquire by moving a nonempty directory into place. No contender can replace a nonempty lock.
        await rename(candidate, lock);
      } catch (error) {
        const existingDirectory = hasErrorCode(error, 'ENOTEMPTY', 'EEXIST', 'ENOTDIR');
        const windowsRenameDenied =
          process.platform === 'win32' && hasErrorCode(error, 'EPERM', 'EACCES');
        if (!existingDirectory && !windowsRenameDenied) throw error;
        const current = await readLockState(lock);
        // The owner can disappear between a denied Windows rename and the directory read.
        if (current.kind === 'missing' && windowsRenameDenied && attempt === MAX_LOCK_ATTEMPTS) {
          throw error;
        }
        if (current.kind === 'empty') {
          // Windows may refuse to rename over an empty directory left during release.
          await release(lock);
        } else if (current.kind === 'held' && current.host === host && processIsGone(current.pid)) {
          await release(lock, current.owner);
        }
        if (attempt < MAX_LOCK_ATTEMPTS) await sleep(LOCK_RETRY_DELAY_MS);
        continue;
      }

      try {
        return await write();
      } finally {
        await release(lock, owner);
      }
    }
    throw new Error(
      `OAuth token store is locked at ${lock}. Retry, or remove the lock after stopping all CLI and MCP processes using this store.`
    );
  } finally {
    // After acquisition, candidate no longer exists. Before acquisition, it is private to this attempt.
    await rm(candidate, { recursive: true, force: true });
  }
}
