import { createReadStream } from 'node:fs';
import { stat, writeFile, mkdir } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { arch, cpus, release, totalmem, platform } from 'node:os';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const [file, directory = 'docs/benchmark'] = process.argv.slice(2);
if (!file) throw new Error('Usage: npm run benchmark -- /path/to/benchmark.copc.laz [output-directory]');
const base = process.env.INSPECTOR_URL || 'http://127.0.0.1:4173';
const budgets = [4, 64];
const viewport = { width: 1440, height: 900 };
const expectedHash = '3a455e9b006bb1f1a93a49daf208bd2ac5190d3bcd58ea22622f0ca704fa2f5e';
const detail = 1.5;
const hash = createHash('sha256');
for await (const block of createReadStream(file)) hash.update(block);
const dataset = { name: basename(file), sizeBytes: (await stat(file)).size, sha256: hash.digest('hex') };
if (dataset.name === 'icechip-example.copc.laz' && dataset.sha256 !== expectedHash) throw new Error('Benchmark source checksum differs from the recorded file.');
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome', headless: process.env.HEADLESS === '1' });
const report = {
  dataset,
  hardware: { machine: platform(), osRelease: release(), arch: arch(), cpu: cpus()[0].model,
    logicalCpus: cpus().length, memoryBytes: totalmem() },
  browser: browser.version(), viewport, deviceScaleFactor: 1, detailPx: detail, budgetsMiB: budgets,
  headed: process.env.HEADLESS !== '1',
  cache: 'Warm OS file cache: a sequential SHA-256 scan before launch. Fresh browser context and worker for each budget.',
  intervalMethod: 'Successive requestAnimationFrame timestamps during the dive and orbit, excluding the opening hold and settle period. Nearest-rank percentiles.',
  runs: [],
};
try {
  for (const mib of budgets) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.goto(new URL('?empty&benchmark', base).href);
    await page.waitForFunction(() => Boolean(window.inspector));
    // Freeze drawing geometry across workstation layout changes.
    await page.addStyleTag({ content: '#canvas { width:1084px !important; height:508px !important; }' });
    await page.waitForFunction(() => window.inspector.snapshot().viewport.width === 1084 &&
      window.inspector.snapshot().viewport.height === 508);
    const size = page.locator('#size');
    if (await size.count()) await size.evaluate(input => { input.value = '1.55'; input.dispatchEvent(new Event('input')); });
    await page.evaluate(({ mib, detail }) => { window.inspector.setBudget(mib); window.inspector.setDetail(detail); }, { mib, detail });
    await page.locator('input[type=file]').setInputFiles(resolve(file));
    await page.waitForFunction(() => {
      const snap = window.inspector.snapshot();
      if (snap.status === 'error' || snap.status === 'graphics') throw new Error(snap.message);
      return snap.firstDrawMs !== undefined;
    }, null, { timeout: 15000 });
    await page.evaluate(() => window.inspector.startReplay());
    await page.waitForFunction(() => {
      const snap = window.inspector.snapshot();
      if (snap.status === 'error' || snap.status === 'graphics') throw new Error(snap.message);
      return Boolean(snap.replay?.result);
    }, null, { timeout: 36000 });
    const raw = await page.evaluate(() => window.inspector.exportTrace());
    report.dataset.points = raw.summary.filePoints;
    const invariants = raw.summary.invariant;
    if (invariants.budgetOverruns || invariants.staleUploads || raw.summary.bytesBeforeFirstDraw >= raw.summary.fileBytes ||
      raw.events.some(event => event.type === 'upload' && event.sourceSession !== raw.summary.session)) {
      throw new Error(`Invariant failed at ${mib} MiB`);
    }
    report.runs.push({ budgetMiB: mib, ...raw.summary });
    await writeFile(resolve(directory, `dive-${mib}mib.json`), JSON.stringify(raw, null, 2) + '\n');
    console.log(JSON.stringify({ budgetMiB: mib, summary: raw.summary }));
    await context.close();
  }
  const [a, b] = report.runs;
  if (JSON.stringify([a.replayFocus, a.pose, a.viewport]) !== JSON.stringify([b.replayFocus, b.pose, b.viewport])) {
    throw new Error('The replay did not use the same focus, final pose and viewport at both budgets.');
  }
  await writeFile(resolve(directory, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
} finally {
  await browser.close();
}
