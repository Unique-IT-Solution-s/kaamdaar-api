import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import ProviderProfile from "./src/models/ProviderProfile.js";
import { generateH3Index } from "./src/services/h3.service.js";

const MONGO_URL = process.env.MONGO_URL.toString();

const run = async () => {
  try {
    await mongoose.connect(MONGO_URL);

    const providerId = "6b1fb7b454a64729c7557932";

    const profile = await ProviderProfile.findById(providerId)
      .select("service_location service_h3_index")
      .lean();

    if (!profile) {
      throw new Error("Provider profile not found.");
    }

    const coordinates = profile.service_location?.coordinates;

    if (
      profile.service_location?.type !== "Point" ||
      !Array.isArray(coordinates) ||
      coordinates.length !== 2
    ) {
      throw new Error("Valid registered service location not found.");
    }

    const [longitude, latitude] = coordinates;

    const serviceH3Index = generateH3Index(latitude, longitude);

    await ProviderProfile.updateOne(
      {
        _id: providerId,
        "service_location.type": "Point",
        "service_location.coordinates.0": longitude,
        "service_location.coordinates.1": latitude,
      },
      {
        $set: {
          service_h3_index: serviceH3Index,
        },
      },
    );

    console.log("Service H3 index generated:", serviceH3Index);
  } catch (error) {
    console.error("H3 update failed:", error);
  } finally {
    await mongoose.disconnect();
  }
};

run();
