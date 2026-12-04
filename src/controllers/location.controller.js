import { resolvePincode } from "../utils/resolvePincode.js";

const formatLocationResponse = (pincode, city, state, country, source) => ({
  success: true,
  message: "Location fetched successfully.",
  source,
  data: {
    postal_code: pincode.postal_code,

    city: {
      city_id: city._id,
      city_name: city.city_name,
    },

    state: {
      state_id: state._id,
      state_name: state.state_name,
    },

    country: {
      country_id: country._id,
      country_name: country.country_name,
      country_code: country.country_code,
    },

    post_offices: (pincode.post_offices || []).map((office) => ({
      name: office.name,
      latitude: office.latitude,
      longitude: office.longitude,
      coordinates_status: office.coordinates_status,
      coordinates_source: office.coordinates_source,
      formatted_address: office.formatted_address,
      place_id: office.place_id,
    })),
  },
});

export const getLocationByPincode = async (req, res) => {
  try {
    // STEP 1: Get PIN code from URL
    const { postalCode } = req.params;

    // STEP 2: Validate PIN code
    if (
      typeof postalCode !== "string" ||
      !/^[1-9][0-9]{5}$/.test(postalCode.trim())
    ) {
      return res.status(400).json({
        success: false,
        message: "Please enter a valid 6-digit Indian PIN code.",
      });
    }

    const normalizedPostalCode = postalCode.trim();

    // STEP 3: Resolve PIN code and coordinates
    const { pincode, city, state, country, source } =
      await resolvePincode(normalizedPostalCode);

    // STEP 4: Return response
    return res
      .status(200)
      .json(formatLocationResponse(pincode, city, state, country, source));
  } catch (error) {
    console.error("Get location by PIN code error:", error);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message:
          "Location data was created by another request. Please retry the PIN code lookup.",
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode
        ? error.message
        : "Failed to fetch location details.",
    });
  }
};
