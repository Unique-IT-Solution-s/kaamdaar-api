import mongoose from "mongoose";
import axios from "axios";

import Country from "../models/Country.js";
import State from "../models/State.js";
import City from "../models/City.js";
import Pincode from "../models/Pincode.js";

import { geocodePostOffice } from "./geocodePostOffice.js";

const INDIA_POST_API_URL = "https://api.postalpincode.in/pincode";

const COUNTRY_CODES = {
  india: "IN",
};

const getId = (value) => {
  if (!value) return null;
  return value._id ? value._id.toString() : value.toString();
};

const validateLocationReferences = (city, state, country) => {
  if (!city || !state || !country) {
    return false;
  }

  return (
    getId(city.state_id) === getId(state._id) &&
    getId(city.country_id) === getId(country._id) &&
    getId(state.country_id) === getId(country._id)
  );
};

/* =========================================
   RESOLVE POST-OFFICE COORDINATES
========================================= */

const resolvePostOfficeCoordinates = async ({
  postOfficeNames,
  district,
  state,
  postalCode,
  existingPostOffices = [],
}) => {
  const existingMap = new Map(
    existingPostOffices.map((office) => [
      office.name.trim().toLowerCase(),
      office,
    ]),
  );

  const resolvedPostOffices = [];

  for (const officeName of postOfficeNames) {
    const existingOffice = existingMap.get(officeName.toLowerCase());

    // Reuse previously resolved coordinates.
    if (
      existingOffice?.coordinates_status === "RESOLVED" &&
      Number.isFinite(existingOffice.latitude) &&
      Number.isFinite(existingOffice.longitude)
    ) {
      resolvedPostOffices.push({
        name: officeName,
        latitude: existingOffice.latitude,
        longitude: existingOffice.longitude,
        coordinates_status: "RESOLVED",
        coordinates_source:
          existingOffice.coordinates_source || "GOOGLE_GEOCODING",
        formatted_address: existingOffice.formatted_address || null,
        place_id: existingOffice.place_id || null,
      });

      continue;
    }

    // Do not repeatedly call Google for offices
    // that have already returned ZERO_RESULTS.
    if (existingOffice?.coordinates_status === "FAILED") {
      resolvedPostOffices.push({
        name: officeName,
        latitude: null,
        longitude: null,
        coordinates_status: "FAILED",
        coordinates_source: null,
        formatted_address: null,
        place_id: null,
      });

      continue;
    }

    try {
      const coordinates = await geocodePostOffice({
        postOfficeName: officeName,
        district,
        state,
        postalCode,
      });

      if (
        coordinates &&
        Number.isFinite(coordinates.latitude) &&
        Number.isFinite(coordinates.longitude)
      ) {
        resolvedPostOffices.push({
          name: officeName,
          latitude: coordinates.latitude,
          longitude: coordinates.longitude,
          coordinates_status: "RESOLVED",
          coordinates_source:
            coordinates.coordinates_source || "GOOGLE_GEOCODING",
          formatted_address: coordinates.formatted_address || null,
          place_id: coordinates.place_id || null,
        });
      } else {
        resolvedPostOffices.push({
          name: officeName,
          latitude: null,
          longitude: null,
          coordinates_status: "FAILED",
          coordinates_source: null,
          formatted_address: null,
          place_id: null,
        });
      }
    } catch (error) {
      console.error(`Geocoding failed for ${officeName}:`, error.message);

      // Keep the PIN-code lookup usable if Google is
      // temporarily unavailable. This office can be retried.
      resolvedPostOffices.push({
        name: officeName,
        latitude: null,
        longitude: null,
        coordinates_status: "PENDING",
        coordinates_source: null,
        formatted_address: null,
        place_id: null,
      });
    }
  }

  return resolvedPostOffices;
};

/* =========================================
   POPULATE LOCATION REFERENCES
========================================= */

const populatePincodeLocation = (query) => {
  return query
    .populate("city_id", "city_name state_id country_id is_active")
    .populate("state_id", "state_name country_id is_active")
    .populate("country_id", "country_name country_code is_active");
};

/* =========================================
   MAIN PINCODE RESOLVER
========================================= */

