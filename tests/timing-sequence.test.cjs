const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Run the actual TypeScript modules without a separate test dependency.
const modules = new Map();
function loadTs(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} };
  modules.set(filename, module);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('require', 'module', 'exports', source)((id) => {
    if (!id.startsWith('.')) return require(id);
    const target = path.resolve(path.dirname(filename), id);
    return loadTs(fs.existsSync(target + '.ts') ? target + '.ts' : target + '.tsx');
  }, module, module.exports);
  return module.exports;
}
const root = path.resolve(__dirname, '..');
const { computeResults } = loadTs(path.join(root, 'src/lib/timing.ts'));
const {
  finishScanOrder,
  computeRunnerPace,
  formatGapToLeader,
  formatBroadcastClock,
  buildBroadcastCourseFeed,
  buildDistanceDivisionViews,
  buildBroadcastShortcutGuide,
} = loadTs(path.join(root, 'src/lib/liveRankings.ts'));
const { entrySequenceError } = loadTs(path.join(root, 'src/lib/entrySequence.ts'));
const race = {
  id: 'race', name: 'Test Race', date: '2026-10-26',
  checkpoints: [{ id: 'start', type: 'start', order: 0 }, { id: 'finish', type: 'finish', order: 1 }],
  distances: [{ id: '5', label: '5K', km: 5, price: 0 }, { id: '18', label: '18K', km: 18, price: 0 }],
  waveStartTimes: { '5K Solo': '2026-10-26T00:00:00Z', '5K Duo': '2026-10-26T00:10:00Z', '18K Solo': '2026-10-26T00:00:00Z' },
};
const time = (minutes) => new Date(Date.parse('2026-10-26T00:00:00Z') + minutes * 60_000).toISOString();
const runner = (bibNumber, entryCategory = 'solo', extra = {}) => ({
  uid: bibNumber, raceId: race.id, bibNumber, fullName: bibNumber === 'S' ? 'Michiron' : 'Michiron and Partner',
  distance: '5K', entryCategory, gender: 'male', age: 30, createdAt: time(0), ...extra,
});
const read = (bibNumber, checkpointId, minutes) => ({ bibNumber, checkpointId, timestamp: time(minutes) });
const solo = runner('S');
const duo = runner('D', 'duo', { startsAfterBib: 'S', teamMembers: ['Michiron', 'Partner'] });
const compute = (runners, reads) => computeResults(race.checkpoints, reads, runners, [], race);
const byBib = (results, bib) => results.find((result) => result.bibNumber === bib);

test('unlinked entries use gun timing for normal waves and fall back to chip time when gun is missing', () => {
  const results = compute([solo, runner('U', 'duo')], [read('S', 'start', 1), read('S', 'finish', 31), read('U', 'finish', 40)]);
  assert.equal(byBib(results, 'S').finishTime, '00:31:0000000');
  assert.equal(byBib(results, 'S').gunTime, '00:31:0000000');
  assert.equal(byBib(results, 'S').chipTime, '00:30:0000000');
  assert.equal(byBib(results, 'S').timingMethod, 'gun');
  assert.equal(byBib(results, 'U').finishTime, '00:30:0000000');
  assert.equal(byBib(results, 'U').timingMethod, 'gun');

  const legacyResults = computeResults(race.checkpoints, [read('S', 'start', 1), read('S', 'finish', 31)], [solo], []);
  assert.equal(byBib(legacyResults, 'S').finishTime, '00:30:0000000');
  assert.equal(byBib(legacyResults, 'S').timingMethod, 'chip');
});

test('Solo finish starts the separate Duo bib, regardless of roster order or later chip start', () => {
  const results = compute([duo, solo], [read('S', 'finish', 30), read('D', 'start', 35), read('D', 'finish', 70)]);
  assert.equal(byBib(results, 'D').sequenceStartTime, time(30));
  assert.equal(byBib(results, 'D').finishTime, '00:40:0000000');
  assert.equal(byBib(results, 'D').chipTime, '00:35:0000000');
  assert.equal(byBib(results, 'D').gunTime, '01:00:0000000');
  assert.equal(byBib(results, 'D').timingMethod, 'transition');
  assert.equal(byBib(results, 'S').rank, 1);
  assert.equal(byBib(results, 'D').rank, 1);
});

test('next entry has a start and running clock before it finishes', () => {
  const results = compute([solo, duo], [read('S', 'finish', 30)]);
  assert.equal(byBib(results, 'D').sequenceStartTime, time(30));
  assert.equal(byBib(results, 'D').finishTime, undefined);
  assert.equal(byBib(results, 'D').rank, undefined);
});

test('youngest and oldest awards choose one Solo finisher per gender without changing rankings', () => {
  const runners = [
    runner('YM', 'solo', { age: 18 }),
    runner('OM', 'solo', { age: 62 }),
    runner('YF', 'solo', { gender: 'female', age: 20 }),
    runner('OF', 'solo', { gender: 'female', age: 57 }),
    runner('D', 'duo', { age: 16 }),
  ];
  const results = computeResults(race.checkpoints, [
    read('YM', 'finish', 31), read('OM', 'finish', 30),
    read('YF', 'finish', 34), read('OF', 'finish', 33),
    read('D', 'finish', 20),
  ], runners, [], {
    ...race,
    youngestRunnerAwardEnabled: true,
    oldestRunnerAwardEnabled: true,
  });

  assert.deepEqual(byBib(results, 'YM').specialAgeAwards, ['Youngest Runner · Male']);
  assert.deepEqual(byBib(results, 'OM').specialAgeAwards, ['Oldest Runner · Male']);
  assert.deepEqual(byBib(results, 'YF').specialAgeAwards, ['Youngest Runner · Female']);
  assert.deepEqual(byBib(results, 'OF').specialAgeAwards, ['Oldest Runner · Female']);
  assert.equal(byBib(results, 'D').specialAgeAwards, undefined);
  assert.equal(byBib(results, 'OM').overallRank, 1);
});

test('next entry cannot finish before its predecessor or fall back to a wave', () => {
  const missingFinish = compute([solo, duo], [read('D', 'start', 10), read('D', 'finish', 20)]);
  assert.equal(byBib(missingFinish, 'D').rank, undefined);
  const tooEarly = compute([solo, duo], [read('S', 'finish', 30), read('D', 'finish', 20)]);
  assert.equal(byBib(tooEarly, 'D').finishTime, undefined);
  assert.equal(byBib(tooEarly, 'D').rank, undefined);
});

test('missing, invalid, or cyclic predecessors never produce official linked results', () => {
  assert.equal(byBib(compute([duo], [read('D', 'finish', 70)]), 'D').rank, undefined);
  const cycle = compute([{ ...solo, startsAfterBib: 'D' }, duo], [read('S', 'finish', 30), read('D', 'finish', 70)]);
  assert.ok(cycle.every((result) => result.rank === undefined));
  const invalid = compute([solo, duo], [read('S', 'finish', -10), read('D', 'finish', 70)]);
  assert.equal(byBib(invalid, 'D').rank, undefined);
});

