import {
  latLngToCell,
  gridDisk,
  isValidCell,
  getResolution,
  cellToLatLng,
  getHexagonEdgeLengthAvg,
} from "h3-js";

// -----------------------------------------
// H3 CONFIGURATION
// -----------------------------------------

const H3_RESOLUTION = Number(process.env.H3_RESOLUTION ?? 8);

if (
  !Number.isInteger(H3_RESOLUTION) ||
  H3_RESOLUTION < 0 ||
  H3_RESOLUTION > 15
) {
  throw new Error(
    "Invalid H3_RESOLUTION. It must be an integer between 0 and 15.",
  );
}

// -----------------------------------------
// COORDINATE VALIDATION
// -----------------------------------------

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

// -----------------------------------------
// GENERATE H3 INDEX
// -----------------------------------------

export const generateH3Index = (latitude, longitude) => {
  validateCoordinates(latitude, longitude);

  return latLngToCell(latitude, longitude, H3_RESOLUTION);
};

// -----------------------------------------
// VALIDATE H3 INDEX
// -----------------------------------------

export const validateH3Index = (h3Index) => {
  if (typeof h3Index !== "string" || !isValidCell(h3Index)) {
    return false;
  }

  return getResolution(h3Index) === H3_RESOLUTION;
};

// -----------------------------------------
// GET NEIGHBORING H3 CELLS
// -----------------------------------------

export const getNeighboringH3Cells = (h3Index, k = 1) => {
  if (!validateH3Index(h3Index)) {
    throw new Error("Invalid H3 index or H3 resolution mismatch.");
  }

  if (!Number.isInteger(k) || k < 0) {
    throw new Error("K must be a non-negative integer.");
  }

  return gridDisk(h3Index, k);
};

// -----------------------------------------
// GET H3 CELL CENTER
// -----------------------------------------

export const getH3CellCenter = (h3Index) => {
  if (!validateH3Index(h3Index)) {
    throw new Error("Invalid H3 index or H3 resolution mismatch.");
  }

  const [latitude, longitude] = cellToLatLng(h3Index);

  return {
    latitude,
    longitude,
  };
};

// -----------------------------------------
// GET CONFIGURED H3 RESOLUTION
// -----------------------------------------

export const getH3Resolution = () => H3_RESOLUTION;

// -----------------------------------------
// CALCULATE MAXIMUM SEARCH K
// -----------------------------------------

export const calculateMaxSearchK = (radiusKm) => {
  if (
    typeof radiusKm !== "number" ||
    !Number.isFinite(radiusKm) ||
    radiusKm <= 0
  ) {
    throw new Error("Search radius must be a positive number.");
  }

  const averageEdgeLengthKm = getHexagonEdgeLengthAvg(H3_RESOLUTION, "km");

  // Approximate center-to-center spacing between neighboring cells.
  const approximateCellSpacingKm = Math.sqrt(3) * averageEdgeLengthKm;

  // Add a conservative buffer to the estimated K value.
  return Math.ceil(radiusKm / approximateCellSpacingKm) + 2;
};
