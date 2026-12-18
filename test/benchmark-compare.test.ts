import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const baseline = 'test/fixtures/benchmark/baseline.json';
const candidate = 'test/fixtures/benchmark/candidate.json';
const directory = mkdtempSync(join(tmpdir(), 'pcsi-compare-'));
after(() => rmSync(directory, { recursive: true, force: true }));

function fixture() {
  return JSON.parse(readFileSync(baseline, 'utf8'));
}

function save(report: unknown, name = 'candidate.json') {
  const path = join(directory, name);
  writeFileSync(path, typeof report === 'string' ? report : JSON.stringify(report));
  return path;
}

function compare(expected: number, after: string, before = baseline, npm = false) {
  const command = npm ? ['npm', '--silent', 'run', 'benchmark:compare', '--']
    : [process.execPath, 'scripts/compare-benchmarks.mjs'];
  const [program, ...args] = command;
  const { status, stdout, stderr } = spawnSync(program, [...args, before, after], { encoding: 'utf8' });
  assert.equal(status, expected, stderr || stdout);
  return JSON.parse(stdout || stderr);
}

test('npm entry point pairs reordered budgets, subtracts baseline and preserves zero deltas', () => {
  const result = compare(0, candidate, baseline, true);
  assert.equal(result.comparable, true);
  assert.deepEqual(result.failures, []);
  const [low, high] = result.runs;
  assert.equal(low.budgetMiB, 4);
  assert.deepEqual(low.bytesRead, { before: 2000000, after: 1800000, delta: -200000 });
  assert.equal(low.charge.peakCommitted.delta, -100000);
  assert.equal(low.pointsSubmitted.delta, 6000);
  assert.equal(low.evictions.delta, -3);
  assert.equal(low.firstDrawMs.delta, 2);
  assert.equal(low.replay.frameIntervals.p95.delta, -2);
  assert.equal(low.replay.result.after, 'point-buffer budget');
  assert.equal(high.budgetMiB, 64);
  assert.equal(high.bytesRead.delta, 0);
  assert.equal(high.replay.frameIntervals.p99.delta, 0);
  assert.equal(high.replay.result.after, 'detail target reached');
});

test('ignores extra metadata and object key order, and keeps missing samples distinct from zero', () => {
  const report = fixture();
  report.dataset.sha256 = report.dataset.sha256.toUpperCase();
  report.budgetsMiB.reverse();
  const run = report.runs[0];
  run.pose = { pitch: run.pose.pitch, ...run.pose, extra: { version: 2 } };
  run.replay.result = 'settle window expired';
  delete run.replay.frameIntervals.count;
  delete report.runs[1].replay.frameIntervals;
  const { runs } = compare(0, save(report));
  assert.equal(runs[0].firstDrawMs.delta, 0);
  assert.equal(runs[0].replay.settleMs.delta, null);
  assert.equal(runs[0].replay.frameIntervals.p95.delta, null);
  assert.equal(runs[1].replay.frameIntervals.p99.delta, null);
});

test('rejects the entire comparison for mismatched inputs, even if one budget matches', () => {
  const report = fixture();
  report.dataset.sha256 = '0'.repeat(64);
  report.viewport.width++;
  report.detailPx++;
  report.deviceScaleFactor++;
  const run = report.runs[1];
  run.detailPx++;
  run.replayFocus[2]++;
  run.pose.target[0]++;
  run.pose.yaw += 0.001;
  run.viewport.height++;
  run.viewport.dpr++;
  const result = compare(2, save(report));
  assert.equal(result.comparable, false);
  assert.deepEqual(result.runs, []);
  assert.deepEqual(result.mismatches.map((issue: { field: string }) => issue.field), [
    'dataset.sha256', 'viewport.width', 'deviceScaleFactor', 'detailPx', 'detailPx',
    'replayFocus', 'pose.target', 'pose.yaw', 'viewport.height', 'viewport.dpr',
  ]);
  assert.equal(result.mismatches.at(-1).budgetMiB, 64);
});

