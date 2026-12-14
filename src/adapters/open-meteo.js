import { ServiceError } from '../errors.js';

const HOUR = 3600000;
const SOURCES = {
  weather: {
    url: 'https://api.open-meteo.com/v1/forecast',
    fields: { temperature_2m: ['temperatureC', '°C'], precipitation: ['precipitationMm', 'mm'], wind_speed_10m: ['windKmh', 'km/h'], snow_depth: ['snowDepthM', 'm'] },
  },
  marine: { url: 'https://marine-api.open-meteo.com/v1/marine', fields: { wave_height: ['waveHeightM', 'm'] } },
};
const invalid = () => new ServiceError('UPSTREAM_INVALID_RESPONSE', 'Open-Meteo returned an invalid response.');
const coordinatesValid = value => Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90 && Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180;

/** Stateless adapter. All response validation happens before data reaches storage. */
export function createOpenMeteoClient({ fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be positive.');

  async function getJson(url) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ServiceError('UPSTREAM_UNAVAILABLE', 'Open-Meteo request timed out.'));
      }, timeoutMs);
    });
    try {
      return await Promise.race([timeout, (async () => {
        const response = await fetchImpl(url, { signal: controller.signal });
        if (!response.ok) {
          // Release an unread error body so the HTTP connection can be reclaimed.
          try { await response.body?.cancel(); } catch { /* Preserve the HTTP failure. */ }
          const retry = response.headers?.get('retry-after');
          const seconds = retry === null || retry === undefined ? NaN : Number(retry);
          const retryAfterMs = Number.isFinite(seconds) ? Math.max(0, seconds * 1000)
            : retry ? Math.max(0, Date.parse(retry) - Date.now()) : 0;
          throw new ServiceError('UPSTREAM_UNAVAILABLE', 'Open-Meteo request failed.', { retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : 0 });
        }
        let data;
        try { data = await response.json(); } catch (cause) { throw new ServiceError('UPSTREAM_INVALID_RESPONSE', 'Open-Meteo returned invalid JSON.', { cause }); }
        if (!data || typeof data !== 'object' || Array.isArray(data) || data.error) throw invalid();
        return data;
      })()]);
    } catch (cause) {
      if (cause instanceof ServiceError) throw cause;
      throw new ServiceError('UPSTREAM_UNAVAILABLE', 'Open-Meteo could not be reached.', { cause });
    } finally { clearTimeout(timer); }
  }

  return {
    // Bump whenever fields, units, request selection, or normalization semantics change.
    version: 'open-meteo-hourly-v1',
    async geocode({ city, countryCode }) {
      const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
      url.search = new URLSearchParams({ name: city, countryCode, count: '100', language: 'en', format: 'json' });
      const data = await getJson(url);
      if (data.results === undefined) return [];
      if (!Array.isArray(data.results)) throw invalid();
      const candidates = new Map();
      for (const candidate of data.results) {
        if (!candidate || typeof candidate !== 'object' || typeof candidate.country_code !== 'string' || !/^[A-Z]{2}$/.test(candidate.country_code)) throw invalid();
        // Never allow a provider result outside the explicitly requested country.
        if (candidate.country_code !== countryCode) continue;
        if (typeof candidate.feature_code !== 'string' || (candidate.admin1 != null && typeof candidate.admin1 !== 'string')) throw invalid();
        if (!candidate.feature_code.startsWith('PPL')) continue;
        if (!Number.isSafeInteger(candidate.id) || candidate.id <= 0 || typeof candidate.name !== 'string' || !candidate.name.trim()
          || !coordinatesValid(candidate) || typeof candidate.timezone !== 'string') throw invalid();
        try { new Intl.DateTimeFormat('en', { timeZone: candidate.timezone }); } catch { throw invalid(); }
        candidates.set(candidate.id, { id: candidate.id, name: candidate.name, countryCode,
          region: candidate.admin1 ?? null, latitude: candidate.latitude, longitude: candidate.longitude, timeZone: candidate.timezone });
      }
      return [...candidates.values()];
    },

    async forecast({ location, source, dates }) {
      const config = SOURCES[source];
      if (!config) throw new RangeError('Unknown forecast source.');
      const url = new URL(config.url);
      url.search = new URLSearchParams({ latitude: String(location.latitude), longitude: String(location.longitude),
        hourly: Object.keys(config.fields).join(','), timezone: location.timeZone, timeformat: 'unixtime',
        start_date: dates[0], end_date: dates.at(-1),
        ...(source === 'weather' ? { temperature_unit: 'celsius', wind_speed_unit: 'kmh', precipitation_unit: 'mm' } : { length_unit: 'metric', cell_selection: 'sea' }),
      });
      const data = await getJson(url);
      const times = data.hourly?.time;
      if (!coordinatesValid(data) || !Array.isArray(times) || times.length === 0 || data.hourly_units?.time !== 'unixtime') throw invalid();
      if (times.some((time, index) => !Number.isSafeInteger(time) || !Number.isFinite(new Date(time * 1000).getTime()) || (index > 0 && time <= times[index - 1]))) throw invalid();
      for (const [field, [normalized, unit]] of Object.entries(config.fields)) {
        const values = data.hourly[field];
        if (data.hourly_units[field] !== unit || !Array.isArray(values) || values.length !== times.length) throw invalid();
        if (values.some(value => value !== null && (!Number.isFinite(value) || (normalized === 'temperatureC' ? value < -273.15 : value < 0)))) throw invalid();
      }
      const timeIndex = new Map(times.map((time, index) => [time, index]));
      const hourly = times.map((time, index) => {
        const row = { startTime: time * 1000 };
        for (const [field, [normalized]] of Object.entries(config.fields)) {
          // Precipitation stamped at t+1h describes [t,t+1h), unlike instant samples at t.
          const sourceIndex = field === 'precipitation' ? timeIndex.get(time + HOUR / 1000) : index;
          row[normalized] = sourceIndex === undefined ? null : data.hourly[field][sourceIndex];
        }
        return row;
      });
      return { source, hourly, requestedDates: [...dates], grid: { latitude: data.latitude, longitude: data.longitude } };
    },
  };
}