test('three consecutive entries use the preceding finish and ignore duplicate later scans', () => {
  const third = runner('T', 'trio', { startsAfterBib: 'D' });
  const results = compute([third, duo, solo], [read('S', 'finish', 30), read('S', 'finish', 32), read('D', 'finish', 70), read('T', 'finish', 110)]);
  assert.equal(byBib(results, 'D').sequenceStartTime, time(30));
  assert.equal(byBib(results, 'T').sequenceStartTime, time(70));
  assert.equal(byBib(results, 'T').finishTime, '00:40:0000000');
});

test('removing a predecessor finish withdraws the downstream official result', () => {
  const results = compute([solo, duo], [read('D', 'finish', 70)]);
  assert.equal(byBib(results, 'D').finishTime, undefined);
  assert.equal(byBib(results, 'D').rank, undefined);
});

test('scan order spans distances and differs from elapsed-time order', () => {
  const other = runner('18', 'solo', { distance: '18K' });
  const results = compute([solo, duo, other], [read('S', 'finish', 30), read('D', 'finish', 70), read('18', 'start', 49), read('18', 'finish', 50)]);
  const rows = finishScanOrder(results, race);
  assert.deepEqual(rows.map((row) => row.result.bibNumber), ['S', '18', 'D']);
  assert.deepEqual(rows.map((row) => row.scanOrder), [1, 2, 3]);
  assert.equal(rows[2].result.rank, 1);
});

test('link validation rejects self-links, cycles, branching, unknown bibs, and shared chips', () => {
  assert.match(entrySequenceError([solo], 'S', 'S'), /itself/);
  assert.match(entrySequenceError([solo, duo], 'S', 'D'), /loop/);
  assert.match(entrySequenceError([solo, duo, runner('T')], 'T', 'S'), /already linked/);
  assert.match(entrySequenceError([solo], 'S', 'Missing'), /previous entry/);
  assert.match(entrySequenceError([runner('S', 'solo', { chipId: 'abc' }), runner('D', 'duo', { chipId: 'ABC' })], 'D', 'S'), /separate chips/);
  assert.equal(entrySequenceError([solo, duo], 'D', ''), undefined);
  assert.equal(entrySequenceError([solo, duo], 'D', 'S'), undefined);
});

test('live presentation renders control-free broadcast UI, shortcut guide hints, and linked-entry status', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const Screen = loadTs(path.join(root, 'src/components/LiveRankingsScreen.tsx')).default;
  const results = compute([solo, duo], [read('S', 'finish', 30)]);
  const html = renderToStaticMarkup(React.createElement(Screen, { race, results, onClose: () => {} }));
  assert.match(html, /aria-label="Live ranking views"/);
  assert.equal(/<button\b|<select\b|<input\b/i.test(html), false, 'LiveRankingsScreen must not render interactive controls');
  assert.equal(html.includes('—'), false, 'LiveRankingsScreen UI must not contain em dashes');
  assert.match(html, /All distances/);
  assert.match(html, /18K/);
  assert.match(html, /5K/);
  assert.match(html, /Esc/);
  assert.match(html, /Champion/);
  assert.match(html, /LEADER/);
  assert.match(html, /SCAN #1/);
  assert.match(html, /Finished/);
  assert.match(html, /Running/);
  assert.match(html, /5K Duo/);
  assert.match(html, /Michiron/);
});

const preciseRead = (bibNumber, timestamp) => ({ bibNumber, checkpointId: 'finish', timestamp });
test('sub-millisecond finish order survives reversed bib and roster order', () => {
  const results = compute([runner('A'), runner('Z')], [preciseRead('A', '2026-10-26T00:30:00.123457Z'), preciseRead('Z', '2026-10-26T00:30:00.123456Z')]);
  assert.equal(results[0].bibNumber, 'Z');
  assert.equal(results[0].finishTime, '00:30:0012345');
  assert.equal(results[0].rank, 1);
  assert.deepEqual(finishScanOrder(results, race).map(row => row.result.bibNumber), ['Z', 'A']);
});
test('seventh bridge fractional digit determines rank even when displayed seconds match', () => {
  const results = compute([runner('A'), runner('Z')], [preciseRead('A', '2026-10-26T00:30:00.1234569Z'), preciseRead('Z', '2026-10-26T00:30:00.1234561Z')]);
  assert.equal(results[0].bibNumber, 'Z');
  assert.equal(results[0].finishTime, results[1].finishTime);
  assert.ok(results[0].finishSeconds < results[1].finishSeconds);
});
test('identical measurements share provisional division and age places', () => {
  const overallTopThree = [runner('O1'), runner('O2'), runner('O3')];
  const runners = [...overallTopThree, runner('A'), runner('Z'), runner('C')];
  const results = computeResults(race.checkpoints, [
    preciseRead('O1', time(20)), preciseRead('O2', time(21)), preciseRead('O3', time(22)),
    preciseRead('A', time(30)), preciseRead('Z', time(30)), preciseRead('C', time(31))
  ], runners, [{id:'age', gender:'male', minAge:18, maxAge:40, label:'Adult'}], race);
  const targetResults = [byBib(results, 'A'), byBib(results, 'Z'), byBib(results, 'C')];
  assert.deepEqual(targetResults.map(r => r.rank), [4, 4, 6]);
  assert.deepEqual(targetResults.map(r => r.categoryRank), [1, 1, 3]);
  assert.ok(targetResults[0].finishReviewRequired && targetResults[1].finishReviewRequired);
  assert.equal(targetResults[2].finishReviewRequired, undefined);
});
test('configured uncertainty window flags close places without changing measured order', () => {
  const results = computeResults(race.checkpoints, [preciseRead('A', '2026-10-26T00:30:00.100Z'), preciseRead('Z', '2026-10-26T00:30:00.105Z')], [runner('A'), runner('Z')], [], {...race, finishReviewWindowMs:10});
  assert.deepEqual(results.map(r => r.rank), [1,2]);
  assert.ok(results.every(r => r.finishReviewRequired));
});
test('earliest precise duplicate wins and invalid timestamps cannot hide valid reads', () => {
  const results = compute([runner('A')], [preciseRead('A', 'invalid'), preciseRead('A', '2026-10-26T00:30:00.1234569Z'), preciseRead('A', '2026-10-26T00:30:00.1234559Z')]);
  assert.equal(results[0].finishTime, '00:30:0012345');
});
test('offset timestamps, midnight rollover and fractional start retain precision', () => {
  const {elapsedSeconds, formatElapsed} = loadTs(path.join(root, 'src/lib/preciseTime.ts'));
  const elapsed = elapsedSeconds('2026-10-26T23:59:59.999999+08:00', '2026-10-26T16:00:00.000001Z');
  assert.equal(elapsed, 0.000002);
  assert.equal(formatElapsed(elapsed), '00:00:0000000');
  assert.equal(formatElapsed(59.9999999), '00:00:5999999');
  assert.equal(formatElapsed(60), '00:01:0000000');
  assert.equal(elapsedSeconds(time(30), time(0)), undefined);
});

