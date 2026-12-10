import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pluginRoot = join(root, 'plugins', 'thrd');
const skillDirectory = 'skills/threads';

async function listFiles(base, directory) {
  const entries = await readdir(join(base, directory), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await listFiles(base, file)));
    } else if (entry.isFile()) {
      files.push(file);
    } else {
      throw new Error(`The Threads skill must contain regular files and directories: ${file}`);
    }
  }
  return files;
}

const skillFiles = (await listFiles(root, skillDirectory)).sort();
if (!skillFiles.includes(`${skillDirectory}/SKILL.md`)) {
  throw new Error(`Missing ${skillDirectory}/SKILL.md`);
}

if (process.argv[2] === '--sync-skill') {
  const destination = join(pluginRoot, skillDirectory);
  await mkdir(dirname(destination), { recursive: true });
  const staged = await mkdtemp(join(dirname(destination), '.sync-'));
  try {
    await cp(join(root, skillDirectory), staged, { recursive: true });
    await rm(destination, { recursive: true, force: true });
    await rename(staged, destination);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  process.exit(0);
}

const bundledFiles = (await listFiles(pluginRoot, skillDirectory)).sort();
if (
  skillFiles.length !== bundledFiles.length ||
  skillFiles.some((file, index) => file !== bundledFiles[index])
) {
  throw new Error('Plugin skill files differ from the canonical skill. Run npm run sync:plugin-skill.');
}

for (const file of skillFiles) {
  const canonical = await readFile(join(root, file));
  const bundled = await readFile(join(pluginRoot, file));
  if (!canonical.equals(bundled)) {
    throw new Error(`Plugin copy of ${file} is stale. Run npm run sync:plugin-skill.`);
  }
}

const hosts = [
  {
    id: 'claude-code',
    manifest: '.claude-plugin/plugin.json',
    marketplace: '.claude-plugin/marketplace.json',
    extraFiles: [],
  },
  {
    id: 'codex',
    manifest: '.codex-plugin/plugin.json',
    marketplace: '.agents/plugins/marketplace.json',
    extraFiles: ['assets/composer-icon.png'],
  },
];
const manifests = await Promise.all(
  hosts.map(async ({ manifest }) => JSON.parse(await readFile(join(pluginRoot, manifest), 'utf8')))
);
const [{ version }] = manifests;
if (
  !/^\d+\.\d+\.\d+(?:-[\da-z.-]+)?$/i.test(version) ||
  manifests.some((manifest) => manifest.name !== 'thrd' || manifest.version !== version)
) {
  throw new Error('The Claude Code and Codex manifests must both name thrd and share a version.');
}

const output = join(root, 'dist', 'plugins', `thrd-v${version}`);
await mkdir(output, { recursive: true });
const staging = await mkdtemp(join(output, '.package-'));
try {
  const archives = [];
  for (const { id, manifest, marketplace, extraFiles } of hosts) {
    const folder = join(staging, id);
    const files = [...skillFiles, 'assets/logo.png', manifest, ...extraFiles];
    for (const file of files) {
      const destination = join(folder, file);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(pluginRoot, file), destination);
    }
    const listing = JSON.parse(await readFile(join(root, marketplace), 'utf8'));
    const entry = listing.plugins.find(({ name }) => name === 'thrd');
    if (typeof entry.source === 'string') entry.source = './';
    else entry.source.path = './';
    const marketplacePath = join(folder, marketplace);
    await mkdir(dirname(marketplacePath), { recursive: true });
    await writeFile(marketplacePath, `${JSON.stringify(listing, null, 2)}\n`);
    await copyFile(join(root, 'LICENSE'), join(folder, 'LICENSE'));
    await copyFile(join(root, 'docs', `plugin-${id}.md`), join(folder, 'README.md'));

    const archive = `thrd-${id}-v${version}.zip`;
    execFileSync('zip', ['-q', join(staging, archive), ...files, marketplace, 'LICENSE', 'README.md'], {
      cwd: folder,
      stdio: 'inherit',
    });
    archives.push(archive);
  }

  for (const archive of archives) {
    const destination = join(output, archive);
    await rename(join(staging, archive), destination);
    console.log(destination);
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
