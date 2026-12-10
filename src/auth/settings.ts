import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

const text = z.string().min(1);
const absolutePath = text.refine(isAbsolute);
const oauthSettings = z
  .object({
    appId: text.optional(),
    appSecret: text.optional(),
    oauthHost: text.optional(),
    oauthPort: z.number().int().min(1).max(65535).optional(),
    tlsCert: absolutePath.optional(),
    tlsKey: absolutePath.optional(),
    redirectUri: text.optional(),
    tokenPath: absolutePath.optional(),
  })
  .strict();

export async function readOAuthSettings(): Promise<z.infer<typeof oauthSettings>> {
  // A checkout must not be able to choose the OAuth configuration when thrd runs in it.
  const path = join(homedir(), '.thrd', 'settings.json');
  let source: string;
  try {
    source = await readFile(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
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
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join('.')).filter(Boolean);
    const detail = fields.length
      ? ` Check: ${fields.join(', ')}.`
      : ' Use a JSON object with supported keys.';
    throw new Error(`Invalid OAuth settings in ${path}.${detail}`);
  }
  return result.data;
}
