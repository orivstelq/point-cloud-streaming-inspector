import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { name, version } = JSON.parse(await readFile(resolve(repo, 'package.json'), 'utf8'));
const folder = `${name}-v${version}`;
const staging = await mkdtemp(resolve(tmpdir(), 'pcsi-package-'));
const destination = resolve(repo, 'release');
const zip = resolve(destination, folder + '.zip');
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const entries = ['dist/index.html', 'dist/favicon.svg', 'dist/samples/autzen.copc.laz',
  'README.md', 'LICENSE', 'NOTICE.md', 'SECURITY.md', 'CHANGELOG.md', 'INSTALL.md', 'scripts/serve.mjs',
  'docs/workstation.png', 'docs/mobile.png', 'docs/architecture.md', 'docs/sample.md', 'docs/results.md',
  'docs/benchmark.md', 'docs/gap-assessment.md'];
try {
  for (const build of ['baseline', 'candidate']) {
    for (const trial of [1, 2]) entries.push('docs/trials/' + build + '-' + trial + '.json');
  }
  for (const asset of await readdir('dist/assets')) {
    if (!/^[\w.-]+\.(js|css|wasm)$/.test(asset)) throw new Error('Unexpected build file ' + asset);
    entries.push('dist/assets/' + asset);
  }
  for (const license of await readdir('LICENSES')) if (license.endsWith('.txt')) entries.push('LICENSES/' + license);
  if (!entries.some(path => path.endsWith('.wasm')) || !entries.some(path => path.includes('decode.worker-'))) throw new Error('Missing decoder');
  if (await hash('dist/samples/autzen.copc.laz') !== '74a2eb9e1e8ba89e02a29e0d237bce95671b8b408bcd1b84e15ec1097c9616c2') throw new Error('Unexpected sample');
  await mkdir(destination, { recursive: true });
  const root = resolve(staging, folder);
  for (const item of entries) {
    const target = resolve(root, item);
    await mkdir(dirname(target), { recursive: true });
    await cp(resolve(repo, item), target);
  }
  const bom = spawnSync('npm', ['sbom', '--sbom-format=cyclonedx', '--omit=dev'], { encoding: 'utf8' });
  if (bom.status) throw new Error(bom.stderr);
  const sbom = JSON.parse(bom.stdout);
  delete sbom.serialNumber;
  delete sbom.metadata.timestamp;
  await writeFile(resolve(root, 'sbom.cdx.json'), JSON.stringify(sbom, null, 2) + '\n');
  entries.push('sbom.cdx.json');
  const manifest = await Promise.all(entries.sort().map(async p => (await hash(resolve(root, p))) + '  ' + p));
  await writeFile(resolve(root, 'SHA256SUMS'), manifest.join('\n') + '\n');
  entries.push('SHA256SUMS');
  for (const path of entries) {
    await chmod(resolve(root, path), 0o644);
    await utimes(resolve(root, path), 946684800, 946684800);
  }
  const packed = resolve(staging, folder + '.zip');
  const result = spawnSync('zip', ['-Xq', packed, ...entries.map(p => folder + '/' + p)],
    { cwd: staging, stdio: 'inherit', env: { ...process.env, TZ: 'UTC', COPYFILE_DISABLE: '1' } });
  if (result.error || result.status !== 0) throw result.error ?? new Error('Could not create the release archive.');
  await cp(packed, zip);
  await writeFile(zip + '.sha256', (await hash(zip)) + '  ' + folder + '.zip\n');
  console.log(zip);
} finally {
  await rm(staging, { recursive: true, force: true });
}
