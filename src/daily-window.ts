import type { HourlyRow, DailyMetrics } from './types.js';
const HOUR = 60 * 60 * 1000;

function formatter(timeZone: string) {
  if (typeof timeZone !== 'string' || !timeZone.trim()) throw new RangeError('Destination timezone is required.');
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
}

function localParts(format: Intl.DateTimeFormat, instant: Date | number) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
}

/** Return seven local calendar dates, not seven successive 24-hour instants. */
export function getDateWindow(now: Date, timeZone: string) {
  const { date } = localParts(formatter(timeZone), now);
  const calendarDate = new Date(`${date}T12:00:00Z`);
  return Array.from({ length: 7 }, (_, index) => {
    const next = new Date(calendarDate);
    next.setUTCDate(next.getUTCDate() + index);
    return next.toISOString().slice(0, 10);
  });
}

/**
 * Aggregate normalized hourly intervals [startTime, startTime + 1 hour).
 * startTime is UTC epoch milliseconds, aligned to destination-local whole hours.
 * Each row's measurements represent that interval; precipitation is its total.
 * The provider adapter must shift preceding-hour accumulations before calling.
 * Require one interval for each local hour 09..17; never infer missing values.
 * Unusual offset changes inside the window produce unavailable metrics if the
 * nine civil-hour intervals are not unique, aligned, and contiguous in real time.
 */
export function aggregateWindow(hourly: readonly HourlyRow[], date: string, timeZone: string): DailyMetrics {
  const format = formatter(timeZone);
  const hours: HourlyRow[][] = Array.from({ length: 9 }, () => []);
  let misaligned = false;
  for (const row of hourly) {
    if (!Number.isFinite(row.startTime) || !Number.isFinite(new Date(row.startTime).getTime())) {
      throw new RangeError('Hourly startTime must be a valid UTC epoch-millisecond timestamp.');
    }
    const local = localParts(format, row.startTime);
    if (local.date !== date || local.hour < 9 || local.hour >= 18) continue;
    if (local.minute !== 0 || local.second !== 0 || row.startTime % 1000 !== 0) misaligned = true;
    hours[local.hour - 9].push(row);
  }
  const rows = hours.map(matches => matches[0]);
  const complete = !misaligned && hours.every(matches => matches.length === 1)
    && rows.every((row, index) => index === 0 || row.startTime - rows[index - 1].startTime === HOUR);

  const aggregate = (field: keyof HourlyRow, reduce: (values: number[]) => number, allowNegative = false) => {
    if (!complete) return null;
    const values = rows.map(row => row[field]);
    if (!values.every((value): value is number => typeof value === 'number' && Number.isFinite(value) && (allowNegative || value >= 0))) return null;
    return reduce(values);
  };
  return {
    meanTemperatureC: aggregate('temperatureC', values => values.reduce((sum, value) => sum + value, 0) / values.length, true),
    totalPrecipitationMm: aggregate('precipitationMm', values => values.reduce((sum, value) => sum + value, 0)),
    maxWindKmh: aggregate('windKmh', values => Math.max(...values)),
    minSnowDepthM: aggregate('snowDepthM', values => Math.min(...values)),
    maxWaveHeightM: aggregate('waveHeightM', values => Math.max(...values)),
  };
}
