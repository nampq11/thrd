import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { hasErrorCode } from '../auth/token-lock.js';

const settingsFile = '~/.thrd/settings.json';
const setup = `Set both THRD_MARKETING_URL and THRD_MARKETING_TOKEN or configure marketing.url and marketing.token in ${settingsFile}.`;
const nonEmpty = z.string().trim().min(1);
// The same file may contain OAuth credentials or settings from a newer release.
const settings = z.object({
  marketing: z.object({ url: nonEmpty, token: nonEmpty }).optional(),
});

async function readSettingsFile(): Promise<string> {
  let file;
  try {
    // Don't block on a named pipe before we can check the file type.
    file = await open(
      join(homedir(), '.thrd', 'settings.json'),
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)
    );
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) throw new Error(setup);
    throw new Error(`Could not read ${settingsFile}. Check the file and its permissions.`);
  }
  try {
    // Check the handle being read, not a path that might be replaced. Windows uses ACLs.
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error(`${settingsFile} must be a regular file.`);
    if (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077)) {
      throw new Error(`${settingsFile} must be owned by you and private (chmod 600).`);
    }
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

export async function resolveMarketingSettings(env: NodeJS.ProcessEnv) {
  const url = env.THRD_MARKETING_URL?.trim();
  const token = env.THRD_MARKETING_TOKEN?.trim();
  // Never forward a saved token to a different origin via a partial override.
  if (url && token) return { url, token };
  if (url || token) {
    throw new Error(
      `Set both THRD_MARKETING_URL and THRD_MARKETING_TOKEN or unset both to use ${settingsFile}.`
    );
  }

  const source = await readSettingsFile();
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    // Parser diagnostics can quote credentials from the file.
    throw new Error(`Invalid JSON in ${settingsFile}.`);
  }
  const parsed = settings.safeParse(json);
  if (!parsed.success) {
    throw new Error(
      `Invalid settings in ${settingsFile}. Use a JSON object with non-empty strings for marketing.url and marketing.token.`
    );
  }
  if (!parsed.data.marketing) throw new Error(setup);
  return parsed.data.marketing;
}
