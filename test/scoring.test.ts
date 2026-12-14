import type { Activity, DailyMetrics, Score } from '../src/types.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreActivity } from '../src/scoring.js';

const outdoor = { meanTemperatureC: 20, totalPrecipitationMm: 0, maxWindKmh: 10 };
const skiing = { meanTemperatureC: -5, minSnowDepthM: 0.4, maxWindKmh: 10 };
const surfing = { maxWaveHeightM: 1, maxWindKmh: 10 };
const scored = (activity: Activity, metrics: Partial<DailyMetrics>) => scoreActivity(activity, metrics, 'APPLICABLE');

// Each fixture holds the other factors at Good to isolate exact rule boundaries.
const boundaries: [Activity, Partial<DailyMetrics>, keyof DailyMetrics, [number, Score][]][] = [
  ['OUTDOOR_SIGHTSEEING', outdoor, 'meanTemperatureC', [[4.99,1],[5,2],[14.99,2],[15,3],[25,3],[25.01,2],[35,2],[35.01,1]]],
  ['OUTDOOR_SIGHTSEEING', outdoor, 'totalPrecipitationMm', [[0,3],[1,3],[1.01,2],[5,2],[5.01,1]]],
  ['OUTDOOR_SIGHTSEEING', outdoor, 'maxWindKmh', [[19.99,3],[20,2],[39.99,2],[40,1]]],
  ['SKIING', skiing, 'minSnowDepthM', [[0,1],[0.099,1],[0.1,2],[0.299,2],[0.3,3]]],
  ['SKIING', skiing, 'meanTemperatureC', [[-20.01,1],[-20,2],[-10.01,2],[-10,3],[0,3],[0.01,2],[5,2],[5.01,1]]],
  ['SKIING', skiing, 'maxWindKmh', [[19.99,3],[20,2],[39.99,2],[40,1]]],
  ['SURFING', surfing, 'maxWaveHeightM', [[0.299,1],[0.3,2],[0.499,2],[0.5,3],[2,3],[2.001,2],[3,2],[3.001,1]]],
  ['SURFING', surfing, 'maxWindKmh', [[14.99,3],[15,2],[29.99,2],[30,1]]],
];
for (const [activity, base, metric, cases] of boundaries) {
  test(`${activity}: ${metric} respects exact rating boundaries`, () => {
    for (const [value, expected] of cases) {
      const result = scored(activity, { ...base, [metric]: value });
      assert.equal(result.score, expected, `${metric}=${value}`);
      assert.equal(result.rating, { 1: 'POOR', 2: 'OKAY', 3: 'GOOD' }[expected]);
      assert.equal(result.status, 'SCORED');
      assert.ok(result.reasons.some(reason => reason.metric === metric && reason.value === value));
    }
  });
}

test('one poor factor wins over okay/good factors; no weighted average', () => {
  assert.equal(scored('OUTDOOR_SIGHTSEEING', { ...outdoor, meanTemperatureC: 10, totalPrecipitationMm: 6 }).score, 1);
  assert.equal(scored('SKIING', { ...skiing, minSnowDepthM: 0.2, maxWindKmh: 40 }).score, 1);
});

test('indoor is Okay for Good/Okay outdoor weather and Good for Poor weather', () => {
  for (const [rain, expected] of [[0,2],[2,2],[6,3]]) {
    const result = scored('INDOOR_SIGHTSEEING', { ...outdoor, totalPrecipitationMm: rain });
    assert.equal(result.score, expected);
    assert.ok(result.reasons.length > 0);
  }
});

test('unknown evidence permits weather scoring without claiming availability', () => {
  for (const evidence of [undefined, 'UNKNOWN', 'unrecognized']) {
    const result = scoreActivity('SKIING', skiing, evidence);
    assert.equal(result.applicability, 'UNKNOWN');
    assert.equal(result.status, 'SCORED');
    assert.equal(result.score, 3);
    const missing = scoreActivity('SKIING', {}, evidence);
    assert.equal(missing.status, 'DATA_UNAVAILABLE');
    assert.equal(missing.applicability, 'UNKNOWN');
    assert.equal(missing.score, null);
  }
});

test('known impossible activities remain unscored regardless of weather', () => {
  for (const metrics of [skiing, {}]) {
    const result = scoreActivity('SKIING', metrics, 'NOT_APPLICABLE');
    assert.equal(result.status, 'NOT_APPLICABLE');
    assert.equal(result.applicability, 'NOT_APPLICABLE');
    assert.equal(result.score, null);
  }
  assert.equal(scored('SKIING', skiing).applicability, 'APPLICABLE');
});

test('required missing or invalid data is unscored, even with another poor factor', () => {
  for (const value of [undefined, null, NaN, Infinity, -1, '0.3']) {
    const result = scored('SKIING', { ...skiing, meanTemperatureC: 20, minSnowDepthM: value as number | null | undefined });
    assert.equal(result.status, 'DATA_UNAVAILABLE');
    assert.equal(result.score, null);
  }
  assert.equal(scored('INDOOR_SIGHTSEEING', { ...outdoor, maxWindKmh: null }).status, 'DATA_UNAVAILABLE');
  assert.equal(scored('OUTDOOR_SIGHTSEEING', outdoor).score, 3); // Snow/waves not required.
});

test('zero snow is Poor rather than missing data, and negative temperatures are valid', () => {
  assert.equal(scored('SKIING', { ...skiing, minSnowDepthM: 0 }).score, 1);
  assert.equal(scored('SKIING', skiing).score, 3);
});
