import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { hasErrorCode } from './token-lock.js';

const nonEmptyString = z.string().min(1);
const optionalText = nonEmptyString.optional();
const optionalAbsolutePath = nonEmptyString.refine(isAbsolute).optional();
// Every thrd on the machine shares this file, so an older binary must still start when a newer
// release adds a key.
const oauthSettings = z.object({
  appId: optionalText,
  appSecret: optionalText,
  oauthHost: optionalText,
  oauthPort: z.number().int().min(1).max(65535).optional(),
  tlsCert: optionalAbsolutePath,
  tlsKey: optionalAbsolutePath,
  redirectUri: optionalText,
  tokenPath: optionalAbsolutePath,
});

export async function readOAuthSettings(): Promise<z.infer<typeof oauthSettings>> {
  // A checkout must not be able to choose the OAuth configuration when thrd runs in it.
  const path = join(homedir(), '.thrd', 'settings.json');
  let source: string;
  try {
    source = await readFile(path, 'utf8');
  } catch (error) {
    // Only a missing file means no settings. Permissions and I/O failures propagate.
    if (hasErrorCode(error, 'ENOENT')) return {};
    throw new Error(`Could not read ${path}. Check the file and its permissions.`, {
      cause: error,
    });
  }

  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    // JSON parser errors can quote input containing the app secret.
    throw new Error(`Invalid JSON in ${path}.`);
  }

  const result = oauthSettings.safeParse(json);
  if (result.success) return result.data;

  // Report schema fields and expected types, never values from the file.
  const fields: string[] = [];
  for (const issue of result.error.issues) {
    const field = issue.path.join('.');
    if (!field) continue;
    fields.push(issue.code === 'invalid_type' ? `${field} (expected ${issue.expected})` : field);
  }
  const detail = fields.length
    ? `Check: ${fields.join(', ')}.`
    : 'Use a JSON object with supported keys.';
  throw new Error(`Invalid OAuth settings in ${path}. ${detail}`);
}
