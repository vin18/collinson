export type Activity = 'SKIING' | 'SURFING' | 'OUTDOOR_SIGHTSEEING' | 'INDOOR_SIGHTSEEING';
export type Applicability = 'APPLICABLE' | 'NOT_APPLICABLE' | 'UNKNOWN';
export type ApplicabilityMap = Partial<Record<Activity, Applicability>>;
export type Rating = 'GOOD' | 'OKAY' | 'POOR';
export type Score = 1 | 2 | 3;
export type Source = 'weather' | 'marine';
export interface LocationInput { city: string; countryCode: string }
export interface Coordinates { latitude: number; longitude: number }
export interface Location extends Coordinates {
  id: number; name: string; countryCode: string; region: string | null; timeZone: string;
}
export interface Issue { field: string; message: string }
export interface HourlyRow {
  startTime: number;
  temperatureC?: number | null; precipitationMm?: number | null; windKmh?: number | null;
  snowDepthM?: number | null; waveHeightM?: number | null;
}
export interface DailyMetrics {
  meanTemperatureC: number | null; totalPrecipitationMm: number | null; maxWindKmh: number | null;
  minSnowDepthM: number | null; maxWaveHeightM: number | null;
}
export interface RankingReason {
  code?: string; metric?: keyof DailyMetrics; value?: number; score?: Score; rating?: Rating; outdoorWeatherRating?: Rating;
}
export interface ActivityRanking {
  activity: Activity; applicability: Applicability;
  status: 'SCORED' | 'NOT_APPLICABLE' | 'DATA_UNAVAILABLE';
  score: Score | null; rating: Rating | null; reasons: RankingReason[];
}
export interface Ranking {
  timeZone: string; evaluatedAt: string; scoringVersion: string; window: { start: string; end: string };
  days: Array<{ date: string; metrics: DailyMetrics; activities: ActivityRanking[] }>;
}
export interface ForecastData { source: Source; hourly: HourlyRow[]; requestedDates: string[]; grid: Coordinates }
export interface ForecastSnapshot extends ForecastData { locationId: number; configKey: string; fetchedAt: number; expiresAt: number }
export interface SearchSnapshot { key: string; candidates: Location[]; fetchedAt: number; expiresAt: number }
export interface ForecastRequest { location: Location; source: Source; dates: string[] }
export interface WeatherClient {
  version: string;
  geocode(input: LocationInput): Promise<Location[]>;
  forecast(request: ForecastRequest): Promise<ForecastData>;
}
export type ForecastSource = { status: 'FRESH'; fetchedAt: number; expiresAt: number; requestedDates: string[]; grid: Coordinates }
  | { status: 'UNAVAILABLE'; code: string };
export type LocationResolution<T> = { status: 'RESOLVED'; location: T }
  | { status: 'NOT_FOUND' | 'AMBIGUOUS'; candidates: T[] };
export type RankingResult = { status: 'NOT_FOUND' | 'AMBIGUOUS'; candidates: Location[] }
  | { status: 'OK' | 'PARTIAL'; location: Location; sources: Record<Source, ForecastSource>; ranking: Ranking };
export interface RankingService { rank(input: unknown): Promise<RankingResult> }
