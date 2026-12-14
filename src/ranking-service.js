import { validateLocationInput, classifyLocationMatches } from './location-contract.js';
import { getDateWindow } from './daily-window.js';
import { buildRankings } from './ranking.js';
import { ACTIVITIES, scoreActivity } from './scoring.js';
import { ServiceError } from './errors.js';

const HOUR = 3600000;
const SEARCH_TTL = 7 * 24 * HOUR;
const NOT_FOUND_TTL = 10 * 60000;
const BACKOFF = 30000;
const fresh = (entry, time) => entry && entry.fetchedAt <= time && entry.expiresAt > time;

/** Database-agnostic application policy. Inject a repository, provider client, and clock. */
export function createRankingService({ repository, client, now = () => new Date(), applicabilityFor = () => ({}) }) {
  const inFlight = new Map();
  const failures = new Map();
  const time = () => now().getTime();

  async function storage(method, ...args) {
    try { return await repository[method](...args); }
    catch (cause) { throw new ServiceError('STORAGE_ERROR', 'Persistent storage is unavailable.', { cause }); }
  }

  function shared(key, operation) {
    if (inFlight.has(key)) return inFlight.get(key);
    const promise = Promise.resolve().then(operation).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  }

  async function upstream(key, operation) {
    const prior = failures.get(key);
    if (prior && prior.retryAt > time()) throw prior.error;
    failures.delete(key);
    try { return await operation(); }
    catch (cause) {
      const error = cause instanceof ServiceError ? cause
        : new ServiceError(cause.code ?? 'UPSTREAM_UNAVAILABLE', 'Weather provider is unavailable.', { cause, retryAfterMs: cause.retryAfterMs });
      failures.set(key, { error, retryAt: time() + Math.max(BACKOFF, error.retryAfterMs ?? 0) });
      throw error;
    }
  }

  async function resolve(input) {
    const key = JSON.stringify([input.city.normalize('NFC').toLowerCase(), input.countryCode]);
    return shared(`search:${key}`, async () => {
      const saved = await storage('getSearch', key);
      if (fresh(saved, time())) return classifyLocationMatches(saved.candidates);
      const candidates = await upstream(`search:${key}`, () => client.geocode(input));
      const fetchedAt = time();
      await storage('putSearch', { key, candidates, fetchedAt, expiresAt: fetchedAt + (candidates.length ? SEARCH_TTL : NOT_FOUND_TTL) });
      return classifyLocationMatches(candidates);
    });
  }

  async function forecast(location, source, dates) {
    const configKey = JSON.stringify([client.version, location.latitude, location.longitude, location.timeZone, source]);
    const key = JSON.stringify([location.id, source, configKey, dates[0], dates.at(-1)]);
    return shared(`forecast:${key}`, async () => {
      const saved = await storage('getForecast', location.id, source);
      // Known holes from a successful response are reused until expiry, not fetched on every request.
      if (fresh(saved, time()) && time() - saved.fetchedAt < HOUR && saved.configKey === configKey
        && dates.every(date => saved.requestedDates.includes(date))) return saved;
      const data = await upstream(`forecast:${key}`, () => client.forecast({ location, source, dates }));
      const fetchedAt = time();
      const snapshot = { ...data, locationId: location.id, configKey, fetchedAt, expiresAt: fetchedAt + HOUR };
      await storage('putForecast', snapshot);
      return snapshot;
    });
  }

  return {
    async rank(rawInput) {
      const validation = validateLocationInput(rawInput);
      if (!validation.ok) throw new ServiceError('BAD_USER_INPUT', 'Invalid location input.', { issues: validation.error.issues });
      const evaluationTime = now();
      for (const [key, failure] of failures) if (failure.retryAt <= evaluationTime.getTime()) failures.delete(key);
      const resolution = await resolve(validation.value);
      if (resolution.status !== 'RESOLVED') return resolution;
      const location = resolution.location;
      const dates = getDateWindow(evaluationTime, location.timeZone);
      // Resolve asynchronous evidence before fetching/checking forecast freshness.
      const applicability = await applicabilityFor(location);
      const sourceNames = ['weather', 'marine'];
      const settled = await Promise.allSettled(sourceNames.map(source => forecast(location, source, dates)));
      const usable = {};
      const sources = {};
      for (let index = 0; index < sourceNames.length; index++) {
        const source = sourceNames[index];
        const outcome = settled[index];
        if (outcome.status === 'rejected' && outcome.reason.code === 'STORAGE_ERROR') throw outcome.reason;
        if (outcome.status === 'fulfilled' && fresh(outcome.value, time())) {
          usable[source] = outcome.value;
          sources[source] = { status: 'FRESH', fetchedAt: outcome.value.fetchedAt, expiresAt: outcome.value.expiresAt,
            requestedDates: outcome.value.requestedDates, grid: outcome.value.grid };
        } else sources[source] = { status: 'UNAVAILABLE', code: outcome.status === 'rejected' ? outcome.reason.code : 'EXPIRED_DURING_REQUEST' };
      }
      // All four weather ratings need land data (at least wind); marine alone cannot rank them.
      if (!usable.weather) throw new ServiceError('UPSTREAM_UNAVAILABLE', 'No fresh land forecast is available.');
      const marineByTime = new Map((usable.marine?.hourly ?? []).map(row => [row.startTime, row.waveHeightM]));
      const hourly = usable.weather.hourly.map(row => ({ ...row, waveHeightM: marineByTime.get(row.startTime) ?? null }));
      const ranking = buildRankings({ timeZone: location.timeZone, hourly, applicability, now: () => evaluationTime });
      // Check measurement usability independently of geographic applicability.
      const hasUsableWeather = ranking.days.some(day => ACTIVITIES.some(activity => scoreActivity(activity, day.metrics, 'APPLICABLE').status === 'SCORED'));
      if (!hasUsableWeather) throw new ServiceError('UPSTREAM_UNAVAILABLE', 'No usable weather measurements are available.');
      // Coverage is independent of whether an activity can be assessed geographically.
      const gaps = ranking.days.some(day => Object.values(day.metrics).some(value => value === null));
      return { status: !usable.marine || gaps ? 'PARTIAL' : 'OK', location, sources, ranking };
    },
  };
}
