import type { ApplicabilityMap } from '../src/types.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRankings } from '../src/ranking.js';

const applicability: ApplicabilityMap = { SKIING: 'APPLICABLE', SURFING: 'APPLICABLE', OUTDOOR_SIGHTSEEING: 'APPLICABLE', INDOOR_SIGHTSEEING: 'APPLICABLE' };
const hourly = Array.from({ length: 9 }, (_, i) => ({ startTime: Date.parse('2026-12-13T09:00:00Z') + i * 3600000,
  temperatureC: 20, precipitationMm: 0, windKmh: 10, snowDepthM: 0.4, waveHeightM: 1 }));
const options = { timeZone: 'UTC', hourly, applicability, now: () => new Date('2026-12-13T23:00:00Z') };

test('returns seven chronological days with all four activities and stable scored ordering', () => {
  const result = buildRankings(options);
  assert.equal(result.days.length, 7);
  assert.equal(result.days[0].date, '2026-12-13');
  assert.equal(result.days[6].date, '2026-12-19');
  assert.ok(result.days.every(day => day.activities.length === 4 && new Set(day.activities.map(a => a.activity)).size === 4));
  assert.deepEqual(result.days[0].activities.map(a => [a.activity,a.score]), [
    ['OUTDOOR_SIGHTSEEING',3],['SURFING',3],['INDOOR_SIGHTSEEING',2],['SKIING',1],
  ]);
  assert.equal(result.days[0].metrics.meanTemperatureC, 20); // Whole day still scored at 23:00.
  assert.equal(result.window.start, '09:00');
  assert.equal(result.window.end, '18:00');
  assert.equal(result.scoringVersion, 'simple-v2');
});

test('keeps absent forecast dates unscored without extending the last available forecast', () => {
  const result = buildRankings(options);
  for (const day of result.days.slice(1)) assert.ok(day.activities.every(a => a.status === 'DATA_UNAVAILABLE' && a.score === null));
});

test('default applicability is unknown, not guessed from favorable weather', () => {
  const result = buildRankings({ ...options, applicability: {} });
  assert.ok(result.days[0].activities.every(a => a.applicability === 'UNKNOWN' && a.status === 'SCORED' && a.score !== null));
});

test('applicability is per activity; indoor weather calculation does not depend on outdoor applicability', () => {
  const result = buildRankings({ ...options, applicability: { ...applicability, OUTDOOR_SIGHTSEEING: 'NOT_APPLICABLE', SKIING: 'UNKNOWN' },
    hourly: hourly.map(row => ({ ...row, precipitationMm: 1 })) });
  assert.deepEqual(result.days[0].activities.map(a => [a.activity,a.status,a.score]), [
    ['INDOOR_SIGHTSEEING','SCORED',3],['SURFING','SCORED',3],
    ['SKIING','SCORED',1],['OUTDOOR_SIGHTSEEING','NOT_APPLICABLE',null],
  ]);
});

test('missing marine data does not suppress other rankings', () => {
  const result = buildRankings({ ...options, hourly: hourly.map(row => ({ ...row, waveHeightM: null })) });
  assert.equal(result.days[0].activities.at(-1)!.activity, 'SURFING');
  assert.equal(result.days[0].activities.at(-1)!.status, 'DATA_UNAVAILABLE');
  assert.equal(result.days[0].activities[0].score, 3);
});

test('captures the injected clock once and does not mutate input fixtures', () => {
  let calls = 0;
  const before = structuredClone({ hourly, applicability });
  const result = buildRankings({ ...options, now: () => { calls++; return new Date('2026-12-13T23:59:59Z'); } });
  assert.equal(calls, 1);
  assert.equal(result.evaluatedAt, '2026-12-13T23:59:59.000Z');
  assert.deepEqual({ hourly, applicability }, before);
});
