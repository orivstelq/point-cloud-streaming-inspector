import { readFile } from 'node:fs/promises';

const percentiles = ['p50', 'p95', 'p99'];

function requireValue(ok, path, expected) {
  if (!ok) throw new Error(`${path}: expected ${expected}`);
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const isDuration = value => Number.isFinite(value) && value >= 0;
const count = ['a nonnegative safe integer', isCount];
const duration = ['a nonnegative finite time in ms', isDuration];
const text = ['a nonempty string', value => typeof value === 'string' && value.trim().length > 0];
const positiveInteger = ['a positive safe integer', value => isCount(value) && value > 0];
const positive = ['a positive finite number', value => Number.isFinite(value) && value > 0];
const angle = ['a finite angle', Number.isFinite];
const vector = ['three finite coordinates', value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)];
const detail = ['a detail target from 1 to 20 CSS px', value => Number.isFinite(value) && value >= 1 && value <= 20];
const budget = value => Number.isFinite(value) && value >= 0.25 && value <= 128;

// Only inspect known fields. Never recursively compare arbitrary report metadata.
const settings = {
  'dataset.sha256': ['64 hexadecimal digits', value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)],
  'viewport.width': positiveInteger, 'viewport.height': positiveInteger,
  deviceScaleFactor: positive, detailPx: detail,
};
const replaySettings = {
  detailPx: detail, replayFocus: vector, 'pose.target': vector,
  'pose.distance': positive, 'pose.yaw': angle, 'pose.pitch': angle,
  'viewport.width': positiveInteger, 'viewport.height': positiveInteger, 'viewport.dpr': positive,
};
const environment = {
  browser: text, headed: ['a boolean', value => typeof value === 'boolean'], cache: text, intervalMethod: text,
  'hardware.machine': text, 'hardware.osRelease': text, 'hardware.arch': text,
  'hardware.cpu': text, 'hardware.logicalCpus': positiveInteger, 'hardware.memoryBytes': positiveInteger,
};
const measurements = {
  bytesRead: count, pointsSubmitted: count, evictions: count, 'charge.peakCommitted': count,
  'invariant.budgetOverruns': count, 'invariant.staleUploads': count, 'replay.result': text,
};

function field(record, key) {
  return key.split('.').reduce((value, part) => value?.[part], record);
}

function validate(record, path, fields, optional = false) {
  for (const [key, [expected, check]] of Object.entries(fields)) {
    const value = field(record, key);
    if (optional && value == null) continue;
    requireValue(check(value), `${path}.${key}`, expected);
  }
}

function validateTimes(run, path) {
  validate(run, path, { renderer: text, firstDrawMs: duration, 'replay.settleMs': duration }, true);
  const frames = run.replay.frameIntervals;
  if (frames == null) return;
  const prefix = `${path}.replay.frameIntervals`;
  requireValue(object(frames), prefix, 'an object');
  if (frames.count != null) requireValue(isCount(frames.count) && frames.count <= 3600, `${prefix}.count`, '0 to 3600 samples');
  let previous = 0;
  for (const key of percentiles) {
    const value = frames[key];
    if (value == null) continue;
    requireValue(frames.count !== 0 && isDuration(value) && value >= previous, `${prefix}.${key}`,
      'a nondecreasing interval in ms with movement samples');
    previous = value;
  }
}

function validateReport(report, side) {
  requireValue(object(report), side, 'a summary object');
  validate(report, side, settings);
  report.dataset.sha256 = report.dataset.sha256.toLowerCase();
  if (report.hardware != null) requireValue(object(report.hardware), `${side}.hardware`, 'an object');
  validate(report, side, environment, true);
  for (const key of ['budgetsMiB', 'runs']) {
    requireValue(Array.isArray(report[key]) && report[key].length, `${side}.${key}`, 'a nonempty array');
  }
  const declared = new Set();
  for (const [i, mib] of report.budgetsMiB.entries()) {
    const path = `${side}.budgetsMiB[${i}]`;
    requireValue(budget(mib), path, 'a budget from 0.25 to 128 MiB');
    if (declared.has(mib)) throw new Error(`${path}: duplicate budget ${mib} MiB`);
    declared.add(mib);
  }

  const runs = new Map();
  const failures = [];
  for (const [i, run] of report.runs.entries()) {
    const path = `${side}.runs[${i}]`;
    const mib = run?.budgetMiB;
    requireValue(declared.has(mib), `${path}.budgetMiB`, 'a budget listed in budgetsMiB');
    if (runs.has(mib)) throw new Error(`${path}.budgetMiB: duplicate run for ${mib} MiB`);
    validate(run, path, replaySettings);
    validate(run, path, measurements);
    validate(run, path, { limited: count, bytesBeforeFirstDraw: count }, true);
    validateTimes(run, path);
    const limit = Math.floor(mib * 1024 * 1024);
    if (run.charge.limit !== undefined) requireValue(run.charge.limit === limit, `${path}.charge.limit`, `${limit} bytes`);
    for (const key of ['budgetOverruns', 'staleUploads']) {
      if (run.invariant[key]) failures.push({ side, budgetMiB: mib, field: key, count: run.invariant[key] });
    }
    if (run.charge.peakCommitted > limit) {
      failures.push({ side, budgetMiB: mib, field: 'charge.peakCommitted', bytes: run.charge.peakCommitted, limit });
    }
    runs.set(mib, run);
  }
  for (const mib of declared) {
    if (!runs.has(mib)) throw new Error(`${side}.runs: missing run for ${mib} MiB`);
  }
  return { report, runs, budgets: [...declared].sort((a, b) => a - b), failures };
}

