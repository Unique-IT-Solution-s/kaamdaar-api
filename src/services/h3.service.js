import {
  latLngToCell,
  gridDisk,
  isValidCell,
  getResolution,
  cellToLatLng,
  getHexagonEdgeLengthAvg,
} from "h3-js";

// =========================================
// 1. H3 CONFIGURATION

const H3_RESOLUTION = Number(process.env.H3_RESOLUTION ?? 8);

if (
  !Number.isInteger(H3_RESOLUTION) ||
  H3_RESOLUTION < 0 ||
  H3_RESOLUTION > 15
) {
  throw new Error(
    "INVALID_H3_RESOLUTION: It must be an integer between 0 and 15.",
  );
}

// =========================================
// 2. COORDINATE VALIDATION

const validateCoordinates = (latitude, longitude) => {
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    throw new Error(
      "INVALID_COORDINATES: Latitude and longitude must be valid numbers.",
    );
  }

  if (latitude < -90 || latitude > 90) {
    throw new Error("INVALID_LATITUDE: Latitude must be between -90 and 90.");
  }

  if (longitude < -180 || longitude > 180) {
    throw new Error(
      "INVALID_LONGITUDE: Longitude must be between -180 and 180.",
    );
  }
};

// =========================================
// 3. GENERATE H3 INDEX

export const generateH3Index = (latitude, longitude) => {
  validateCoordinates(latitude, longitude);

  return latLngToCell(latitude, longitude, H3_RESOLUTION);
};

// =========================================
// 4. VALIDATE H3 INDEX

export const validateH3Index = (h3Index) => {
  if (typeof h3Index !== "string" || !isValidCell(h3Index)) {
    return false;
  }

  return getResolution(h3Index) === H3_RESOLUTION;
};

// =========================================
// 5. GET NEIGHBORING H3 CELL

export const getNeighboringH3Cells = (h3Index, k = 1) => {
  if (!validateH3Index(h3Index)) {
    throw new Error(
      "INVALID_H3_INDEX: H3 index is invalid or resolution does not match.",
    );
  }

  if (!Number.isSafeInteger(k) || k < 0) {
    throw new Error("INVALID_H3_K: K must be a non-negative safe integer.");
  }

  return gridDisk(h3Index, k);
};

// =========================================
// 6. GET H3 CELL CENTER

export const getH3CellCenter = (h3Index) => {
  if (!validateH3Index(h3Index)) {
    throw new Error(
      "INVALID_H3_INDEX: H3 index is invalid or resolution does not match.",
    );
  }

  const [latitude, longitude] = cellToLatLng(h3Index);

  return {
    latitude,
    longitude,
  };
};

// =========================================
// 7. GET CONFIGURED H3 RESOLUTION

export const getH3Resolution = () => H3_RESOLUTION;

// =========================================
// 8. CALCULATE MAXIMUM SEARCH K

export const calculateMaxSearchK = (radiusKm) => {
  if (
    typeof radiusKm !== "number" ||
    !Number.isFinite(radiusKm) ||
    radiusKm <= 0
  ) {
    throw new Error(
      "INVALID_SEARCH_RADIUS: Search radius must be a positive number.",
    );
  }

  const averageEdgeLengthKm = getHexagonEdgeLengthAvg(H3_RESOLUTION, "km");

  if (!Number.isFinite(averageEdgeLengthKm) || averageEdgeLengthKm <= 0) {
    throw new Error(
      "INVALID_H3_EDGE_LENGTH: Unable to calculate H3 cell spacing.",
    );
  }

  // Approximate center-to-center spacing between neighbouring cells.
  const approximateCellSpacingKm = Math.sqrt(3) * averageEdgeLengthKm;

  // Conservative buffer to reduce the risk of missing nearby cells.
  // This is an approximate candidate-search boundary, not an
  // exact geographic distance calculation.
  const maxSearchK = Math.ceil(radiusKm / approximateCellSpacingKm) + 2;

  if (!Number.isSafeInteger(maxSearchK) || maxSearchK < 1) {
    throw new Error(
      "INVALID_MAX_SEARCH_K: Unable to calculate maximum search K.",
    );
  }

  return maxSearchK;
};
