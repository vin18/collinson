import type { ApplicabilityMap, Source, ForecastData, ForecastRequest } from '../../src/types.js';
export const HOUR = 3600000;
export const location = { id: 1275339, name: 'Mumbai', countryCode: 'IN', region: 'Maharashtra', latitude: 19.076, longitude: 72.8777, timeZone: 'Asia/Kolkata' };
export const dates = ['2026-12-13','2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19'];
export const input = { city: 'Mumbai', countryCode: 'IN' };
export const applicable: ApplicabilityMap = { OUTDOOR_SIGHTSEEING: 'APPLICABLE', INDOOR_SIGHTSEEING: 'APPLICABLE', SKIING: 'APPLICABLE', SURFING: 'APPLICABLE' };
export function geocodingPayload(overrides = {}) {
  return { results: [{ id: location.id, name: location.name, country_code: 'IN', admin1: location.region, latitude: location.latitude, longitude: location.longitude, timezone: location.timeZone, feature_code: 'PPLA', ...overrides }] };
}
export function forecastPayload(source: Source = 'weather', { start = Date.parse('2026-12-12T18:30:00Z'), count = 168 } = {}) {
  const hourly: Record<string, unknown[]> & { time: number[] } = { time: Array.from({ length: count }, (_, i) => (start + i * HOUR) / 1000) };
  const fields: Record<string, [number, string]> = source === 'weather' ? { temperature_2m: [20,'°C'], precipitation: [0,'mm'], wind_speed_10m: [10,'km/h'], snow_depth: [0.4,'m'] } : { wave_height: [1,'m'] };
  const hourly_units: Record<string, string> = { time: 'unixtime' };
  for (const [key, [value, unit]] of Object.entries(fields)) { hourly[key] = Array(count).fill(value); hourly_units[key] = unit; }
  return { latitude: 19, longitude: 72.8, timezone: location.timeZone, hourly, hourly_units };
}
export function normalizedForecast(source: Source, requestDates = dates): ForecastData {
  const start = Date.parse(`${requestDates[0]}T00:00:00Z`) - 5.5 * HOUR;
  const hourly = Array.from({ length: requestDates.length * 24 }, (_, i) => ({ startTime: start + i * HOUR,
    ...(source === 'weather' ? { temperatureC: 20, precipitationMm: 0, windKmh: 10, snowDepthM: 0.4 } : { waveHeightM: 1 }) }));
  return { source, hourly, grid: { latitude: 19, longitude: 72.8 }, requestedDates: [...requestDates] };
}
export function fakeClient() {
  const calls = { geocode: 0, weather: 0, marine: 0 };
  return { version: 'test-v1', calls,
    async geocode() { calls.geocode++; return [structuredClone(location)]; },
    async forecast({ source, dates: requestDates }: ForecastRequest) { calls[source]++; return normalizedForecast(source, requestDates); },
  };
}
export function response(payload: unknown, status = 200, headers = {}) { return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json', ...headers } }); }