export const resolvePincode = async (postalCode) => {
  if (typeof postalCode !== "string" || !/^[1-9][0-9]{5}$/.test(postalCode)) {
    const error = new Error("Please provide a valid 6-digit PIN code.");
    error.statusCode = 400;
    throw error;
  }

  /* =========================================
     STEP 1: CHECK EXISTING DATABASE MAPPING
  ========================================= */

  const existingPincode = await populatePincodeLocation(
    Pincode.findOne({
      postal_code: postalCode,
      is_active: true,
    }),
  ).lean();

  if (
    existingPincode &&
    existingPincode.city_id &&
    existingPincode.state_id &&
    existingPincode.country_id
  ) {
    const city = existingPincode.city_id;
    const state = existingPincode.state_id;
    const country = existingPincode.country_id;

    if (!city.is_active || !state.is_active || !country.is_active) {
      const error = new Error("This location is currently unavailable.");
      error.statusCode = 400;
      throw error;
    }

    if (!validateLocationReferences(city, state, country)) {
      const error = new Error("PIN code location mapping is inconsistent.");
      error.statusCode = 409;
      throw error;
    }

    /* =========================================
       STEP 2: RETRY PENDING POST-OFFICE COORDINATES
    ========================================= */

    const existingOfficeNames = (existingPincode.post_offices || [])
      .map((office) => office.name?.trim())
      .filter(Boolean);

    const updatedPostOffices = await resolvePostOfficeCoordinates({
      postOfficeNames: existingOfficeNames,
      district: city.city_name,
      state: state.state_name,
      postalCode,
      existingPostOffices: existingPincode.post_offices || [],
    });

    await Pincode.updateOne(
      { _id: existingPincode._id },
      {
        $set: {
          post_offices: updatedPostOffices,
        },
      },
    );

    const updatedPincode = await Pincode.findById(existingPincode._id).lean();

    return {
      pincode: updatedPincode,
      city,
      state,
      country,
      source: "DATABASE",
    };
  }

  /* =========================================
     STEP 3: FETCH INDIA POST API
  ========================================= */

  let response;

  try {
    response = await axios.get(`${INDIA_POST_API_URL}/${postalCode}`, {
      timeout: 10000,
    });
  } catch (error) {
    console.error("India Post API error:", error.message);

    const apiError = new Error(
      "Unable to fetch PIN code details. Please try again.",
    );
    apiError.statusCode = 502;
    throw apiError;
  }

  const apiResult = response.data?.[0];

  if (
    !apiResult ||
    apiResult.Status !== "Success" ||
    !Array.isArray(apiResult.PostOffice) ||
    apiResult.PostOffice.length === 0
  ) {
    const error = new Error("No location found for this PIN code.");
    error.statusCode = 404;
    throw error;
  }

  const postOffices = apiResult.PostOffice;

  /* =========================================
     STEP 4: EXTRACT LOCATION DETAILS
  ========================================= */

  const firstOffice = postOffices[0];

  const countryName = firstOffice.Country?.trim();
  const stateName = firstOffice.State?.trim();
  const districtName = firstOffice.District?.trim();

  if (!countryName || !stateName || !districtName) {
    const error = new Error(
      "Incomplete location details received from India Post.",
    );
    error.statusCode = 502;
    throw error;
  }

  /* =========================================
     STEP 5: VERIFY ALL POST OFFICES
  ========================================= */

  const hasInconsistentLocation = postOffices.some((office) => {
    return (
      office.Country?.trim().toLowerCase() !== countryName.toLowerCase() ||
      office.State?.trim().toLowerCase() !== stateName.toLowerCase() ||
      office.District?.trim().toLowerCase() !== districtName.toLowerCase()
    );
  });

  if (hasInconsistentLocation) {
    const error = new Error(
      "This PIN code has inconsistent district or state details. Manual mapping is required.",
    );
    error.statusCode = 409;
    throw error;
  }

  /* =========================================
     STEP 6: RESOLVE COUNTRY CODE
  ========================================= */

  const countryCode = COUNTRY_CODES[countryName.toLowerCase()];

  if (!countryCode) {
    const error = new Error(
      "This country is not supported for PIN code lookup.",
    );
    error.statusCode = 400;
    throw error;
  }

  /* =========================================
     STEP 7: GET UNIQUE POST-OFFICE NAMES
  ========================================= */

  const officeNames = [
    ...new Map(
      postOffices
        .filter((office) => office.Name?.trim())
        .map((office) => [
          office.Name.trim().toLowerCase(),
          office.Name.trim(),
        ]),
    ).values(),
  ];

  if (officeNames.length === 0) {
    const error = new Error("No post offices found for this PIN code.");
    error.statusCode = 404;
    throw error;
  }

  /* =========================================
     STEP 8: GEOCODE POST OFFICES
  ========================================= */

  const officeDetails = await resolvePostOfficeCoordinates({
    postOfficeNames: officeNames,
    district: districtName,
    state: stateName,
    postalCode,
  });

  /* =========================================
     STEP 9: SAVE LOCATION MAPPING
  ========================================= */

  const session = await mongoose.startSession();

  let savedLocation;

  try {
    await session.withTransaction(async () => {
      // COUNTRY
      const country = await Country.findOneAndUpdate(
        { country_code: countryCode },
        {
          $setOnInsert: {
            country_name: countryName,
            country_code: countryCode,
          },
          $set: {
            is_active: true,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          session,
        },
      );

      // STATE
      const state = await State.findOneAndUpdate(
        {
          country_id: country._id,
          state_name: stateName,
        },
        {
          $setOnInsert: {
            state_name: stateName,
            country_id: country._id,
          },
          $set: {
            is_active: true,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          session,
        },
      );

      // CITY (India Post District)
      const city = await City.findOneAndUpdate(
        {
          state_id: state._id,
          city_name: districtName,
        },
        {
          $setOnInsert: {
            city_name: districtName,
            state_id: state._id,
            country_id: country._id,
            latitude: null,
            longitude: null,
          },
          $set: {
            is_active: true,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          session,
        },
      );

      // PINCODE
      const pincode = await Pincode.findOneAndUpdate(
        { postal_code: postalCode },
        {
          $set: {
            city_id: city._id,
            state_id: state._id,
            country_id: country._id,
            post_offices: officeDetails,
            is_active: true,
          },
        },
        {
          upsert: true,
          returnDocument: "after",
          session,
        },
      );

      savedLocation = {
        pincode,
        city,
        state,
        country,
        source: "EXTERNAL_API",
      };
    });
  } finally {
    await session.endSession();
  }

  return savedLocation;
};
