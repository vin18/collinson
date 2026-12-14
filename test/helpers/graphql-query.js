export const rankingQuery = `query Rankings($input: LocationInput!) {
  activityRankings(input: $input) {
    status
    candidates { id name countryCode region timeZone latitude longitude }
    location { id name countryCode timeZone }
    sources {
      weather { status fetchedAt expiresAt requestedDates grid { latitude longitude } code }
      marine { status fetchedAt expiresAt code }
    }
    ranking {
      timeZone evaluatedAt scoringVersion window { start end }
      days {
        date
        metrics { meanTemperatureC totalPrecipitationMm maxWindKmh minSnowDepthM maxWaveHeightM }
        activities { activity applicability status score rating reasons { code metric value score rating outdoorWeatherRating } }
      }
    }
  }
}`;
