import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

test('rejects stale skill copies and refreshes nested references in both plugin ZIPs', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'thrd-plugin-test-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const inputs = [
    '.agents/plugins/marketplace.json',
    '.claude-plugin/marketplace.json',
    'docs/plugin-claude-code.md',
    'docs/plugin-codex.md',
    'LICENSE',
    'plugins/thrd',
    'scripts/package-plugins.mjs',
    'skills/threads',
  ];
  for (const input of inputs) {
    await cp(join(root, input), join(workspace, input), { recursive: true });
  }

  const run = (...args) =>
    spawnSync(process.execPath, ['scripts/package-plugins.mjs', ...args], {
      cwd: workspace,
      encoding: 'utf8',
    });
  const skill = 'skills/threads';
  const entry = join(workspace, skill, 'SKILL.md');
  await writeFile(entry, `${await readFile(entry, 'utf8')}\n[Example](references/nested/example.md)\n`);
  const staleContent = run();
  assert.notEqual(staleContent.status, 0);
  assert.match(staleContent.stderr, /is stale/);

  const reference = `${skill}/references/nested/example.md`;
  const referencePath = join(workspace, reference);
  await mkdir(dirname(referencePath), { recursive: true });
  await writeFile(referencePath, '# Example\n');
  const staleTree = run();
  assert.notEqual(staleTree.status, 0);
  assert.match(staleTree.stderr, /files differ/);

  const obsolete = join(workspace, 'plugins/thrd', skill, 'obsolete.md');
  await writeFile(obsolete, '# Obsolete\n');
  const sync = run('--sync-skill');
  assert.equal(sync.status, 0, sync.stderr);
  assert.equal(await readFile(join(workspace, 'plugins/thrd', reference), 'utf8'), '# Example\n');
  await assert.rejects(readFile(obsolete), { code: 'ENOENT' });

  const build = run();
  assert.equal(build.status, 0, build.stderr);
  const manifest = join(workspace, 'plugins/thrd/.codex-plugin/plugin.json');
  const { version } = JSON.parse(await readFile(manifest, 'utf8'));
  const output = join(workspace, 'dist/plugins', `thrd-v${version}`);
  for (const host of ['claude-code', 'codex']) {
    const archive = join(output, `thrd-${host}-v${version}.zip`);
    const contents = execFileSync('unzip', ['-p', archive, reference], {
      encoding: 'utf8',
    });
    assert.equal(contents, '# Example\n');
  }
});
