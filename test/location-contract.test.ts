import test from 'node:test';
import assert from 'node:assert/strict';
import { validateLocationInput, classifyLocationMatches } from '../src/location-contract.js';

const validInput = { city: 'Mumbai', countryCode: 'IN' };
const springfield = { id: 1, name: 'Springfield', countryCode: 'US', region: 'Illinois' };
const otherSpringfield = { id: 2, name: 'Springfield', countryCode: 'US', region: 'Massachusetts' };

function assertInvalid(input: unknown, field: string) {
  const result = validateLocationInput(input);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'BAD_USER_INPUT');
  assert.ok(result.error.issues.some(issue => issue.field === field));
  assert.ok(result.error.issues.every(issue => typeof issue.message === 'string' && issue.message.length > 0));
}

test('accepts required city and country code without changing the caller input', () => {
  const input = Object.freeze({ ...validInput });
  assert.deepEqual(validateLocationInput(input), { ok: true, value: validInput });
});

test('normalizes whitespace, country case, and Unicode while preserving city names', () => {
  assert.deepEqual(validateLocationInput({ city: '  Sa\u0303o   Paulo  ', countryCode: ' br ' }), {
    ok: true, value: { city: 'São Paulo', countryCode: 'BR' },
  });
  assert.deepEqual(validateLocationInput({ city: 'मुंबई', countryCode: 'IN' }), {
    ok: true, value: { city: 'मुंबई', countryCode: 'IN' },
  });
});

test('rejects missing, blank, or non-string required fields', () => {
  for (const city of [undefined, null, '', '   ', 42, [], {}]) {
    assertInvalid({ city, countryCode: 'IN' }, 'city');
  }
  for (const countryCode of [undefined, null, '', '  ', 42, [], {}]) {
    assertInvalid({ city: 'Mumbai', countryCode }, 'countryCode');
  }
  assertInvalid({ countryCode: 'IN' }, 'city');
  assertInvalid({ city: 'Mumbai' }, 'countryCode');
});

test('rejects non-object request inputs with a controlled validation result', () => {
  for (const input of [undefined, null, [], 'Mumbai', 42]) assertInvalid(input, 'input');
});

test('requires country-code syntax rather than a country name or arbitrary characters', () => {
  for (const countryCode of ['India', 'I', 'IND', '1N', 'I N', '🇮🇳', 'ın']) {
    assertInvalid({ city: 'Mumbai', countryCode }, 'countryCode');
  }
});

test('bounds the normalized city to 100 Unicode characters', () => {
  assert.equal(validateLocationInput({ city: 'a'.repeat(100), countryCode: 'IN' }).ok, true);
  assertInvalid({ city: 'a'.repeat(101), countryCode: 'IN' }, 'city');
});

test('rejects out-of-scope fields instead of silently accepting an expanded contract', () => {
  for (const field of ['latitude', 'longitude', 'radiusKm', 'locationId', 'country', 'extra']) {
    assertInvalid({ ...validInput, [field]: 'unexpected' }, field);
  }
});

test('reports both missing fields so the client can fix the request in one attempt', () => {
  const result = validateLocationInput({});
  assert.equal(result.ok, false);
  assert.deepEqual(result.error.issues.map(issue => issue.field), ['city', 'countryCode']);
});

test('returns not-found when no location matches the city and country', () => {
  assert.deepEqual(classifyLocationMatches([]), { status: 'NOT_FOUND', candidates: [] });
});

test('resolves exactly one candidate', () => {
  assert.deepEqual(classifyLocationMatches([springfield]), { status: 'RESOLVED', location: springfield });
});

test('returns all ambiguous candidates rather than silently choosing the first', () => {
  const matches = Object.freeze([Object.freeze(springfield), Object.freeze(otherSpringfield)]);
  assert.deepEqual(classifyLocationMatches(matches), { status: 'AMBIGUOUS', candidates: matches });
  assert.deepEqual(matches, [springfield, otherSpringfield]);
});
