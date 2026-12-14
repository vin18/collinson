import type { Activity, Applicability, DailyMetrics, Rating, Score, RankingReason, ActivityRanking } from './types.js';
// Reviewed simple-v2 thresholds. No weights: the poorest factor determines the rating.
const RATINGS: Record<Score, Rating> = { 1: 'POOR', 2: 'OKAY', 3: 'GOOD' };
const outdoorWind = (value: number): Score => value < 20 ? 3 : value < 40 ? 2 : 1;
type Rule = [keyof DailyMetrics, (value: number) => Score];
const outdoorRules: Rule[] = [
  ['meanTemperatureC', value => value >= 15 && value <= 25 ? 3 : value >= 5 && value <= 35 ? 2 : 1],
  ['totalPrecipitationMm', value => value <= 1 ? 3 : value <= 5 ? 2 : 1],
  ['maxWindKmh', outdoorWind],
];
const rules: Record<Activity, Rule[]> = {
  INDOOR_SIGHTSEEING: outdoorRules,
  OUTDOOR_SIGHTSEEING: outdoorRules,
  SKIING: [
    ['minSnowDepthM', value => value >= 0.3 ? 3 : value >= 0.1 ? 2 : 1],
    ['meanTemperatureC', value => value >= -10 && value <= 0 ? 3 : value >= -20 && value <= 5 ? 2 : 1],
    ['maxWindKmh', outdoorWind],
  ],
  SURFING: [
    ['maxWaveHeightM', value => value >= 0.5 && value <= 2 ? 3 : value >= 0.3 && value <= 3 ? 2 : 1],
    ['maxWindKmh', value => value < 15 ? 3 : value < 30 ? 2 : 1],
  ],
};

export const ACTIVITIES = Object.freeze((Object.keys(rules) as Activity[]).sort());

/**
 * Score normalized daily metrics for one activity. Applicability is explicit
 * caller-supplied evidence, never inferred from weather; missing evidence is unknown.
 * Metrics use Celsius, millimeters, km/h, and meters (including snow depth).
 */
export function scoreActivity(activity: Activity, metrics: Partial<DailyMetrics>, evidence: unknown = 'UNKNOWN'): ActivityRanking {
  if (!Object.hasOwn(rules, activity)) throw new RangeError(`Unknown activity: ${activity}`);
  const applicability: Applicability = evidence === 'APPLICABLE' || evidence === 'NOT_APPLICABLE' ? evidence : 'UNKNOWN';
  if (applicability === 'NOT_APPLICABLE') {
    return unscored(activity, applicability, 'NOT_APPLICABLE', [{ code: 'NOT_APPLICABLE' }]);
  }

  const missing = rules[activity].filter(([metric]) => {
    const value = metrics[metric];
    return typeof value !== 'number' || !Number.isFinite(value) || (metric !== 'meanTemperatureC' && value < 0);
  });
  if (missing.length) {
    return unscored(activity, applicability, 'DATA_UNAVAILABLE', missing.map(([metric]) => ({ code: 'MISSING_OR_INVALID_METRIC', metric })));
  }

  const reasons: RankingReason[] = rules[activity].map(([metric, evaluate]) => {
    const value = metrics[metric]!;
    const score = evaluate(value);
    return { metric, value, score, rating: RATINGS[score] };
  });
  const outdoorOrActivityScore = Math.min(...reasons.map(reason => reason.score!)) as Score;
  const score = activity === 'INDOOR_SIGHTSEEING' ? (outdoorOrActivityScore === 1 ? 3 : 2) : outdoorOrActivityScore;
  if (activity === 'INDOOR_SIGHTSEEING') {
    reasons.push({ code: 'INDOOR_ALTERNATIVE', outdoorWeatherRating: RATINGS[outdoorOrActivityScore] });
  }
  return { activity, applicability, status: 'SCORED', score, rating: RATINGS[score], reasons };
}

function unscored(activity: Activity, applicability: Applicability, status: 'NOT_APPLICABLE' | 'DATA_UNAVAILABLE', reasons: RankingReason[]): ActivityRanking {
  return { activity, applicability, status, score: null, rating: null, reasons };
}