test('legacy result times normalize without changing compact times or placeholders', () => {
 const {formatRaceTime} = loadTs(path.join(root, 'src/lib/preciseTime.ts'));
 assert.equal(formatRaceTime('01:02:03'), '01:02:0300000');
 assert.equal(formatRaceTime('01:02:03.1234567'), '01:02:0312345');
 assert.equal(formatRaceTime('01:02:0312345'), '01:02:0312345');
 assert.equal(formatRaceTime('125:59:59.9'), '125:59:5990000');
 assert.equal(formatRaceTime(undefined), '—');
 assert.equal(formatRaceTime('Pending'), 'Pending');
});
test('wall clock preserves source fractions and local time across offsets', () => {
 const {formatClockTime, formatDateTime} = loadTs(path.join(root, 'src/lib/preciseTime.ts'));
 const value='2026-10-29T00:01:02.1234567+08:00';
 const date=new Date(value);
 const expected=[date.getHours(),date.getMinutes(),date.getSeconds()].map(n=>String(n).padStart(2,'0')).join(':')+'12345';
 assert.equal(formatClockTime(value),expected);
 assert.equal(formatClockTime(date),expected.slice(0,-5)+'12300');
 assert.equal(formatClockTime('invalid'),'—');
 assert.equal(formatClockTime(undefined),'—');
 assert.equal(formatDateTime(value), date.toLocaleDateString()+' '+expected);
});
 test('presentation normalizes old result strings and keeps original finish-scan fractions', () => {
  const React=require('react');
  const {renderToStaticMarkup}=require('react-dom/server');
  const Screen=loadTs(path.join(root,'src/components/LiveRankingsScreen.tsx')).default;
  const results=compute([solo],[preciseRead('S','2026-10-26T00:30:00.1234567Z')]);
  results[0].finishTime='00:30:00.123456';
  const html=renderToStaticMarkup(React.createElement(Screen,{race,results,onClose:()=>{}}));
  assert.ok(html.includes('00:30:0012345'));
  assert.ok(!html.includes('00:30:00.123456'));
  assert.ok(html.includes('12345'));
 });

test('dequeue removes false finish scan, advances next runner, allows re-scan, and supports restore', () => {
  const r1 = runner('10-209', 'duo');
  const r2 = runner('10-201', 'duo');
  const raceDuo = {
    ...race,
    waveStartTimes: { '5K Duo': '2026-10-26T00:00:00Z' },
  };
  const baseReads = [
    read('10-209', 'start', 1),
    read('10-209', 'finish', 15), // Accidental finish scan
    read('10-201', 'start', 1),
    read('10-201', 'finish', 25),
  ];

  // After dequeue marker at minute 16, bib 10-209 loses finish & 10-201 moves up to #1
  const dequeued = computeResults(raceDuo.checkpoints, [
    ...baseReads,
    { bibNumber: '10-209', checkpointId: '__dequeue__', timestamp: time(16) },
  ], [r1, r2], [], raceDuo);
  assert.equal(byBib(dequeued, '10-209').finishTime, undefined);
  assert.equal(byBib(dequeued, '10-209').rank, undefined);
  assert.equal(byBib(dequeued, '10-209').splits.some((s) => s.checkpointId === 'start'), true);
  assert.equal(byBib(dequeued, '10-201').rank, 1);

  // Restoring cancels the dequeue marker without losing the original finish scan
  const restored = computeResults(raceDuo.checkpoints, [
    ...baseReads,
    { bibNumber: '10-209', checkpointId: '__dequeue__', timestamp: time(16) },
    { bibNumber: '10-209', checkpointId: '__restore__', timestamp: time(17) },
  ], [r1, r2], [], raceDuo);
  assert.equal(byBib(restored, '10-209').rank, 1);
  assert.equal(byBib(restored, '10-201').rank, 2);

  // Or if dequeued and never restored, a later valid finish scan at minute 30 ranks behind 10-201
  const rescanned = computeResults(raceDuo.checkpoints, [
    ...baseReads,
    { bibNumber: '10-209', checkpointId: '__dequeue__', timestamp: time(16) },
    read('10-209', 'finish', 30),
  ], [r1, r2], [], raceDuo);
  assert.equal(byBib(rescanned, '10-201').rank, 1);
  assert.equal(byBib(rescanned, '10-209').rank, 2);
  assert.equal(byBib(rescanned, '10-209').finishTime, '00:30:0000000');
});

test('disqualification excludes invalid finishers from all rankings and awards, and supports reinstate', () => {
  const f1 = runner('F1', 'solo', { gender: 'female', age: 25 });
  const f2 = runner('F2', 'solo', { gender: 'female', age: 27 });
  const f3 = runner('F3', 'solo', { gender: 'female', age: 29 });
  const f4 = runner('F4', 'solo', { gender: 'female', age: 30 });
  const f5 = runner('F5', 'solo', { gender: 'female', age: 17 });
  const ageCategories = [{ id: 'adult-f', gender: 'female', minAge: 20, maxAge: 35, label: '20-35F' }];
  const reads = [
    read('F1', 'finish', 20),
    read('F2', 'finish', 21),
    read('F3', 'finish', 22),
    read('F4', 'finish', 23),
    read('F5', 'finish', 24),
  ];

  // Mark F1 DQ via __dq__ control read; F2..F4 advance, F5 wins age category or youngest, F1 retains recorded time but rank=undefined
  const withDq = computeResults(race.checkpoints, [
    ...reads,
    { bibNumber: 'F1', checkpointId: '__dq__', chipId: 'Course cut', timestamp: time(25) },
  ], [f1, f2, f3, f4, f5], ageCategories, { ...race, youngestRunnerAwardEnabled: true });

  assert.equal(byBib(withDq, 'F1').disqualified, true);
  assert.equal(byBib(withDq, 'F1').dqReason, 'Course cut');
  assert.equal(byBib(withDq, 'F1').finishTime, '00:20:0000000');
  assert.equal(byBib(withDq, 'F1').rank, undefined);
  assert.equal(byBib(withDq, 'F2').rank, 1);
  assert.equal(byBib(withDq, 'F3').rank, 2);
  assert.equal(byBib(withDq, 'F4').rank, 3);

  // Reinstate F1 via newer __reinstate__, then DQ again later (repeated organizer toggle)
  const reinstated = computeResults(race.checkpoints, [
    ...reads,
    { bibNumber: 'F1', checkpointId: '__dq__', chipId: 'Course cut', timestamp: time(25) },
    { bibNumber: 'F1', checkpointId: '__reinstate__', timestamp: time(26) },
  ], [f1, f2, f3, f4, f5], ageCategories, race);
  assert.equal(byBib(reinstated, 'F1').disqualified, undefined);
  assert.equal(byBib(reinstated, 'F1').rank, 1);

  const reDq = computeResults(race.checkpoints, [
    ...reads,
    { bibNumber: 'F1', checkpointId: '__dq__', chipId: 'Course cut', timestamp: time(25) },
    { bibNumber: 'F1', checkpointId: '__reinstate__', timestamp: time(26) },
    { bibNumber: 'F1', checkpointId: '__dq__', chipId: 'Bib swap', timestamp: time(27) },
  ], [f1, f2, f3, f4, f5], ageCategories, race);
  assert.equal(byBib(reDq, 'F1').disqualified, true);
  assert.equal(byBib(reDq, 'F1').dqReason, 'Bib swap');
  assert.equal(byBib(reDq, 'F2').rank, 1);

  // Also test raceTiming.disqualifiedBibs map + linked sequence withdrawal
  const linked = computeResults(race.checkpoints, [
    read('S', 'finish', 30),
    read('D', 'finish', 70),
  ], [solo, duo], [], { ...race, disqualifiedBibs: { S: 'Early handoff violation' } });
  assert.equal(byBib(linked, 'S').disqualified, true);
  assert.equal(byBib(linked, 'D').sequenceStartTime, undefined);
  assert.equal(byBib(linked, 'D').rank, undefined);
});

