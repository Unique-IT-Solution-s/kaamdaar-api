const EARTH_RADIUS_KM = 6371;

/**
 * Validate latitude and longitude.
 */
const validateCoordinates = (latitude, longitude) => {
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    throw new Error("Latitude and longitude must be valid numbers.");
  }

  if (latitude < -90 || latitude > 90) {
    throw new Error("Latitude must be between -90 and 90.");
  }

  if (longitude < -180 || longitude > 180) {
    throw new Error("Longitude must be between -180 and 180.");
  }
};

/**
 * Calculate exact geographic distance using Haversine.
 *
 * Returns distance in kilometers.
 */
export const calculateDistanceKm = (
  latitude1,
  longitude1,
  latitude2,
  longitude2,
) => {
  validateCoordinates(latitude1, longitude1);
  validateCoordinates(latitude2, longitude2);

  const toRadians = (degrees) => (degrees * Math.PI) / 180;

  const lat1 = toRadians(latitude1);
  const lat2 = toRadians(latitude2);

  const latitudeDifference = toRadians(latitude2 - latitude1);
  const longitudeDifference = toRadians(longitude2 - longitude1);

  const a =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(longitudeDifference / 2) ** 2;

  // Protect against floating-point rounding errors.
  const safeA = Math.min(1, Math.max(0, a));

  const centralAngle = 2 * Math.atan2(Math.sqrt(safeA), Math.sqrt(1 - safeA));

  return EARTH_RADIUS_KM * centralAngle;
};
