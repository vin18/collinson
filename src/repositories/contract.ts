import type { ForecastSnapshot, SearchSnapshot, Source } from '../types.js';

/** Async, database-independent boundary. Reads return null when absent; failures reject.
 * Search/location writes are atomic. Forecast writes retain the latest snapshot per
 * location/source, never rankings. Times are UTC milliseconds; TTL policy lives in the service.
 */
export interface RankingRepository {
  getSearch(key: string): Promise<SearchSnapshot | null>;
  putSearch(search: SearchSnapshot): Promise<void>;
  getForecast(locationId: number, source: Source): Promise<ForecastSnapshot | null>;
  putForecast(snapshot: ForecastSnapshot): Promise<void>;
  close(): Promise<void>;
}
