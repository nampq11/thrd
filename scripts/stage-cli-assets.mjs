import { copyFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = [
  'LICENSE',
  'README.md',
  'docs/OAUTH_SETUP.md',
  'skills/threads/SKILL.md',
  'skills/threads/references/usage.md',
];
for (const path of files) {
  const destination = join(root, 'packages/thrd', path);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, path), destination);
}
