import type { HourlyRow } from '../src/types.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getDateWindow, aggregateWindow } from '../src/daily-window.js';

function hour(date: string, h: number, values: Partial<HourlyRow> = {}): HourlyRow {
  return { startTime: Date.parse(`${date}T${String(h).padStart(2,'0')}:00:00Z`),
    temperatureC: 20, precipitationMm: 0, windKmh: 10, snowDepthM: 0.4, waveHeightM: 1, ...values };
}
const window = () => Array.from({ length: 9 }, (_, i) => hour('2026-12-13', i + 9));

test('seven dates start at destination today across year/month rollover', () => {
  assert.deepEqual(getDateWindow(new Date('2026-12-31T20:00:00Z'), 'Asia/Kolkata'),
    ['2027-01-01','2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-07']);
  assert.equal(getDateWindow(new Date('2026-12-13T01:00:00Z'), 'America/Los_Angeles')[0], '2026-12-12');
});

test('calendar dates stay unique across spring and autumn DST changes', () => {
  for (const start of ['2026-03-07','2026-10-31']) {
    const dates = getDateWindow(new Date(`${start}T12:00:00Z`), 'America/New_York');
    assert.equal(dates.length, 7);
    assert.equal(new Set(dates).size, 7);
    assert.equal(dates[0], start);
    assert.equal(dates[6], start === '2026-03-07' ? '2026-03-13' : '2026-11-06');
  }
});

test('aggregates exactly nine normalized hour intervals from 09:00 inclusive to 18:00 exclusive', () => {
  const rows = window();
  rows[0] = hour('2026-12-13', 9, { temperatureC: 11, precipitationMm: 1, windKmh: 30, snowDepthM: 0.1, waveHeightM: 3 });
  rows.push(hour('2026-12-13', 8, { precipitationMm: 100 }), hour('2026-12-13', 18, { windKmh: 100 }));
  const before = structuredClone(rows);
  const result = aggregateWindow(rows.toReversed(), '2026-12-13', 'UTC');
  assert.deepEqual(result, { meanTemperatureC: 19, totalPrecipitationMm: 1, maxWindKmh: 30, minSnowDepthM: 0.1, maxWaveHeightM: 3 });
  assert.deepEqual(rows, before);
});

test('groups UTC instants by destination time, including half-hour offsets', () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ ...hour('2026-12-13', 9), startTime: Date.parse('2026-12-13T03:30:00Z') + i * 3600000 }));
  assert.equal(aggregateWindow(rows, '2026-12-13', 'Asia/Kolkata').meanTemperatureC, 20);
});

test('uses changed IANA offset after a DST transition for the activity window', () => {
  for (const [day, startUtc] of [['2026-03-07',14],['2026-03-08',13],['2026-11-01',14]] as const) {
    const rows = Array.from({ length: 9 }, (_, i) => hour(day, startUtc + i));
    assert.equal(aggregateWindow(rows, day, 'America/New_York').meanTemperatureC, 20);
  }
});

test('missing or duplicate hour intervals cannot masquerade as complete coverage', () => {
  for (const rows of [window().slice(1), [...window(), window()[0]], []]) {
    assert.ok(Object.values(aggregateWindow(rows, '2026-12-13', 'UTC')).every(value => value === null));
  }
});

test('missing or invalid measurements only invalidate dependent daily metrics', () => {
  for (const value of [null, NaN, -1, '0.3']) {
    const rows = window(); rows[3].snowDepthM = value as number | null; // Deliberately malformed runtime input.
    const result = aggregateWindow(rows, '2026-12-13', 'UTC');
    assert.equal(result.minSnowDepthM, null);
    assert.equal(result.meanTemperatureC, 20);
    assert.equal(result.maxWaveHeightM, 1);
  }
});

test('rejects invalid clock/timezone and malformed normalized timestamps', () => {
  assert.throws(() => getDateWindow(new Date('bad'), 'UTC'), RangeError);
  assert.throws(() => getDateWindow(new Date(), 'not/a/timezone'), RangeError);
  assert.throws(() => getDateWindow(new Date(), undefined as unknown as string), RangeError);
  assert.throws(() => aggregateWindow([{ startTime: NaN }], '2026-12-13', 'UTC'), RangeError);
});
