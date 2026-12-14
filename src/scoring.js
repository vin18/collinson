// Reviewed simple-v2 thresholds. No weights: the poorest factor determines the rating.
const RATINGS = { 1: 'POOR', 2: 'OKAY', 3: 'GOOD' };
const outdoorWind = value => value < 20 ? 3 : value < 40 ? 2 : 1;
const outdoorRules = [
  ['meanTemperatureC', value => value >= 15 && value <= 25 ? 3 : value >= 5 && value <= 35 ? 2 : 1],
  ['totalPrecipitationMm', value => value <= 1 ? 3 : value <= 5 ? 2 : 1],
  ['maxWindKmh', outdoorWind],
];
const rules = {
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

export const ACTIVITIES = Object.freeze(Object.keys(rules).sort());

/**
 * Score normalized daily metrics for one activity. Applicability is explicit
 * caller-supplied evidence, never inferred from weather; missing evidence is unknown.
 * Metrics use Celsius, millimeters, km/h, and meters (including snow depth).
 * @param {string} activity
 * @param {Record<string, number|null>} metrics
 * @param {'APPLICABLE'|'NOT_APPLICABLE'|'UNKNOWN'} [applicability]
 */
export function scoreActivity(activity, metrics, applicability = 'UNKNOWN') {
  if (!Object.hasOwn(rules, activity)) throw new RangeError(`Unknown activity: ${activity}`);
  if (!['APPLICABLE', 'NOT_APPLICABLE'].includes(applicability)) applicability = 'UNKNOWN';
  if (applicability === 'NOT_APPLICABLE') {
    return unscored(activity, applicability, 'NOT_APPLICABLE', [{ code: 'NOT_APPLICABLE' }]);
  }

  const missing = rules[activity].filter(([metric]) => {
    const value = metrics[metric];
    return !Number.isFinite(value) || (metric !== 'meanTemperatureC' && value < 0);
  });
  if (missing.length) {
    return unscored(activity, applicability, 'DATA_UNAVAILABLE', missing.map(([metric]) => ({ code: 'MISSING_OR_INVALID_METRIC', metric })));
  }

  const reasons = rules[activity].map(([metric, evaluate]) => {
    const value = metrics[metric];
    const score = evaluate(value);
    return { metric, value, score, rating: RATINGS[score] };
  });
  const outdoorOrActivityScore = Math.min(...reasons.map(reason => reason.score));
  const score = activity === 'INDOOR_SIGHTSEEING' ? (outdoorOrActivityScore === 1 ? 3 : 2) : outdoorOrActivityScore;
  if (activity === 'INDOOR_SIGHTSEEING') {
    reasons.push({ code: 'INDOOR_ALTERNATIVE', outdoorWeatherRating: RATINGS[outdoorOrActivityScore] });
  }
  return { activity, applicability, status: 'SCORED', score, rating: RATINGS[score], reasons };
}

function unscored(activity, applicability, status, reasons) {
  return { activity, applicability, status, score: null, rating: null, reasons };
}
