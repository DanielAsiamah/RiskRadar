import { haversineDistanceMetres } from './live-incidents/deduplication.mjs';

function validScore(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function validCoordinate(value, limit) {
  return (typeof value === 'number' || typeof value === 'string' && value.trim() !== '')
    && Number.isFinite(Number(value)) && Math.abs(Number(value)) <= limit;
}

export function createRoutePointAnalyzer({ loadCrimeData }) {
  return async ({ latitude, longitude }) => {
    let timer;
    try {
      // Shared upstream fetches may finish warming the cache after this request's deadline.
      const crimeData = await Promise.race([
        loadCrimeData(latitude, longitude),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('Route risk lookup timed out.'), { statusCode: 504 })), 10_000);
        }),
      ]);
      if (!validScore(crimeData?.crimeScore)
        || !validScore(crimeData?.timingContext?.adjustedScore ?? crimeData?.crimeScore)) {
        throw new Error('Route analysis did not include a valid baseline and time context.');
      }
      return { crimeData };
    } finally {
      clearTimeout(timer);
    }
  };
}

export function requireRouteCrimeRecords(value) {
  if (!Array.isArray(value) || value.some((crime) => (
    !crime || typeof crime.category !== 'string' || !crime.category
    || typeof crime.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(crime.month)
    || !validCoordinate(crime.location?.latitude, 90)
    || !validCoordinate(crime.location?.longitude, 180)
  ))) {
    throw Object.assign(new Error('Route crime data is unavailable or malformed.'), { statusCode: 502 });
  }
  return value;
}

export function createRouteCrimeLoader({
  loadRecords, requiredRadiusMetres = 900, sourceRadiusMetres = 1600,
  ttlMs = 60_000, maxEntries = 24, now = Date.now,
}) {
  if (typeof loadRecords !== 'function' || !Number.isFinite(requiredRadiusMetres) || requiredRadiusMetres <= 0
    || !Number.isFinite(sourceRadiusMetres) || sourceRadiusMetres < requiredRadiusMetres
    || !Number.isFinite(ttlMs) || ttlMs <= 0 || !Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > 100) {
    throw new TypeError('Route crime sharing requires a bounded source and complete context coverage.');
  }
  let entries = [];
  return async (latitude, longitude) => {
    if (!validCoordinate(latitude, 90) || !validCoordinate(longitude, 180)) throw new TypeError('Invalid route coordinates.');
    const point = { latitude: Number(latitude), longitude: Number(longitude) };
    entries = entries.filter((entry) => entry.pending || entry.expiresAt > now());
    // Police.uk supplies a one-mile circle. Keep a small margin and share only
    // when the requested point's entire analysis circle is contained inside it.
    const covered = entries.find((entry) => haversineDistanceMetres(entry.point, point)
      + requiredRadiusMetres <= sourceRadiusMetres);
    if (covered) return covered.promise;
    if (entries.length >= maxEntries) {
      const completed = entries.findIndex((entry) => !entry.pending);
      if (completed < 0) throw Object.assign(new Error('Route crime requests are busy. Please retry.'), { statusCode: 503 });
      entries.splice(completed, 1);
    }
    const entry = { point, pending: true, expiresAt: 0, promise: null };
    entries.push(entry);
    entry.promise = Promise.resolve().then(() => loadRecords(point.latitude, point.longitude))
      .then(requireRouteCrimeRecords)
      .then((records) => {
        entry.pending = false;
        entry.expiresAt = now() + ttlMs;
        return records;
      }, (error) => {
        entries = entries.filter((candidate) => candidate !== entry);
        throw error;
      });
    return entry.promise;
  };
}