test('distinguishes a different budget set from missing, undeclared and duplicate runs', () => {
  const report = fixture();
  const high = report.runs.pop();
  assert.match(compare(2, save(report)).error, /candidate.runs: missing run for 64/);
  report.budgetsMiB.pop();
  const result = compare(2, save(report));
  assert.deepEqual(result.mismatches, [{ field: 'budgetsMiB', before: [4, 64], after: [4] }]);
  assert.deepEqual(result.runs, []);
  report.runs.push(high);
  assert.match(compare(2, save(report)).error, /budgetMiB: expected/);
  report.runs[1] = report.runs[0];
  assert.match(compare(2, save(report)).error, /duplicate run/);
  report.budgetsMiB.push(4);
  assert.match(compare(2, save(report)).error, /duplicate budget/);
});

test('environment differences suppress timings while retaining streaming metrics', () => {
  const report = fixture();
  report.browser = '124';
  report.hardware.osRelease = '6.2';
  report.cache = 'cold';
  report.headed = false;
  report.intervalMethod = 'other';
  report.runs[0].firstDrawMs = 300;
  const result = compare(0, save(report));
  assert.deepEqual(result.timingIssues.map((issue: { field: string }) => issue.field).sort(),
    ['browser', 'cache', 'hardware.osRelease', 'headed', 'intervalMethod']);
  for (const run of result.runs) {
    assert.equal(run.timingCompatible, false);
    assert.equal(run.bytesRead.delta, 0);
    assert.equal(run.firstDrawMs.delta, null);
    assert.equal(run.replay.settleMs.delta, null);
    for (const key of ['p50', 'p95', 'p99']) assert.equal(run.replay.frameIntervals[key].delta, null);
  }
});

test('missing inputs stay unavailable, including two equally unknown environments', () => {
  const report = fixture();
  const [low, high] = report.runs;
  delete low.firstDrawMs;
  low.replay.frameIntervals = { count: 0, p50: null, p95: null, p99: null };
  high.renderer = 'other';
  const result = compare(0, save(report));
  assert.deepEqual(result.runs[0].firstDrawMs, { before: 50, after: null, delta: null });
  assert.equal(result.runs[0].replay.frameIntervals.p50.delta, null);
  assert.equal(result.runs[1].firstDrawMs.delta, null);
  assert.equal(result.timingIssues[0].field, 'renderer');
  delete report.hardware;
  const input = save(report);
  assert.equal(compare(0, input, input).runs[1].firstDrawMs.delta, null);
});

test('reports failures from both files, even with incompatible settings', () => {
  const a = fixture(), b = fixture();
  a.runs[1].invariant.budgetOverruns = 1;
  b.runs[0].invariant.staleUploads = 2;
  b.runs[1].charge.peakCommitted = 67108865;
  const before = save(a, 'baseline.json');
  const result = compare(1, save(b), before);
  assert.deepEqual(result.failures, [
    { side: 'baseline', budgetMiB: 64, field: 'budgetOverruns', count: 1 },
    { side: 'candidate', budgetMiB: 4, field: 'staleUploads', count: 2 },
    { side: 'candidate', budgetMiB: 64, field: 'charge.peakCommitted', bytes: 67108865, limit: 67108864 },
  ]);
  b.runs[0].pose.pitch++;
  assert.equal(compare(1, save(b), before).comparable, false);
});

test('reports malformed JSON, missing files and precise paths for invalid measurements', () => {
  assert.match(compare(2, save('{')).error, /candidate .*candidate.json/);
  assert.match(compare(2, join(directory, 'absent')).error, /ENOENT/);
  for (const [path, value] of [
    ['dataset.sha256', '123'], ['hardware.memoryBytes', 0], ['headed', 'false'],
    ['runs.0.bytesRead', -1], ['runs.0.pointsSubmitted', 1.5], ['runs.0.evictions', '1'],
    ['runs.0.charge.peakCommitted', 2 ** 53], ['runs.0.invariant.staleUploads', undefined],
    ['runs.0.replayFocus', [1, 2]], ['runs.0.pose.target', [1, 2, null]], ['runs.0.viewport.dpr', 0],
    ['runs.0.replay.result', ''], ['runs.0.replay.frameIntervals.p95', -1], ['runs.0.firstDrawMs', '3'],
  ] as const) {
    const report = fixture();
    const keys = path.split('.');
    const last = keys.pop()!;
    keys.reduce((obj, key) => obj[key], report)[last] = value;
    const { error } = compare(2, save(report));
    assert.ok(error.includes('candidate.' + path.replace('runs.0', 'runs[0]')), error);
  }
});