test('finishers missing start scan or intermediate checkpoint are flagged for review', () => {
  const checkpoints = [
    { id: 'start', label: 'Start', type: 'start', order: 0 },
    { id: 'mid', label: 'Turnaround 5K', type: 'intermediate', order: 1 },
    { id: 'finish', label: 'Finish', type: 'finish', order: 2 },
  ];
  const a = runner('A');
  const b = runner('B');
  const results = computeResults(checkpoints, [
    read('A', 'start', 1),
    read('A', 'mid', 15),
    read('A', 'finish', 30),
    read('B', 'finish', 28), // Missed Start & Turnaround 5K
  ], [a, b], [], race);

  assert.equal(byBib(results, 'A').missingStartScan, undefined);
  assert.equal(byBib(results, 'A').missingIntermediateLabels, undefined);
  assert.equal(byBib(results, 'B').missingStartScan, true);
  assert.deepEqual(byBib(results, 'B').missingIntermediateLabels, ['Turnaround 5K']);
});

test('broadcast helpers compute pace, gaps, clocks, course telemetry, and shortcut guides', () => {
  assert.equal(computeRunnerPace(1500, 5), '5:00/km');
  assert.equal(computeRunnerPace(1602, 5), '5:20/km');
  assert.equal(computeRunnerPace(undefined, 5), null);
  assert.equal(computeRunnerPace(1500, 0), null);

  assert.equal(formatGapToLeader(1500, 1500), 'LEADER');
  assert.equal(formatGapToLeader(1500, 1611), '+01:51');
  assert.equal(formatGapToLeader(1500, 5402), '+1:05:02');
  assert.equal(formatGapToLeader(1500, 1500.25), '+0.25s');
  assert.equal(formatBroadcastClock(3665), '01:01:05');

  const guide = buildBroadcastShortcutGuide(['5K', '18K', '30K']);
  assert.deepEqual(guide.distanceKeys.map((item) => item.keys), ['0 / A', '1', '2', '3']);
  assert.ok(guide.navigationKeys.some((item) => item.keys === 'Esc'));

  const trailCheckpoints = [
    { id: 'start', label: 'Start', type: 'start', order: 0 },
    { id: 'summit', label: 'Summit CP', type: 'intermediate', order: 1 },
    { id: 'finish', label: 'Finish', type: 'finish', order: 2 },
  ];
  const r1 = runner('101', 'solo', { distance: '18K', gender: 'male' });
  const r2 = runner('102', 'solo', { distance: '18K', gender: 'female' });
  const r3 = runner('103', 'solo', { distance: '18K', gender: 'male' });
  const results = computeResults(trailCheckpoints, [
    { bibNumber: '101', checkpointId: 'start', timestamp: time(0) },
    { bibNumber: '101', checkpointId: 'finish', timestamp: time(90) },
    { bibNumber: '102', checkpointId: 'start', timestamp: time(0) },
    { bibNumber: '102', checkpointId: 'summit', timestamp: time(55) },
    { bibNumber: '103', checkpointId: 'start', timestamp: time(0) },
  ], [r1, r2, r3], [], race);

  const feed = buildBroadcastCourseFeed(results, { ...race, checkpoints: trailCheckpoints }, '18K');
  assert.equal(feed.telemetry.registered, 3);
  assert.equal(feed.telemetry.finished, 1);
  assert.equal(feed.telemetry.onCourse, 2);
  assert.equal(feed.telemetry.approaching, 1);
  assert.equal(feed.approaching[0].result.bibNumber, '102');
  assert.equal(feed.approaching[0].kind, 'approaching');
  assert.equal(feed.approaching[0].checkpointLabel, 'Summit CP');

  const views = buildDistanceDivisionViews(race, results, '18K');
  assert.equal(views[0].results.length, 1);
});

