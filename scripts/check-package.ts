import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import ts from 'typescript';
import { z } from 'zod';

const config = ts.getParsedCommandLineOfConfigFile(
  'tsconfig.json',
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(error) {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
    },
  }
);
if (!config || config.errors.length)
  throw new Error('Cannot determine the package files from tsconfig.json.');

// Compare against the compiler's outputs, not the files that happen to be in dist.
const expected = new Set([
  'LICENSE',
  'README.md',
  'package.json',
  'docs/OAUTH_SETUP.md',
  'skills/threads/SKILL.md',
  'skills/threads/references/usage.md',
  ...config.fileNames
    .flatMap((file) => ts.getOutputFileNames(config, file, !ts.sys.useCaseSensitiveFileNames))
    .map((file) => relative(process.cwd(), file).split(sep).join('/')),
]);
const scratch = await mkdtemp('.pack-check-');
try {
  const manifest = execFileSync(
    'pnpm',
    ['--reporter=silent', 'pack', '--json', '--pack-destination', scratch],
    {
      encoding: 'utf-8',
      env: { ...process.env, npm_config_ignore_scripts: 'true' },
      // Windows pnpm may be a .cmd shim; every argument is a literal or a generated basename.
      shell: process.platform === 'win32',
    }
  );
  const { files } = z
    .object({ files: z.array(z.object({ path: z.string() })) })
    .parse(JSON.parse(manifest));
  const actual = new Set(files.map((file) => file.path));
  const missing = [...expected].filter((file) => !actual.has(file));
  const unexpected = [...actual].filter((file) => !expected.has(file) && file !== 'CHANGELOG.md');
  if (missing.length || unexpected.length) {
    throw new Error(
      `Unexpected package contents. Missing: ${missing.join(', ') || 'none'}. Extra: ${unexpected.join(', ') || 'none'}.`
    );
  }
  console.log(`Verified ${actual.size} packaged files.`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
