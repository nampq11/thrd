import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { withTokenWriteLock } from '../auth/token-lock.js';

export interface StoreSection<T> {
  read(): Promise<T>;
  transact<R>(change: (state: T) => R | Promise<R>): Promise<R>;
}

export class MarketingStore {
  readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  section<T extends object>(name: string, initial: () => T): StoreSection<T> {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Invalid marketing store section.');
    const path = join(this.directory, `${name}.json`);
    const read = async (): Promise<T> => {
      try {
        return JSON.parse(await readFile(path, 'utf8')) as T;
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return initial();
        throw error;
      }
    };

    return {
      read,
      transact: async (change) => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        return withTokenWriteLock(path, async () => {
          const state = await read();
          const result = await change(state);
          const temporary = `${path}.${randomUUID()}.tmp`;
          try {
            const file = await open(temporary, 'wx', 0o600);
            try {
              await file.writeFile(JSON.stringify(state));
              await file.sync();
            } finally {
              await file.close();
            }
            await rename(temporary, path);
          } finally {
            await rm(temporary, { force: true });
          }
          return result;
        });
      },
    };
  }
}