test('broadcast SSR renders 4-place podium + chaser split and pre-finish active telemetry without controls', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const Screen = loadTs(path.join(root, 'src/components/LiveRankingsScreen.tsx')).default;

  const singleDistRace = {
    ...race,
    distances: [{ id: '30k', label: '30K', km: 30, price: 0 }],
    waveStartTimes: { '30K Solo': '2026-10-26T00:00:00Z' },
  };
  const runners6 = Array.from({ length: 6 }, (_, i) =>
    runner(String(3001 + i), 'solo', { distance: '30K', fullName: `Runner ${i + 1}` }),
  );
  const reads6 = runners6.map((p, i) => ({ bibNumber: p.bibNumber, checkpointId: 'finish', timestamp: time(160 + i * 2) }));
  const finishedResults = computeResults(singleDistRace.checkpoints, reads6, runners6, [], singleDistRace);
  const podiumHtml = renderToStaticMarkup(React.createElement(Screen, { race: singleDistRace, results: finishedResults, onClose: () => {} }));
  assert.equal(/<button\b|<select\b|<input\b/i.test(podiumHtml), false);
  assert.equal(podiumHtml.includes('—'), false);
  assert.match(podiumHtml, /Champion/);
  assert.match(podiumHtml, /1st Runner-Up/);
  assert.match(podiumHtml, /2nd Runner-Up/);
  assert.match(podiumHtml, /3rd Runner-Up/);
  assert.match(podiumHtml, /\+02:00/);
  assert.match(podiumHtml, /#5/);
  assert.match(podiumHtml, /#6/);

  const midCheckpoints = [
    { id: 'start', label: 'Start', type: 'start', order: 0 },
    { id: 'cp1', label: 'Pre-Finish', type: 'intermediate', order: 1 },
    { id: 'finish', label: 'Finish', type: 'finish', order: 2 },
  ];
  const activeResults = computeResults(midCheckpoints, [
    { bibNumber: '3001', checkpointId: 'start', timestamp: time(0) },
    { bibNumber: '3001', checkpointId: 'cp1', timestamp: time(85) },
  ], runners6.slice(0, 2), [], { ...singleDistRace, checkpoints: midCheckpoints });
  const preFinishHtml = renderToStaticMarkup(React.createElement(Screen, {
    race: { ...singleDistRace, checkpoints: midCheckpoints },
    results: activeResults,
    onClose: () => {},
  }));
  assert.equal(/<button\b|<select\b|<input\b/i.test(preFinishHtml), false);
  assert.equal(preFinishHtml.includes('—'), false);
  assert.match(preFinishHtml, /On course/);
  assert.match(preFinishHtml, /Approaching splits/);
  assert.match(preFinishHtml, /Pre-Finish/);
});

test('compareReadOrder and compareResultFinishOrder break ties using 7-digit sub-millisecond ticks', () => {
  const { compareResultFinishOrder } = loadTs(path.join(root, 'src/lib/timing.ts'));
  // Same millisecond for both reads of bib S; earlier 7-digit tick has later read id 'z'.
  const results = compute(
    [solo],
    [
      { id: 'a', bibNumber: 'S', checkpointId: 'finish', timestamp: '2026-10-26T00:30:00.1230009Z', createdAt: '2026-10-26T00:30:01Z' },
      { id: 'z', bibNumber: 'S', checkpointId: 'finish', timestamp: '2026-10-26T00:30:00.1230001Z', createdAt: '2026-10-26T00:30:01Z' },
    ],
  );
  assert.equal(byBib(results, 'S').finishReadAt, '2026-10-26T00:30:00.1230001Z');

  // Same elapsed seconds across staggered waves or identical finishReadAt millisecond: earlier sub-ms crossing wins.
  const order = [
    { bibNumber: 'A', splits: [], finishReadAt: '2026-10-26T00:30:00.1230009Z', finishReadRecordedAt: '2026-10-26T00:30:01Z' },
    { bibNumber: 'Z', splits: [], finishReadAt: '2026-10-26T00:30:00.1230001Z', finishReadRecordedAt: '2026-10-26T00:30:01Z' },
  ].sort(compareResultFinishOrder);
  assert.deepEqual(order.map((r) => r.bibNumber), ['Z', 'A']);
});

test('buildChipReadId creates deterministic <= 64-char safe IDs for long RFID bridge events and special bibs', () => {
  const { buildChipReadId } = loadTs(path.join(root, 'src/lib/chipReadId.ts'));
  const raceId = 'A9bC8dE7fG6hJ5kL4mN3'; // 20-char Firestore race ID
  const checkpointId = 'cp_1764680000000';
  const bridgeEventId = 'e1a2b3c4d5e6f708192a3b4c5d6e7f80'; // 32-char .NET Guid("N")
  const id1 = buildChipReadId({ raceId, bibNumber: '10 / 209', checkpointId, uniqueSuffix: bridgeEventId });
  const id2 = buildChipReadId({ raceId, bibNumber: '10 / 209', checkpointId, uniqueSuffix: bridgeEventId });
  const id3 = buildChipReadId({ raceId, bibNumber: '10 / 209', checkpointId, uniqueSuffix: 'f1a2b3c4d5e6f708192a3b4c5d6e7f80' });
  assert.equal(id1, id2);
  assert.notEqual(id1, id3);
  assert.ok(id1.length >= 16 && id1.length <= 64, `Expected <= 64 chars, got ${id1.length}`);
  assert.match(id1, /^[a-zA-Z0-9_-]{1,64}$/);
});

test('timestampTicks, elapsedTicks, and formatElapsedTicks handle 9-digit fractions, lowercase z, and BigInt exactness', () => {
  const { timestampTicks, elapsedTicks, formatElapsedTicks, formatElapsed } = loadTs(path.join(root, 'src/lib/preciseTime.ts'));
  assert.equal(typeof elapsedTicks, 'function');
  assert.equal(typeof formatElapsedTicks, 'function');

  const tStart = timestampTicks('2026-10-26T00:00:00.000000100z');
  const tFinish = timestampTicks('2026-10-26T00:30:00.123456789Z');
  assert.notEqual(tStart, undefined);
  assert.notEqual(tFinish, undefined);

  const delta = elapsedTicks('2026-10-26T00:00:00.000000100z', '2026-10-26T00:30:00.123456789Z');
  assert.equal(delta, tFinish - tStart);
  assert.equal(formatElapsedTicks(delta), '00:30:0012345');
  assert.equal(formatElapsed(-5), '00:00:0000000');
  assert.equal(formatElapsed(Number.NaN), '00:00:0000000');
});

test('timing engine handles monotonic sequence ties, case-insensitive bibs, pre-start finish reads, implausible pace, and tied overall podium exclusions', () => {
  const { computeResults, compareReadOrder } = loadTs(path.join(root, 'src/lib/timing.ts'));
  const checkpoints = [
    { id: 'start', label: 'Start', order: 1, type: 'start' },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish' },
  ];
  const baseRace = {
    id: 'race_p2',
    checkpoints,
    waveStartTimes: { '10K': '2026-10-26T00:00:00.0000000Z' },
    distances: ['10K'],
    ageCategories: [{ id: 'open', label: 'Open', minAge: 18, maxAge: 99, gender: 'male' }],
  };

  // 1. Monotonic + readerSequence breaks ties when wall-clock ISO timestamps match.
  const order = [
    { id: 'r_late_id_but_earlier_seq', bibNumber: '101', checkpointId: 'finish', timestamp: '2026-10-26T00:35:00.0000000Z', monotonicTicks: '2000', readerSequence: 2, source: 'rfid-bridge', recordedBy: 'system', raceId: 'race_p2', createdAt: '2026-10-26T00:35:01Z' },
    { id: 'z_early_seq', bibNumber: '101', checkpointId: 'finish', timestamp: '2026-10-26T00:35:00.0000000Z', monotonicTicks: '1000', readerSequence: 1, source: 'rfid-bridge', recordedBy: 'system', raceId: 'race_p2', createdAt: '2026-10-26T00:35:01Z' },
  ].sort(compareReadOrder);
  assert.equal(order[0].id, 'z_early_seq');

  // 2. Case-insensitive bib matching + pre-start finish scan ignored + implausible pace flagged.
  const runners = [
    { uid: 'u1', raceId: 'race_p2', fullName: 'Runner One', bibNumber: 'A-101', distance: '10K', gender: 'male', age: 25, entryCategory: 'solo', createdAt: '2026-10-26T00:00:00Z' },
    { uid: 'u2', raceId: 'race_p2', fullName: 'Runner Two', bibNumber: 'A-102', distance: '10K', gender: 'male', age: 25, entryCategory: 'solo', createdAt: '2026-10-26T00:00:00Z' },
    { uid: 'u3', raceId: 'race_p2', fullName: 'Runner Three', bibNumber: 'A-103', distance: '10K', gender: 'male', age: 25, entryCategory: 'solo', createdAt: '2026-10-26T00:00:00Z' },
    { uid: 'u4', raceId: 'race_p2', fullName: 'Runner Four', bibNumber: 'A-104', distance: '10K', gender: 'male', age: 25, entryCategory: 'solo', createdAt: '2026-10-26T00:00:00Z' },
    { uid: 'u5', raceId: 'race_p2', fullName: 'Runner Five', bibNumber: 'A-105', distance: '10K', gender: 'male', age: 25, entryCategory: 'solo', createdAt: '2026-10-26T00:00:00Z' },
  ];
  const reads = [
    // A-101 crossed finish mat during warmup at 23:55Z before 00:00Z gun, then finished at 00:40Z using lowercase bib
    { id: 'c_pre', raceId: 'race_p2', bibNumber: 'a-101', checkpointId: 'finish', timestamp: '2026-10-25T23:55:00.0000000Z', source: 'rfid-bridge', recordedBy: 'system', createdAt: '2026-10-25T23:55:01Z' },
    { id: 'c_real', raceId: 'race_p2', bibNumber: 'a-101', checkpointId: 'finish', timestamp: '2026-10-26T00:40:00.0000000Z', source: 'rfid-bridge', recordedBy: 'system', createdAt: '2026-10-26T00:40:01Z' },
    // A-102 impossibly fast 10K finish (5 minutes = 30s/km < 120s/km) -> flagged implausible + finishReviewRequired
    { id: 'c_fast', raceId: 'race_p2', bibNumber: 'A-102', checkpointId: 'finish', timestamp: '2026-10-26T00:05:00.0000000Z', source: 'manual', recordedBy: 'op1', createdAt: '2026-10-26T00:05:01Z' },
    // A-103 and A-104 tie at exact 3rd overall (after A-102 1st, A-101 2nd) -> BOTH excluded from age-category awards, A-105 wins Open 1st
    { id: 'c_3a', raceId: 'race_p2', bibNumber: 'A-103', checkpointId: 'finish', timestamp: '2026-10-26T00:45:00.0000000Z', source: 'manual', recordedBy: 'op1', createdAt: '2026-10-26T00:45:01Z' },
    { id: 'c_3b', raceId: 'race_p2', bibNumber: 'A-104', checkpointId: 'finish', timestamp: '2026-10-26T00:45:00.0000000Z', source: 'manual', recordedBy: 'op1', createdAt: '2026-10-26T00:45:01Z' },
    { id: 'c_5', raceId: 'race_p2', bibNumber: 'A-105', checkpointId: 'finish', timestamp: '2026-10-26T00:50:00.0000000Z', source: 'manual', recordedBy: 'op1', createdAt: '2026-10-26T00:50:01Z' },
  ];

  const results = computeResults(checkpoints, reads, runners, baseRace.ageCategories, baseRace);
  const r101 = results.find((r) => r.bibNumber === 'A-101');
  assert.equal(r101.finishTime, '00:40:0000000');
  assert.equal(r101.ignoredPreStartFinishReads, 1);

  const r102 = results.find((r) => r.bibNumber === 'A-102');
  assert.equal(r102.implausibleFinishFlag, true);
  assert.equal(r102.finishReviewRequired, true);

  const r103 = results.find((r) => r.bibNumber === 'A-103');
  const r104 = results.find((r) => r.bibNumber === 'A-104');
  const r105 = results.find((r) => r.bibNumber === 'A-105');
  assert.equal(r103.overallRank, 3);
  assert.equal(r104.overallRank, 3);
  assert.equal(r103.categoryRank, undefined);
  assert.equal(r104.categoryRank, undefined);
  assert.equal(r105.categoryRank, 1);
});

test('start-window filtering ignores pre-gun staging reads, accepts 2s horn grace, supports backup start mat, and classifies corral/course fallbacks', () => {
  const { computeResults, selectValidStartRead, getCheckpointsByType } = loadTs(path.join(root, 'src/lib/timing.ts'));
  assert.equal(typeof selectValidStartRead, 'function');
  assert.equal(typeof getCheckpointsByType, 'function');

  const checkpoints = [
    { id: 'checkin', label: 'Corral Check-In', order: 0, type: 'checkin' },
    { id: 'start', label: 'Start Gate', order: 1, type: 'start' },
    { id: 'start-mat', label: 'Start Breakout Mat', order: 2, type: 'start' },
    { id: 'cp5k', label: '5K Turnaround', order: 3, type: 'intermediate' },
    { id: 'finish', label: 'Finish', order: 4, type: 'finish' },
  ];
  assert.deepEqual(getCheckpointsByType(checkpoints, 'start').map((c) => c.id), ['start', 'start-mat']);

  const gunIso = '2026-10-26T00:10:00.000Z';
  const offsetIso = (sec) => new Date(Date.parse(gunIso) + sec * 1000).toISOString();
  const waveRace = {
    id: 'race_start_anti_miss',
    checkpoints,
    waveStartTimes: { '5K Solo': gunIso },
    distances: ['5K'],
  };

  const runners = [
    runner('S-101', 'solo'), // pre-gun read (-30s) + post-gun crossing (+4s)
    runner('S-102', 'solo'), // horn-reaction grace crossing (-1.5s)
    runner('S-103', 'solo'), // only pre-gun read (-30s), missed mat, finished at +25m
    runner('S-104', 'solo'), // missed primary start, captured on backup start-mat (+6s)
    runner('S-105', 'solo'), // scanned on both primary start (+3s) and backup start-mat (+6s) -> primary wins
    runner('S-106', 'solo'), // checked in at corral, wave started, not yet on course -> corral-fallback
    runner('S-107', 'solo'), // checked in + intermediate split, missed start -> course-fallback
    runner('S-108', 'solo'), // no check-in, no scans -> pending
  ];

  const reads = [
    { id: 'r1_pre', raceId: waveRace.id, bibNumber: 'S-101', checkpointId: 'start', timestamp: offsetIso(-30), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(-30) },
    { id: 'r1_go', raceId: waveRace.id, bibNumber: 'S-101', checkpointId: 'start', timestamp: offsetIso(4), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(4) },
    { id: 'r1_fin', raceId: waveRace.id, bibNumber: 'S-101', checkpointId: 'finish', timestamp: offsetIso(1504), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1504) },

    { id: 'r2_grace', raceId: waveRace.id, bibNumber: 'S-102', checkpointId: 'start', timestamp: offsetIso(-1.5), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(-1.5) },
    { id: 'r2_fin', raceId: waveRace.id, bibNumber: 'S-102', checkpointId: 'finish', timestamp: offsetIso(1500), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1500) },

    { id: 'r3_pre', raceId: waveRace.id, bibNumber: 'S-103', checkpointId: 'start', timestamp: offsetIso(-30), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(-30) },
    { id: 'r3_fin', raceId: waveRace.id, bibNumber: 'S-103', checkpointId: 'finish', timestamp: offsetIso(1500), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1500) },

    { id: 'r4_mat', raceId: waveRace.id, bibNumber: 'S-104', checkpointId: 'start-mat', timestamp: offsetIso(6), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(6) },
    { id: 'r4_fin', raceId: waveRace.id, bibNumber: 'S-104', checkpointId: 'finish', timestamp: offsetIso(1506), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1506) },

    { id: 'r5_pri', raceId: waveRace.id, bibNumber: 'S-105', checkpointId: 'start', timestamp: offsetIso(3), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(3) },
    { id: 'r5_mat', raceId: waveRace.id, bibNumber: 'S-105', checkpointId: 'start-mat', timestamp: offsetIso(6), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(6) },
    { id: 'r5_fin', raceId: waveRace.id, bibNumber: 'S-105', checkpointId: 'finish', timestamp: offsetIso(1503), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1503) },

    { id: 'r6_chk', raceId: waveRace.id, bibNumber: 'S-106', checkpointId: 'checkin', timestamp: offsetIso(-900), source: 'manual', recordedBy: 'op', createdAt: offsetIso(-900) },

    { id: 'r7_chk', raceId: waveRace.id, bibNumber: 'S-107', checkpointId: 'checkin', timestamp: offsetIso(-900), source: 'manual', recordedBy: 'op', createdAt: offsetIso(-900) },
    { id: 'r7_5k', raceId: waveRace.id, bibNumber: 'S-107', checkpointId: 'cp5k', timestamp: offsetIso(800), source: 'gps-checkpoint', recordedBy: 'u_s107', createdAt: offsetIso(800) },
  ];

  const results = computeResults(checkpoints, reads, runners, [], waveRace);
  const s101 = byBib(results, 'S-101');
  assert.equal(s101.chipTime, '00:25:0000000');
  assert.equal(s101.gunTime, '00:25:0400000');
  assert.equal(s101.ignoredPreGunStartReads, 1);
  assert.equal(s101.startStatus, 'scanned');
  assert.equal(s101.missingStartScan, undefined);

  const s102 = byBib(results, 'S-102');
  assert.equal(s102.chipTime, '00:25:0150000');
  assert.equal(s102.ignoredPreGunStartReads, undefined);
  assert.equal(s102.startStatus, 'scanned');

  const s103 = byBib(results, 'S-103');
  assert.equal(s103.chipTime, undefined);
  assert.equal(s103.finishTime, '00:25:0000000');
  assert.equal(s103.ignoredPreGunStartReads, 1);
  assert.equal(s103.missingStartScan, true);
  assert.equal(s103.startStatus, 'course-fallback');

  const s104 = byBib(results, 'S-104');
  assert.equal(s104.chipTime, '00:25:0000000');
  assert.equal(s104.missingStartScan, undefined);
  assert.equal(s104.startStatus, 'scanned');

  const s105 = byBib(results, 'S-105');
  assert.equal(s105.chipTime, '00:25:0000000');
  assert.equal(s105.splits.find((s) => s.checkpointId === 'start')?.timestamp, offsetIso(3));

  const s106 = byBib(results, 'S-106');
  assert.equal(s106.corralVerified, true);
  assert.equal(s106.startStatus, 'corral-fallback');

  const s107 = byBib(results, 'S-107');
  assert.equal(s107.corralVerified, true);
  assert.equal(s107.startStatus, 'course-fallback');

  const s108 = byBib(results, 'S-108');
  assert.equal(s108.corralVerified, undefined);
  assert.equal(s108.startStatus, 'pending');

  // Legacy race without gun/wave start times keeps earliest read behavior
  const legacy = computeResults(checkpoints, [
    { id: 'leg_1', raceId: 'legacy', bibNumber: 'S-101', checkpointId: 'start', timestamp: offsetIso(-30), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(-30) },
    { id: 'leg_2', raceId: 'legacy', bibNumber: 'S-101', checkpointId: 'start', timestamp: offsetIso(4), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(4) },
    { id: 'leg_3', raceId: 'legacy', bibNumber: 'S-101', checkpointId: 'finish', timestamp: offsetIso(1500), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1500) },
  ], [runner('S-101', 'solo')], []);
  assert.equal(byBib(legacy, 'S-101').chipTime, '00:25:3000000');
  assert.equal(byBib(legacy, 'S-101').startStatus, 'scanned');
});

