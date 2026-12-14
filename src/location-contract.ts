import type { Issue, LocationInput, LocationResolution } from './types.js';
type Validation = { ok: true; value: LocationInput } | { ok: false; error: { code: string; issues: Issue[] } };
/**
 * Validate the public city/town + countryCode input without I/O.
 * Country validation checks two ASCII letters; geographic validity belongs to
 * the later location adapter. No input object is mutated.
 */
export function validateLocationInput(input: unknown): Validation {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return invalid([{ field: 'input', message: 'Provide an object with city and countryCode.' }]);
  }

  const record = input as Record<string, unknown>;
  const issues: Issue[] = [];
  const city = typeof record.city === 'string'
    ? record.city.normalize('NFC').trim().replace(/\s+/gu, ' ')
    : '';
  const countryCode = typeof record.countryCode === 'string' ? record.countryCode.trim() : '';

  if (city.length === 0 || Array.from(city).length > 100) {
    issues.push({ field: 'city', message: 'City must contain 1 to 100 characters after normalization.' });
  }
  if (!/^[a-z]{2}$/i.test(countryCode)) {
    issues.push({ field: 'countryCode', message: 'Country code must contain exactly two ASCII letters, for example IN.' });
  }
  for (const field of Object.keys(input)) {
    if (field !== 'city' && field !== 'countryCode') {
      issues.push({ field, message: 'Only city and countryCode are supported.' });
    }
  }

  if (issues.length > 0) return invalid(issues);
  return { ok: true, value: { city, countryCode: countryCode.toUpperCase() } };
}

function invalid(issues: Issue[]): Validation {
  return { ok: false, error: { code: 'BAD_USER_INPUT', issues } };
}

/**
 * Classify already validated, deduplicated matches for the requested country.
 * The location adapter owns retrieval, country filtering, payload validation,
 * and deduplication. This helper never guesses between same-name locations.
 */
export function classifyLocationMatches<T>(matches: readonly T[]): LocationResolution<T> {
  if (matches.length === 0) return { status: 'NOT_FOUND', candidates: [] };
  if (matches.length === 1) return { status: 'RESOLVED', location: matches[0] };
  return { status: 'AMBIGUOUS', candidates: [...matches] };
}
