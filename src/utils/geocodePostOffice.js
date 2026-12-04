import axios from "axios";

export const geocodePostOffice = async ({
  postOfficeName,
  district,
  state,
  postalCode,
}) => {
  try {
    const response = await axios.get(
      "https://maps.googleapis.com/maps/api/geocode/json",
      {
        params: {
          address: `${postOfficeName}, ${district}, ${state}, India`,
          key: GOOGLE_MAPS_API_KEY,
        },
        timeout: 10000,
      },
    );

    const { status, results, error_message } = response.data;

    if (status !== "OK" || !results?.length) {
      console.error("Google Geocoding API details:", {
        status,
        error_message,
        postOfficeName,
      });

      throw new Error(
        `Google Geocoding failed: ${status}. ${error_message || ""}`,
      );
    }

    const location = results[0].geometry.location;

    return {
      latitude: location.lat,
      longitude: location.lng,
      coordinates_source: "GOOGLE_GEOCODING",
      formatted_address: results[0].formatted_address,
      place_id: results[0].place_id,
    };
  } catch (error) {
    console.error(
      "Post office geocoding error:",
      error.response?.data || error.message,
    );

    throw error;
  }
};
