/**
 * Validate the public city/town + countryCode input without I/O.
 * Country validation checks two ASCII letters; geographic validity belongs to
 * the later location adapter. No input object is mutated.
 *
 * @param {unknown} input
 * @returns {{ok: true, value: {city: string, countryCode: string}} |
 *   {ok: false, error: {code: string, issues: Array<{field: string, message: string}>}}}
 */
export function validateLocationInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return invalid([{ field: 'input', message: 'Provide an object with city and countryCode.' }]);
  }

  const issues = [];
  const city = typeof input.city === 'string'
    ? input.city.normalize('NFC').trim().replace(/\s+/gu, ' ')
    : '';
  const countryCode = typeof input.countryCode === 'string' ? input.countryCode.trim() : '';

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

function invalid(issues) {
  return { ok: false, error: { code: 'BAD_USER_INPUT', issues } };
}

/**
 * Classify already validated, deduplicated matches for the requested country.
 * The Phase 3 adapter will own retrieval, country filtering, payload validation,
 * and deduplication. This helper never guesses between same-name locations.
 *
 * @template T
 * @param {ReadonlyArray<T>} matches
 * @returns {{status: 'NOT_FOUND', candidates: []} |
 *   {status: 'RESOLVED', location: T} |
 *   {status: 'AMBIGUOUS', candidates: T[]}}
 */
export function classifyLocationMatches(matches) {
  if (matches.length === 0) return { status: 'NOT_FOUND', candidates: [] };
  if (matches.length === 1) return { status: 'RESOLVED', location: matches[0] };
  return { status: 'AMBIGUOUS', candidates: [...matches] };
}