function differences(a, b, fields, budgetMiB) {
  const issues = [];
  for (const key of Object.keys(fields)) {
    const before = field(a, key) ?? null;
    const after = field(b, key) ?? null;
    const same = Array.isArray(before) ? before.every((n, i) => n === after[i]) : before === after;
    if (!same || before === null) issues.push({ budgetMiB, field: key, before, after });
  }
  return issues;
}

function change(before, after, comparable = true) {
  const delta = comparable && before != null && after != null ? after - before : null;
  return { before: before ?? null, after: after ?? null, delta };
}

function compareRun(a, b, timingCompatible) {
  const first = a.replay.frameIntervals;
  const second = b.replay.frameIntervals;
  const frameIntervals = { count: { before: first?.count ?? null, after: second?.count ?? null } };
  for (const key of percentiles) {
    frameIntervals[key] = change(first?.[key], second?.[key], timingCompatible && first?.count > 0 && second?.count > 0);
  }
  return {
    budgetMiB: a.budgetMiB, timingCompatible,
    bytesRead: change(a.bytesRead, b.bytesRead),
    bytesBeforeFirstDraw: change(a.bytesBeforeFirstDraw, b.bytesBeforeFirstDraw),
    charge: { peakCommitted: change(a.charge.peakCommitted, b.charge.peakCommitted) },
    pointsSubmitted: change(a.pointsSubmitted, b.pointsSubmitted),
    evictions: change(a.evictions, b.evictions),
    firstDrawMs: change(a.firstDrawMs, b.firstDrawMs, timingCompatible),
    limited: change(a.limited, b.limited),
    replay: {
      result: { before: a.replay.result, after: b.replay.result },
      settleMs: change(a.replay.settleMs, b.replay.settleMs, timingCompatible && a.replay.result === b.replay.result),
      frameIntervals,
    },
  };
}

function compare(a, b) {
  const mismatches = differences(a.report, b.report, settings);
  const timingIssues = differences(a.report, b.report, environment);
  const sameEnvironment = !timingIssues.length;
  const failures = [...a.failures, ...b.failures];
  const pairs = [];
  if (a.runs.size !== b.runs.size || a.budgets.some(mib => !b.runs.has(mib))) {
    mismatches.push({ field: 'budgetsMiB', before: a.budgets, after: b.budgets });
  }
  for (const mib of a.budgets) {
    if (!b.runs.has(mib)) continue;
    const before = a.runs.get(mib);
    const after = b.runs.get(mib);
    mismatches.push(...differences(before, after, replaySettings, mib));
    const rendererIssues = differences(before, after, { renderer: text }, mib);
    timingIssues.push(...rendererIssues);
    pairs.push({ before, after, timingCompatible: sameEnvironment && !rendererIssues.length });
  }
  const comparable = !mismatches.length;
  const runs = comparable ? pairs.map(pair => compareRun(pair.before, pair.after, pair.timingCompatible)) : [];
  return { comparable, mismatches, timingIssues, failures, runs };
}

async function load(file, side) {
  let report;
  try {
    report = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`${side} (${file}): ${error.message}`);
  }
  return validateReport(report, side);
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 2) throw new Error('Usage: npm run benchmark:compare -- baseline.json candidate.json');
  const result = compare(await load(args[0], 'baseline'), await load(args[1], 'candidate'));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.failures.length ? 1 : result.comparable ? 0 : 2;
} catch (error) {
  console.error(JSON.stringify({ error: error.message }));
  process.exitCode = 2;
}
