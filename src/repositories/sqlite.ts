import type { RankingRepository } from './contract.js';
import type { SearchSnapshot, ForecastSnapshot, Source, Location, HourlyRow } from '../types.js';
import { DatabaseSync } from 'node:sqlite';
import { ServiceError } from '../errors.js';

/** SQLite-specific SQL stays in this adapter. Implements repositories/contract.js. */
export class SqliteRepository implements RankingRepository {
  #db!: DatabaseSync;
  constructor(path: string) {
    try {
      this.#db = new DatabaseSync(path, { timeout: 1000 });
      const version = this.#db.prepare('PRAGMA user_version').get()!.user_version;
      if (Number(version) > 1) throw new Error('Unsupported database schema version.');
      this.#db.exec(`
        PRAGMA journal_mode = WAL;
        BEGIN;
        CREATE TABLE IF NOT EXISTS locations (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS location_searches (
          search_key TEXT PRIMARY KEY, candidate_ids TEXT NOT NULL,
          fetched_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS forecast_snapshots (
          location_id INTEGER NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL,
          fetched_at INTEGER NOT NULL, PRIMARY KEY (location_id, source)
        );
        PRAGMA user_version = 1;
        COMMIT;
      `);
    } catch (cause) {
      try { this.#db?.close(); } catch { /* Preserve the original initialization failure. */ }
      throw this.#error(cause);
    }
  }
  #error(cause: unknown) { return new ServiceError('STORAGE_ERROR', 'Persistent storage is unavailable.', { cause }); }

  async getSearch(key: string): Promise<SearchSnapshot | null> {
    try {
      const row = this.#db.prepare('SELECT * FROM location_searches WHERE search_key = ?').get(key);
      if (!row) return null;
      const query = this.#db.prepare('SELECT payload FROM locations WHERE id = ?');
      const candidates = (JSON.parse(String(row.candidate_ids)) as number[]).map(id => JSON.parse(String(query.get(id)!.payload)) as Location);
      return { key, candidates, fetchedAt: Number(row.fetched_at), expiresAt: Number(row.expires_at) };
    } catch (cause) { throw this.#error(cause); }
  }

  async putSearch(search: SearchSnapshot) {
    let began = false;
    try {
      this.#db.exec('BEGIN IMMEDIATE'); began = true;
      const insert = this.#db.prepare('INSERT INTO locations (id, payload) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload');
      for (const candidate of search.candidates) {
        if (!Number.isSafeInteger(candidate.id)) throw new Error('Location ID is required.');
        insert.run(candidate.id, JSON.stringify(candidate));
      }
      this.#db.prepare(`INSERT INTO location_searches VALUES (?, ?, ?, ?)
        ON CONFLICT(search_key) DO UPDATE SET candidate_ids=excluded.candidate_ids, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at`)
        .run(search.key, JSON.stringify(search.candidates.map(candidate => candidate.id)), search.fetchedAt, search.expiresAt);
      this.#db.exec('COMMIT'); began = false;
    } catch (cause) {
      if (began) { try { this.#db.exec('ROLLBACK'); } catch { /* Preserve the original write failure. */ } }
      throw this.#error(cause);
    }
  }

  async getForecast(locationId: number, source: Source): Promise<ForecastSnapshot | null> {
    try {
      const row = this.#db.prepare('SELECT payload FROM forecast_snapshots WHERE location_id = ? AND source = ?').get(locationId, source);
      if (!row) return null;
      const snapshot = JSON.parse(String(row.payload)) as ForecastSnapshot;
      const fields = source === 'weather' ? ['temperatureC', 'precipitationMm', 'windKmh', 'snowDepthM'] : ['waveHeightM'];
      if (!snapshot || snapshot.locationId !== locationId || snapshot.source !== source
        || typeof snapshot.configKey !== 'string' || !Number.isFinite(snapshot.fetchedAt) || !Number.isFinite(snapshot.expiresAt)
        || !Array.isArray(snapshot.requestedDates) || !snapshot.requestedDates.every(date => typeof date === 'string')
        || !Array.isArray(snapshot.hourly) || !snapshot.hourly.every(hour => hour && Number.isFinite(hour.startTime)
          && fields.every(field => hour[field as keyof HourlyRow] === null || Number.isFinite(hour[field as keyof HourlyRow])))) {
        throw new Error('Stored forecast does not match the repository contract.');
      }
      return snapshot;
    } catch (cause) { throw this.#error(cause); }
  }

  async putForecast(snapshot: ForecastSnapshot) {
    try {
      this.#db.prepare(`INSERT INTO forecast_snapshots VALUES (?, ?, ?, ?)
        ON CONFLICT(location_id, source) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at
        WHERE excluded.fetched_at >= forecast_snapshots.fetched_at`)
        .run(snapshot.locationId, snapshot.source, JSON.stringify(snapshot), snapshot.fetchedAt);
    } catch (cause) { throw this.#error(cause); }
  }

  async close() { try { if (this.#db.isOpen) this.#db.close(); } catch (cause) { throw this.#error(cause); } }
}
