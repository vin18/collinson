/**
 * Repository boundary: asynchronous methods returning plain objects, never SQL
 * handles. PostgreSQL or another adapter can implement this same contract.
 *
 * @typedef {Object} RankingRepository
 * @property {(key: string) => Promise<object|null>} getSearch
 * @property {(search: {key:string, candidates:object[], fetchedAt:number, expiresAt:number}) => Promise<void>} putSearch
 *   Atomically upsert candidate locations and their search mapping.
 * @property {(locationId:number, source:string) => Promise<object|null>} getForecast
 * @property {(snapshot:object) => Promise<void>} putForecast
 *   Atomically replace one location/source snapshot, retaining its configKey,
 *   requestedDates (including known gaps), source grid, hourly data, and fetch/expiry times.
 * @property {() => Promise<void>} close
 *
 * Missing records return null. Writes are all-or-nothing; failures reject.
 * All times are UTC epoch milliseconds. No TTL policy lives in the repository.
 * Retain only the latest location/source snapshot, never derived rankings.
 */
export {};
