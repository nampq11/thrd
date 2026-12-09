import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

function hasCode(error: unknown, ...codes: string[]): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.includes(error.code)
  );
}

async function readOwner(lock: string): Promise<string | undefined | null> {
  try {
    const [owner, ...unexpected] = await readdir(lock);
    if (unexpected.length || (owner && !/^[a-f0-9]{16}-[1-9]\d*-[a-f0-9]{32}$/.test(owner))) {
      throw new Error(`Unexpected OAuth lock contents at ${lock}.`);
    }
    return owner;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return null; // The other writer released its lock.
    if (hasCode(error, 'ENOTDIR')) {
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
    if (hasCode(error, 'ESRCH')) return true;
    if (hasCode(error, 'EPERM')) return false; // The process exists but belongs to another user.
    throw error;
  }
}

async function release(lock: string, owner?: string): Promise<void> {
  if (owner) {
    try {
      await unlink(join(lock, owner));
    } catch (error) {
      // Another reclaimer may already have removed this exact dead-owner marker.
      if (!hasCode(error, 'ENOENT')) throw error;
    }
  }
  try {
    await rmdir(lock);
  } catch (error) {
    // Never remove a replacement directory: it already contains its live owner's marker.
    if (!hasCode(error, 'ENOENT', 'ENOTEMPTY', 'EEXIST')) throw error;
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
    for (let attempt = 0; attempt <= 20; attempt++) {
      try {
        // Acquire by moving a nonempty directory into place. No contender can replace a nonempty lock.
        await rename(candidate, lock);
      } catch (error) {
        const existingDirectory = hasCode(error, 'ENOTEMPTY', 'EEXIST', 'ENOTDIR');
        const windowsRenameDenied =
          process.platform === 'win32' && hasCode(error, 'EPERM', 'EACCES');
        if (!existingDirectory && !windowsRenameDenied) throw error;
        const current = await readOwner(lock);
        // The owner can disappear between a denied Windows rename and the directory read.
        if (current === null && windowsRenameDenied && attempt === 20) throw error;
        if (current === undefined) {
          // Windows may refuse to rename over an empty directory left during release.
          await release(lock);
        } else if (current !== null) {
          const [ownerHost, pid] = current.split('-');
          if (ownerHost === host && processIsGone(Number(pid))) await release(lock, current);
        }
        if (attempt < 20) await sleep(50);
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
