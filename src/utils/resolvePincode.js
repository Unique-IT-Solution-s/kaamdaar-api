import mongoose from "mongoose";
import axios from "axios";

import Country from "../models/Country.js";
import State from "../models/State.js";
import City from "../models/City.js";
import Pincode from "../models/Pincode.js";

const INDIA_POST_API_URL = "https://api.postalpincode.in/pincode";

const COUNTRY_CODES = {
  india: "IN",
};

const getId = (value) => {
  if (!value) return null;
  return value._id ? value._id.toString() : value.toString();
};

const validateLocationReferences = (city, state, country) => {
  if (!city || !state || !country) return false;

  return (
    getId(city.state_id) === getId(state._id) &&
    getId(city.country_id) === getId(country._id) &&
    getId(state.country_id) === getId(country._id)
  );
};

const populatePincodeLocation = (query) =>
  query
    .populate("city_id", "city_name state_id country_id is_active")
    .populate("state_id", "state_name country_id is_active")
    .populate("country_id", "country_name country_code is_active");

export const resolvePincode = async (postalCode) => {
  if (typeof postalCode !== "string" || !/^[1-9][0-9]{5}$/.test(postalCode)) {
    const error = new Error("Please provide a valid 6-digit PIN code.");
    error.statusCode = 400;
    throw error;
  }

  // STEP 1: Check existing database mapping
  const existingPincode = await populatePincodeLocation(
    Pincode.findOne({
      postal_code: postalCode,
      is_active: true,
    }),
  ).lean();

  if (
    existingPincode?.city_id &&
    existingPincode?.state_id &&
    existingPincode?.country_id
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

    return {
      pincode: existingPincode,
      city,
      state,
      country,
      source: "DATABASE",
    };
  }

  // STEP 2: Fetch PIN code details from India Post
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

  // STEP 3: Extract location details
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

  // STEP 4: Verify all post offices have consistent location details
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

  // STEP 5: Resolve country code
  const countryCode = COUNTRY_CODES[countryName.toLowerCase()];

  if (!countryCode) {
    const error = new Error(
      "This country is not supported for PIN code lookup.",
    );
    error.statusCode = 400;
    throw error;
  }

  // STEP 6: Get unique post-office names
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

  // STEP 7: Save location mapping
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

            // Only names are saved. No post-office coordinates.
            post_offices: officeNames.map((name) => ({ name })),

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