test('staged future waves and check-in scans do not mark runners started or on course', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const Screen = loadTs(path.join(root, 'src/components/LiveRankingsScreen.tsx')).default;

  const baseMs = Date.now();
  const futureIso = (hours) => new Date(baseMs + hours * 3600_000).toISOString();
  const trailCheckpoints = [
    { id: 'checkin', label: 'Check-In', type: 'checkin', order: 0 },
    { id: 'start', label: 'Start', type: 'start', order: 1 },
    { id: 'cp1', label: 'Aid Station', type: 'intermediate', order: 2 },
    { id: 'finish', label: 'Finish', type: 'finish', order: 3 },
  ];
  const stagedRace = {
    id: 'asturias-staged',
    name: 'ASTURIAS TRAIL QUEST',
    date: '2026-12-06',
    checkpoints: trailCheckpoints,
    distances: [
      { id: 'd-30k', label: '30K', km: 30, price: 0 },
      { id: 'd-15k', label: '15K', km: 15, price: 0 },
      { id: 'd-8k', label: '8K', km: 8, price: 0 },
    ],
    gunStartTime: futureIso(3),
    waveStartTimes: {
      '30K Solo': futureIso(3),
      '15K Solo': futureIso(5),
      '8K Solo': futureIso(6),
    },
  };
  const r30 = runner('30-001', 'solo', { distance: '30K', fullName: 'Thirty Runner' });
  const r15 = runner('15-001', 'solo', { distance: '15K', fullName: 'Fifteen Runner' });
  const r8 = runner('8-001', 'solo', { distance: '8K', fullName: 'Maria Ana Ababan' });
  const stagedReads = [
    { id: 'chk_1', raceId: stagedRace.id, bibNumber: '8-001', checkpointId: 'checkin', timestamp: new Date(baseMs - 120_000).toISOString(), source: 'manual', recordedBy: 'op', createdAt: new Date(baseMs - 120_000).toISOString() },
    { id: 'pre_30', raceId: stagedRace.id, bibNumber: '30-001', checkpointId: 'start', timestamp: new Date(baseMs - 60_000).toISOString(), source: 'rfid-bridge', recordedBy: 'op', createdAt: new Date(baseMs - 60_000).toISOString() },
  ];
  const results = computeResults(trailCheckpoints, stagedReads, [r30, r15, r8], [], stagedRace);

  // 1. Staged future waves & check-in only
  const feedPreGun = buildBroadcastCourseFeed(results, stagedRace, 'all', baseMs);
  assert.equal(feedPreGun.telemetry.registered, 3);
  assert.equal(feedPreGun.telemetry.checkedIn, 1);
  assert.equal(feedPreGun.telemetry.started, 0);
  assert.equal(feedPreGun.telemetry.onCourse, 0);
  assert.equal(feedPreGun.telemetry.approaching, 0);
  assert.equal(feedPreGun.activeOnCourse.length, 0);
  assert.equal(feedPreGun.checkedInEntries.length, 1);
  assert.equal(feedPreGun.checkedInEntries[0].kind, 'checked-in');
  assert.equal(feedPreGun.checkedInEntries[0].result.bibNumber, '8-001');

  // 2. Staggered multi-wave transition (after 30K start, before 15K and 8K starts)
  const midWaveMs = baseMs + 4 * 3600_000;
  const feedMidAll = buildBroadcastCourseFeed(results, stagedRace, 'all', midWaveMs);
  assert.equal(feedMidAll.telemetry.started, 1);
  assert.equal(feedMidAll.telemetry.onCourse, 1);
  assert.equal(feedMidAll.activeOnCourse[0].result.bibNumber, '30-001');

  const feedMid15 = buildBroadcastCourseFeed(results, stagedRace, '15K', midWaveMs);
  assert.equal(feedMid15.telemetry.started, 0);
  assert.equal(feedMid15.telemetry.onCourse, 0);

  const feedMid8 = buildBroadcastCourseFeed(results, stagedRace, '8K', midWaveMs);
  assert.equal(feedMid8.telemetry.started, 0);
  assert.equal(feedMid8.telemetry.onCourse, 0);
  assert.equal(feedMid8.telemetry.checkedIn, 1);

  // 3. Check-in-only race without explicit start checkpoint
  const checkinOnlyCheckpoints = [
    { id: 'checkin', label: 'Check-In', type: 'checkin', order: 0 },
    { id: 'finish', label: 'Finish', type: 'finish', order: 1 },
  ];
  const checkinOnlyRace = { ...stagedRace, checkpoints: checkinOnlyCheckpoints, gunStartTime: undefined, waveStartTimes: {} };
  const checkinOnlyResults = computeResults(checkinOnlyCheckpoints, [stagedReads[0]], [r8], [], checkinOnlyRace);
  const checkinOnlyFeed = buildBroadcastCourseFeed(checkinOnlyResults, checkinOnlyRace, 'all', baseMs);
  assert.equal(checkinOnlyFeed.telemetry.checkedIn, 1);
  assert.equal(checkinOnlyFeed.telemetry.started, 0);
  assert.equal(checkinOnlyFeed.telemetry.onCourse, 0);

  // 4. LiveRankingsScreen SSR with future scheduled waves
  const ssrHtml = renderToStaticMarkup(React.createElement(Screen, {
    race: stagedRace,
    results,
    onClose: () => {},
  }));
  assert.equal(ssrHtml.includes('—'), false);
  assert.match(ssrHtml, /Scheduled/);
  assert.equal(/Gun started/.test(ssrHtml), false);
  assert.match(ssrHtml, /Checked in/);
  assert.equal(/Awaiting first finisher/.test(ssrHtml), false);
});

