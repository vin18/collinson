import type { HourlyRow, ApplicabilityMap, Ranking } from './types.js';
import { getDateWindow, aggregateWindow } from './daily-window.js';
import { ACTIVITIES, scoreActivity } from './scoring.js';

/**
 * Pure ranking orchestration over normalized fixtures/data. The clock is read
 * once; no network, storage, geographic inference, or freshness policy lives here.
 * applicability is a map of activity IDs to APPLICABLE / NOT_APPLICABLE / UNKNOWN.
 */
export function buildRankings({ timeZone, hourly, applicability = {}, now = () => new Date() }: { timeZone: string; hourly: readonly HourlyRow[]; applicability?: ApplicabilityMap; now?: () => Date }): Ranking {
  const evaluatedAt = now();
  const dates = getDateWindow(evaluatedAt, timeZone);
  return {
    timeZone,
    evaluatedAt: evaluatedAt.toISOString(),
    scoringVersion: 'simple-v2',
    window: { start: '09:00', end: '18:00' },
    days: dates.map(date => {
      const metrics = aggregateWindow(hourly, date, timeZone);
      const activities = ACTIVITIES.map(activity => scoreActivity(activity, metrics, applicability[activity]));
      activities.sort((a, b) => (b.score ?? -1) - (a.score ?? -1)
        || (a.activity < b.activity ? -1 : a.activity > b.activity ? 1 : 0));
      return { date, metrics, activities };
    }),
  };
}
