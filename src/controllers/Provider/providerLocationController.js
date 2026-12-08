import mongoose from "mongoose";
import User from "../../models/User.js";
import ProviderProfile from "../../models/ProviderProfile.js";

export const updateProviderLocation = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        message: "A valid provider authentication is required.",
      });
    }

    const { latitude, longitude } = req.body;
    if (
      Object.keys(req.body || {}).length !== 2 ||
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude)
    ) {
      return res.status(400).json({
        success: false,
        message: "Provide only Numaric latitude and longitude",
      });
    }

    if (latitude < -90 || latitude > 90) {
      return res.status(400).json({
        success: false,
        message: "Latitude must be between -90 and 90.",
      });
    }
    if (longitude < -180 || longitude > 180) {
      return res.status(400).json({
        success: false,
        message: "Longitude must be between -180 and 180.",
      });
    }

    const user = await User.findOne({
      _id: providerId,
      user_type: "PROVIDER",
      account_status: "ACTIVE",
    })
      .select("_id")
      .lean();

    if(!user){
        return res.status(403).json({
            success : false ,
            message : "provider account is unavailable or Inactive"
        })
    }  

    const updatedProfile = await ProviderProfile.findOneAndUpdate(
        {
            userId : providerId,
            is_online : true
        },
        {
            $set : {
                current_location : {
                    type : "Point",
                    coordinates : [longitude, latitude]
                },
                location_updated_at : new Date(),
            }
        },
        {
            returnDocument : "after",
            projection : "_id current_location location_updated_at is_online"
        }
    )

    if(!updatedProfile){
        const profileExists = await ProviderProfile.exists({
            userId : providerId
        })
        if(!profileExists){
            return res.status(404).json({
                success : false ,
                message : "Provider profile not found."
            })
        }

        return res.status(403).json({
            success : false ,
            messgae : "You must be online to update your live location."
        })
    }

    return res.status(200).json({
      success: true,
      message: "Provider location updated successfully.",
      data: {
        latitude:
          updatedProfile.current_location.coordinates[1],
        longitude:
          updatedProfile.current_location.coordinates[0],
        location_updated_at: updatedProfile.location_updated_at,
      },
    });
  } catch (error) {
    console.error("Update provider location error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_LOCATION_UPDATE_FAILED",
      message: "Unable to update provider location.",
    });
  }
};