test('5s horn grace accepts -4s start scan while ignoring -30s, and RFID crossing upgrades corral-gun-start fallback', () => {
  const { computeResults, selectValidStartRead } = loadTs(path.join(root, 'src/lib/timing.ts'));
  const checkpoints = [
    { id: 'checkin', label: 'Check-In', order: 0, type: 'checkin' },
    { id: 'start', label: 'Start', order: 1, type: 'start' },
    { id: 'finish', label: 'Finish', order: 2, type: 'finish' },
  ];
  const gunIso = '2026-12-06T00:00:00.000Z';
  const offsetIso = (sec) => new Date(Date.parse(gunIso) + sec * 1000).toISOString();
  const race = {
    id: 'race_corral_upgrade',
    checkpoints,
    waveStartTimes: { '30K Solo': gunIso },
    distances: ['30K'],
  };

  const runners = [
    runner('30-001', 'solo', { distance: '30K' }), // -30s ignored, -4s accepted within 5s grace
    runner('30-002', 'solo', { distance: '30K' }), // started via corral-gun-start only
    runner('30-003', 'solo', { distance: '30K' }), // corral-gun-start + recovered RFID crossing at +7s -> RFID wins
  ];

  const reads = [
    { id: 'r1_pre', raceId: race.id, bibNumber: '30-001', checkpointId: 'start', timestamp: offsetIso(-30), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(-30) },
    { id: 'r1_grace4', raceId: race.id, bibNumber: '30-001', checkpointId: 'start', timestamp: offsetIso(-4), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(-4) },
    { id: 'r1_fin', raceId: race.id, bibNumber: '30-001', checkpointId: 'finish', timestamp: offsetIso(1496), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1496) },

    { id: 'r2_corral_gun', raceId: race.id, bibNumber: '30-002', checkpointId: 'start', timestamp: gunIso, clockSource: 'corral-gun-start', source: 'manual', recordedBy: 'op', createdAt: gunIso },
    { id: 'r2_fin', raceId: race.id, bibNumber: '30-002', checkpointId: 'finish', timestamp: offsetIso(1500), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1500) },

    { id: 'r3_corral_gun', raceId: race.id, bibNumber: '30-003', checkpointId: 'start', timestamp: gunIso, clockSource: 'corral-gun-start', source: 'manual', recordedBy: 'op', createdAt: gunIso },
    { id: 'r3_rfid', raceId: race.id, bibNumber: '30-003', checkpointId: 'start', timestamp: offsetIso(7), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(7) },
    { id: 'r3_fin', raceId: race.id, bibNumber: '30-003', checkpointId: 'finish', timestamp: offsetIso(1507), source: 'rfid-bridge', recordedBy: 'op', createdAt: offsetIso(1507) },
  ];

  const directSelect = selectValidStartRead(
    [reads[5], reads[6]],
    gunIso,
  );
  assert.equal(directSelect.validStartRead?.id, 'r3_rfid');

  const results = computeResults(checkpoints, reads, runners, [], race);

  const r1 = byBib(results, '30-001');
  assert.equal(r1.startStatus, 'scanned');
  assert.equal(r1.ignoredPreGunStartReads, 1);
  assert.equal(r1.chipTime, '00:25:0000000');

  const r2 = byBib(results, '30-002');
  assert.equal(r2.startStatus, 'scanned');
  assert.equal(r2.gunTime, '00:25:0000000');
  assert.equal(r2.chipTime, '00:25:0000000');

  const r3 = byBib(results, '30-003');
  assert.equal(r3.startStatus, 'scanned');
  assert.equal(r3.chipTime, '00:25:0000000');
  assert.equal(r3.gunTime, '00:25:0700000');
  assert.equal(r3.splits.find((s) => s.checkpointId === 'start')?.timestamp, offsetIso(7));
});
