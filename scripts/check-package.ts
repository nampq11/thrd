import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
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
const scratch = await mkdtemp(join(tmpdir(), 'thrd-pack-check-'));
// Windows pnpm/npm may be .cmd shims. Quote the generated destination for paths with spaces.
const shell = process.platform === 'win32';
try {
  const manifest = execFileSync(
    'pnpm',
    ['--reporter=silent', 'pack', '--json', '--pack-destination', shell ? `"${scratch}"` : scratch],
    {
      encoding: 'utf-8',
      env: { ...process.env, npm_config_ignore_scripts: 'true' },
      shell,
    }
  );
  const { filename, files } = z
    .object({ filename: z.string(), files: z.array(z.object({ path: z.string() })) })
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

  // Install the release artifact, not the checkout or any version already on npm.
  const consumer: ExecFileSyncOptionsWithStringEncoding = {
    cwd: scratch,
    shell,
    encoding: 'utf-8',
  };
  // npm publish --dry-run still needs a real install in the disposable consumer.
  execFileSync(
    'npm',
    [
      'install',
      '--no-dry-run',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      `./${basename(filename)}`,
    ],
    consumer
  );
  const help = execFileSync(
    'npm',
    [
      'exec',
      '--offline',
      '--cache=./.exec-cache',
      '--yes',
      '--package=@nampham1106/thrd',
      '--',
      'thrd',
      '--help',
    ],
    consumer
  );
  if (!help.startsWith('Usage: thrd [command]')) {
    throw new Error(`Unexpected CLI help from npm exec: ${help}`);
  }
  console.log('Verified npm can run thrd from the packaged release.');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
