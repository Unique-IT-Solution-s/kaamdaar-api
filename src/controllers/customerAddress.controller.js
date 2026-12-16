import mongoose from "mongoose";
import CustomerProfile from "../models/CustomerProfile.js";
import CustomerAddress from "../models/CustomerAddress.js";
import { resolvePincode } from "../utils/resolvePincode.js";

import { latLngToCell } from "h3-js";

const getReferenceId = (value) => {
  if (!value) return null;
  return value._id ? value._id.toString() : value.toString();
};

// Normalize post-office names for comparison
const normalizePostOfficeName = (name) => {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*/g, "")
    .replace(/\s+/g, " ");
};

export const addCustomerAddress = async (req, res) => {
  let session;

  try {
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;
    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    if (userType !== "CUSTOMER") {
      return res.status(403).json({
        success: false,
        message: "Only customers can add customer addresses.",
      });
    }

    const {
      label,
      address_line1,
      address_line2,
      landmark,
      postal_code,
      post_office,
      latitude,
      longitude,
    } = req.body;

    if (
      typeof label !== "string" ||
      typeof address_line1 !== "string" ||
      typeof postal_code !== "string" ||
      typeof post_office !== "string" ||
      !label.trim() ||
      !address_line1.trim() ||
      !postal_code.trim() ||
      !post_office.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Label, address, postal code and post office are required.",
      });
    }

    // STEP 4: VALIDATE LABEL
    const normalizedLabel = label.trim().toUpperCase();
    if (!["HOME", "OFFICE", "OTHER"].includes(normalizedLabel)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address label. Use HOME, OFFICE or OTHER.",
      });
    }

    // -------------------------------------
    // STEP 5: VALIDATE ADDRESS FIELDS

    const normalizedAddress = address_line1.trim();

    if (normalizedAddress.length > 150) {
      return res.status(400).json({
        success: false,
        message: "Address line must not exceed 150 characters.",
      });
    }

    if (
      address_line2 !== undefined &&
      address_line2 !== null &&
      (typeof address_line2 !== "string" || address_line2.trim().length > 150)
    ) {
      return res.status(400).json({
        success: false,
        message: "Address line 2 must not exceed 150 characters.",
      });
    }

    if (
      landmark !== undefined &&
      landmark !== null &&
      (typeof landmark !== "string" || landmark.trim().length > 100)
    ) {
      return res.status(400).json({
        success: false,
        message: "Landmark must not exceed 100 characters.",
      });
    }

    // -------------------------------------
    // STEP 6: VALIDATE PIN CODE

    const normalizedPostalCode = postal_code.trim();

    if (!/^[1-9][0-9]{5}$/.test(normalizedPostalCode)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid 6-digit PIN code.",
      });
    }

    // -------------------------------------
    // STEP 7: VALIDATE CUSTOMER COORDINATES

    // Coordinates are mandatory because H3 indexing
    // and nearby provider matching depend on them.

    if (
      typeof latitude !== "number" ||
      typeof longitude !== "number" ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({
        success: false,
        code: "INVALID_COORDINATES",
        message: "Valid customer latitude and longitude are required.",
      });
    }

    // -------------------------------------
    // STEP 8: GENERATE CUSTOMER H3 INDEX

    const CUSTOMER_H3_RESOLUTION = 8;

    let customerH3Index;

    try {
      customerH3Index = latLngToCell(
        latitude,
        longitude,
        CUSTOMER_H3_RESOLUTION,
      );
    } catch (h3Error) {
      console.error("Customer H3 generation error:", h3Error);

      return res.status(400).json({
        success: false,
        code: "H3_GENERATION_FAILED",
        message: "Unable to process customer location.",
      });
    }

    if (!customerH3Index) {
      return res.status(400).json({
        success: false,
        code: "INVALID_H3_INDEX",
        message: "Unable to generate customer H3 index.",
      });
    }

    // -------------------------------------
    // STEP 9: RESOLVE PIN CODE

    const location = await resolvePincode(normalizedPostalCode);

    const { city, state, country, pincode } = location || {};

    if (!city || !state || !country || !pincode || !pincode._id) {
      return res.status(404).json({
        success: false,
        message: "Location details not found for this PIN code.",
      });
    }

    // -------------------------------------
    // STEP 10: VERIFY LOCATION REFERENCES

    if (
      !city._id ||
      !state._id ||
      !country._id ||
      getReferenceId(city.state_id) !== getReferenceId(state._id) ||
      getReferenceId(city.country_id) !== getReferenceId(country._id) ||
      getReferenceId(state.country_id) !== getReferenceId(country._id)
    ) {
      return res.status(409).json({
        success: false,
        message: "PIN code location mapping is inconsistent.",
      });
    }

    // Verify that the Pincode belongs to the resolved city,
    // when its city reference is available.

    if (
      pincode.city_id &&
      getReferenceId(pincode.city_id) !== getReferenceId(city._id)
    ) {
      return res.status(409).json({
        success: false,
        message: "PIN code does not belong to the resolved city.",
      });
    }

    // -------------------------------------
    // STEP 11: VERIFY LOCATION STATUS

    if (!city.is_active || !state.is_active || !country.is_active) {
      return res.status(400).json({
        success: false,
        message: "This location is currently unavailable.",
      });
    }

    const normalizedPostOffice = normalizePostOfficeName(post_office);

    const selectedPostOffice = pincode.post_offices?.find(
      (office) => normalizePostOfficeName(office.name) === normalizedPostOffice,
    );

    if (!selectedPostOffice) {
      return res.status(400).json({
        success: false,
        code: "INVALID_POST_OFFICE",
        message: "Selected post office does not belong to this PIN code.",
      });
    }

    session = await mongoose.startSession();

    let savedAddressId = null;

    await session.withTransaction(async () => {
      // Reset callback output in case the transaction retries.
      savedAddressId = null;

      const customerProfile = await CustomerProfile.findOne({
        userId,
      }).session(session);

      if (!customerProfile) {
        const error = new Error("Customer profile not found.");
        error.statusCode = 404;
        throw error;
      }

      const actualAddressCount = await CustomerAddress.countDocuments({
        customer_id: customerProfile._id,
      }).session(session);

      if (actualAddressCount >= 5) {
        const error = new Error("You can add a maximum of 5 addresses.");
        error.statusCode = 409;
        throw error;
      }

      customerProfile.address_count = actualAddressCount + 1;

      await customerProfile.save({ session });

      // First saved address becomes default.
      const isDefault = actualAddressCount === 0;

      const [address] = await CustomerAddress.create(
        [
          {
            customer_id: customerProfile._id,

            label: normalizedLabel,

            address_line1: normalizedAddress,

            address_line2: address_line2?.trim() || null,

            landmark: landmark?.trim() || null,

            // Location references
            city_id: city._id,
            pincode_id: pincode._id,

            postal_code: normalizedPostalCode,
            post_office: selectedPostOffice.name,

            // Actual customer's coordinates
            latitude,
            longitude,

            // Backend-generated H3 index
            h3_index: customerH3Index,

            is_default: isDefault,
          },
        ],
        { session },
      );

      savedAddressId = address._id;
    });

    // STEP 18: FETCH SAVED ADDRESS

    const savedAddress = await CustomerAddress.findOne({
      _id: savedAddressId,
      customer_id: (
        await CustomerProfile.findOne({ userId }).select("_id").lean()
      )?._id,
    })
      .populate({
        path: "city_id",
        select: "city_name state_id country_id",
        populate: [
          {
            path: "state_id",
            select: "state_name country_id",
          },
          {
            path: "country_id",
            select: "country_name country_code",
          },
        ],
      })
      .populate({
        path: "pincode_id",
      })
      .lean();

    if (!savedAddress) {
      return res.status(500).json({
        success: false,
        message: "Address was created but could not be retrieved.",
      });
    }

    return res.status(201).json({
      success: true,
      message: "Address added successfully.",
      data: {
        address: savedAddress,
        coordinates_available: true,
        h3_resolution: CUSTOMER_H3_RESOLUTION,
      },
    });
  } catch (error) {
    console.error("Add customer address error:", error.message);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "A conflicting address record already exists.",
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode
        ? error.message
        : "Failed to add customer address.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

export const makeDefaultCustomerAddress = async (req, res) => {
  let session;

  try {
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;

    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    if (userType !== "CUSTOMER") {
      return res.status(403).json({
        success: false,
        message: "Only customers can change their default address.",
      });
    }

    const { addressId } = req.params;

    if (!mongoose.isValidObjectId(addressId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address ID.",
      });
    }

    // -------------------------------------
    // STEP 3: START TRANSACTION

    session = await mongoose.startSession();

    let customerProfileId = null;

    await session.withTransaction(async () => {
      // Reset transaction output in case of retry.
      customerProfileId = null;

      // -------------------------------------
      // STEP 4: FIND CUSTOMER PROFILE

      const customerProfile = await CustomerProfile.findOne({
        userId,
      })
        .select("_id")
        .session(session);

      if (!customerProfile) {
        const error = new Error("Customer profile not found.");
        error.statusCode = 404;
        throw error;
      }

      customerProfileId = customerProfile._id;

      // -------------------------------------
      // STEP 5: VERIFY ADDRESS OWNERSHIP

      const selectedAddress = await CustomerAddress.findOne({
        _id: addressId,
        customer_id: customerProfileId,
      })
        .select("_id is_default")
        .session(session);

      if (!selectedAddress) {
        const error = new Error("Address not found.");
        error.statusCode = 404;
        throw error;
      }

      // -------------------------------------
      // STEP 6: REMOVE EXISTING DEFAULT

      await CustomerAddress.updateMany(
        {
          customer_id: customerProfileId,
          is_default: true,
        },
        {
          $set: {
            is_default: false,
          },
        },
        {
          session,
        },
      );

      // -------------------------------------
      // STEP 7: SET SELECTED ADDRESS DEFAULT

      const updateResult = await CustomerAddress.updateOne(
        {
          _id: addressId,
          customer_id: customerProfileId,
        },
        {
          $set: {
            is_default: true,
          },
        },
        {
          session,
          runValidators: true,
        },
      );

      if (updateResult.matchedCount !== 1) {
        const error = new Error("Unable to set this address as default.");
        error.statusCode = 409;
        throw error;
      }
    });

    // -------------------------------------
    // STEP 8: FETCH UPDATED ADDRESS

    const updatedAddress = await CustomerAddress.findOne({
      _id: addressId,
      customer_id: customerProfileId,
      is_default: true,
    })
      .populate({
        path: "city_id",
        select: "city_name state_id country_id",
        populate: [
          {
            path: "state_id",
            select: "state_name country_id",
          },
          {
            path: "country_id",
            select: "country_name country_code",
          },
        ],
      })
      .lean();

    if (!updatedAddress) {
      return res.status(409).json({
        success: false,
        message: "Address could not be confirmed as the default address.",
      });
    }

    // -------------------------------------
    // STEP 9: SUCCESS RESPONSE

    return res.status(200).json({
      success: true,
      message: "Default address updated successfully.",
      data: {
        address: updatedAddress,
        coordinates_available:
          updatedAddress.latitude != null && updatedAddress.longitude != null,
      },
    });
  } catch (error) {
    console.error("Make default address error:", error);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        code: "DEFAULT_ADDRESS_CONFLICT",
        message:
          "A default address already exists for this customer. Please retry.",
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode
        ? error.message
        : "Failed to update default address.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

export const deleteCustomerAddress = async (req, res) => {
  let session;
  try {
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;
    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    if (userType !== "CUSTOMER") {
      return res.status(403).json({
        success: false,
        message: "Only customers can delete customer addresses.",
      });
    }

    const { addressId } = req.params;

    if (!mongoose.isValidObjectId(addressId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address ID.",
      });
    }

    session = await mongoose.startSession();

    let deletedAddressId = null;
    let newDefaultAddressId = null;
    let customerProfileId = null;
    let remainingAddressCount = 0;

    await session.withTransaction(async () => {
      // Reset output variables in case transaction retries.
      deletedAddressId = null;
      newDefaultAddressId = null;
      customerProfileId = null;
      remainingAddressCount = 0;

      // -------------------------------------
      // STEP 4: FIND CUSTOMER PROFILE

      const customerProfile = await CustomerProfile.findOne({
        userId,
      })
        .select("_id address_count")
        .session(session);

      if (!customerProfile) {
        const error = new Error("Customer profile not found.");
        error.statusCode = 404;
        throw error;
      }

      customerProfileId = customerProfile._id;

      // -------------------------------------
      // STEP 5: VERIFY ADDRESS OWNERSHIP

      const address = await CustomerAddress.findOne({
        _id: addressId,
        customer_id: customerProfileId,
      })
        .select("_id is_default")
        .session(session);

      if (!address) {
        const error = new Error("Address not found.");
        error.statusCode = 404;
        throw error;
      }

      const wasDefault = address.is_default;

      // -------------------------------------
      // STEP 6: DELETE ADDRESS

      const deleteResult = await CustomerAddress.deleteOne(
        {
          _id: address._id,
          customer_id: customerProfileId,
        },
        {
          session,
        },
      );

      if (deleteResult.deletedCount !== 1) {
        const error = new Error("Unable to delete the address.");
        error.statusCode = 409;
        throw error;
      }

      deletedAddressId = address._id;

      // -------------------------------------
      // STEP 7: COUNT REMAINING ADDRESSES

      remainingAddressCount = await CustomerAddress.countDocuments({
        customer_id: customerProfileId,
      }).session(session);

      // -------------------------------------
      // STEP 8: SYNCHRONIZE ADDRESS COUNT

      const profileUpdateResult = await CustomerProfile.updateOne(
        {
          _id: customerProfileId,
        },
        {
          $set: {
            address_count: remainingAddressCount,
          },
        },
        {
          session,
        },
      );

      if (profileUpdateResult.matchedCount !== 1) {
        const error = new Error(
          "Unable to synchronize customer address count.",
        );
        error.statusCode = 409;
        throw error;
      }

      // -------------------------------------
      // STEP 9: REASSIGN DEFAULT IF REQUIRED

      if (wasDefault && remainingAddressCount > 0) {
        // Select the newest remaining address.
        const remainingAddress = await CustomerAddress.findOne({
          customer_id: customerProfileId,
        })
          .sort({
            created_at: -1,
            _id: -1,
          })
          .select("_id")
          .session(session);

        if (!remainingAddress) {
          const error = new Error(
            "Unable to find another address for default assignment.",
          );
          error.statusCode = 409;
          throw error;
        }

        // Ensure no other address is marked default.
        await CustomerAddress.updateMany(
          {
            customer_id: customerProfileId,
            is_default: true,
          },
          {
            $set: {
              is_default: false,
            },
          },
          {
            session,
          },
        );

        // Set the newest remaining address as default.
        const defaultUpdateResult = await CustomerAddress.updateOne(
          {
            _id: remainingAddress._id,
            customer_id: customerProfileId,
          },
          {
            $set: {
              is_default: true,
            },
          },
          {
            session,
            runValidators: true,
          },
        );

        if (defaultUpdateResult.matchedCount !== 1) {
          const error = new Error("Unable to assign a new default address.");
          error.statusCode = 409;
          throw error;
        }

        newDefaultAddressId = remainingAddress._id;
      }
    });

    let nextDefaultAddress = null;

    if (newDefaultAddressId) {
      nextDefaultAddress = await CustomerAddress.findOne({
        _id: newDefaultAddressId,
        customer_id: customerProfileId,
        is_default: true,
      })
        .populate({
          path: "city_id",
          select: "city_name state_id country_id",
          populate: [
            {
              path: "state_id",
              select: "state_name country_id",
            },
            {
              path: "country_id",
              select: "country_name country_code",
            },
          ],
        })
        .populate({
          path: "pincode_id",
        })
        .lean();

      if (!nextDefaultAddress) {
        return res.status(409).json({
          success: false,
          message:
            "Address deleted, but the new default address could not be retrieved.",
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: "Address deleted successfully.",
      data: {
        deleted_address_id: deletedAddressId,

        remaining_addresses: remainingAddressCount,

        new_default_address_id: newDefaultAddressId,

        new_default_address: nextDefaultAddress,

        coordinates_available: nextDefaultAddress
          ? nextDefaultAddress.latitude != null &&
            nextDefaultAddress.longitude != null
          : false,
      },
    });
  } catch (error) {
    console.error("Delete customer address error:", error);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        code: "DEFAULT_ADDRESS_CONFLICT",
        message:
          "A default address already exists for this customer. Please retry.",
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode
        ? error.message
        : "Failed to delete customer address.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};

export const updateCustomerAddress = async (req, res) => {
  try {
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;
    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }
    if (userType !== "CUSTOMER") {
      return res.status(403).json({
        success: false,
        message: "Only customers can update customer addresses.",
      });
    }

    const { addressId } = req.params;
    if (!mongoose.isValidObjectId(addressId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address ID.",
      });
    }

    const body = req.body || {};
    const allowedFields = [
      "label",
      "address_line1",
      "address_line2",
      "landmark",
      "postal_code",
      "post_office",
      "latitude",
      "longitude",
    ];

    const invalidFields = Object.keys(body).filter(
      (field) => !allowedFields.includes(field),
    );

    if (invalidFields.length > 0) {
      return res.status(400).json({
        success: false,
        code: "INVALID_FIELDS",
        message: "Invalid fields provided.",
        invalid_fields: invalidFields,
      });
    }

    if (Object.keys(body).length === 0) {
      return res.status(400).json({
        success: false,
        message: "Please provide at least one field to update.",
      });
    }

    // -------------------------------------
    // STEP 4: FIND CUSTOMER PROFILE

    const customerProfile = await CustomerProfile.findOne({
      userId,
    }).select("_id");

    if (!customerProfile) {
      return res.status(404).json({
        success: false,
        message: "Customer profile not found.",
      });
    }

    // -------------------------------------
    // STEP 5: VERIFY ADDRESS OWNERSHIP

    const existingAddress = await CustomerAddress.findOne({
      _id: addressId,
      customer_id: customerProfile._id,
    }).select(
      "_id postal_code post_office latitude longitude city_id pincode_id h3_index",
    );

    if (!existingAddress) {
      return res.status(404).json({
        success: false,
        message: "Address not found.",
      });
    }

    // -------------------------------------
    // STEP 6: PREPARE UPDATE DATA

    const updateData = {};

    const {
      label,
      address_line1,
      address_line2,
      landmark,
      postal_code,
      post_office,
      latitude,
      longitude,
    } = body;

    // -------------------------------------
    // STEP 7: VALIDATE LABEL

    if (label !== undefined) {
      if (typeof label !== "string" || !label.trim()) {
        return res.status(400).json({
          success: false,
          message: "Please provide a valid address label.",
        });
      }

      const normalizedLabel = label.trim().toUpperCase();

      if (!["HOME", "OFFICE", "OTHER"].includes(normalizedLabel)) {
        return res.status(400).json({
          success: false,
          message: "Invalid address label. Use HOME, OFFICE or OTHER.",
        });
      }

      updateData.label = normalizedLabel;
    }

    // -------------------------------------
    // STEP 8: VALIDATE ADDRESS LINE 1

    if (address_line1 !== undefined) {
      if (typeof address_line1 !== "string" || !address_line1.trim()) {
        return res.status(400).json({
          success: false,
          message: "Address line 1 cannot be empty.",
        });
      }

      const normalizedAddress = address_line1.trim();

      if (normalizedAddress.length > 150) {
        return res.status(400).json({
          success: false,
          message: "Address line must not exceed 150 characters.",
        });
      }

      updateData.address_line1 = normalizedAddress;
    }

    // -------------------------------------
    // STEP 9: VALIDATE ADDRESS LINE 2

    if (address_line2 !== undefined) {
      if (address_line2 !== null && typeof address_line2 !== "string") {
        return res.status(400).json({
          success: false,
          message: "Address line 2 must be a string or null.",
        });
      }

      if (
        typeof address_line2 === "string" &&
        address_line2.trim().length > 150
      ) {
        return res.status(400).json({
          success: false,
          message: "Address line 2 must not exceed 150 characters.",
        });
      }

      updateData.address_line2 =
        typeof address_line2 === "string" ? address_line2.trim() || null : null;
    }

    // -------------------------------------
    // STEP 10: VALIDATE LANDMARK

    if (landmark !== undefined) {
      if (landmark !== null && typeof landmark !== "string") {
        return res.status(400).json({
          success: false,
          message: "Landmark must be a string or null.",
        });
      }

      if (typeof landmark === "string" && landmark.trim().length > 100) {
        return res.status(400).json({
          success: false,
          message: "Landmark must not exceed 100 characters.",
        });
      }

      updateData.landmark =
        typeof landmark === "string" ? landmark.trim() || null : null;
    }

    // -------------------------------------
    // STEP 11: VALIDATE PIN CODE

    let normalizedPostalCode = existingAddress.postal_code;

    if (postal_code !== undefined) {
      if (
        typeof postal_code !== "string" ||
        !/^[1-9][0-9]{5}$/.test(postal_code.trim())
      ) {
        return res.status(400).json({
          success: false,
          message: "Please provide a valid 6-digit PIN code.",
        });
      }

      normalizedPostalCode = postal_code.trim();
    }

    const isPostalCodeChanged =
      normalizedPostalCode !== existingAddress.postal_code;

    // A new PIN requires a new post-office selection.
    if (isPostalCodeChanged && post_office === undefined) {
      return res.status(400).json({
        success: false,
        code: "POST_OFFICE_REQUIRED",
        message: "Please select a post office for the new PIN code.",
      });
    }

    // -------------------------------------
    // STEP 12: DETERMINE POST OFFICE

    let normalizedPostOffice = existingAddress.post_office;

    if (post_office !== undefined) {
      if (typeof post_office !== "string" || !post_office.trim()) {
        return res.status(400).json({
          success: false,
          message: "Please provide a valid post office.",
        });
      }

      normalizedPostOffice = post_office.trim();
    }

    const isPostOfficeChanged =
      normalizePostOfficeName(normalizedPostOffice) !==
      normalizePostOfficeName(existingAddress.post_office);

    const isLocationChanged = isPostalCodeChanged || isPostOfficeChanged;

    // -------------------------------------
    // STEP 13: VALIDATE COORDINATES

    const hasLatitude = Object.prototype.hasOwnProperty.call(body, "latitude");

    const hasLongitude = Object.prototype.hasOwnProperty.call(
      body,
      "longitude",
    );

    if (hasLatitude !== hasLongitude) {
      return res.status(400).json({
        success: false,
        code: "INCOMPLETE_COORDINATES",
        message: "Latitude and longitude must be provided together.",
      });
    }

    const coordinatesProvided = hasLatitude && hasLongitude;

    if (coordinatesProvided) {
      if (
        typeof latitude !== "number" ||
        typeof longitude !== "number" ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return res.status(400).json({
          success: false,
          code: "INVALID_COORDINATES",
          message: "Please provide valid customer coordinates.",
        });
      }
    }

    // If the PIN/post office changes, require fresh coordinates.
    if (isLocationChanged && !coordinatesProvided) {
      return res.status(400).json({
        success: false,
        code: "NEW_COORDINATES_REQUIRED",
        message:
          "Please provide updated latitude and longitude when changing the PIN code or post office.",
      });
    }

    // -------------------------------------
    // STEP 14: RESOLVE PIN CODE IF REQUIRED

    let resolvedPincode = null;

    if (isLocationChanged) {
      const location = await resolvePincode(normalizedPostalCode);

      const { city, state, country, pincode } = location || {};

      resolvedPincode = pincode;

      // -------------------------------------
      // STEP 15: VALIDATE LOCATION REFERENCES

      if (
        !city ||
        !state ||
        !country ||
        !pincode ||
        !pincode._id ||
        !city._id ||
        !state._id ||
        !country._id ||
        getReferenceId(city.state_id) !== getReferenceId(state._id) ||
        getReferenceId(city.country_id) !== getReferenceId(country._id) ||
        getReferenceId(state.country_id) !== getReferenceId(country._id)
      ) {
        return res.status(409).json({
          success: false,
          message: "PIN code location mapping is inconsistent.",
        });
      }

      if (
        pincode.city_id &&
        getReferenceId(pincode.city_id) !== getReferenceId(city._id)
      ) {
        return res.status(409).json({
          success: false,
          message: "PIN code does not belong to the resolved city.",
        });
      }

      // -------------------------------------
      // STEP 16: VALIDATE LOCATION STATUS

      if (!city.is_active || !state.is_active || !country.is_active) {
        return res.status(400).json({
          success: false,
          message: "This location is currently unavailable.",
        });
      }

      // -------------------------------------
      // STEP 17: VALIDATE SELECTED POST OFFICE

      const selectedPostOffice = pincode.post_offices?.find(
        (office) =>
          normalizePostOfficeName(office.name) ===
          normalizePostOfficeName(normalizedPostOffice),
      );

      if (!selectedPostOffice) {
        return res.status(400).json({
          success: false,
          code: "INVALID_POST_OFFICE",
          message: "Selected post office does not belong to this PIN code.",
        });
      }

      // Update location references.
      updateData.postal_code = normalizedPostalCode;
      updateData.post_office = selectedPostOffice.name;
      updateData.city_id = city._id;
      updateData.pincode_id = pincode._id;
    }

    // -------------------------------------
    // STEP 18: GENERATE UPDATED H3 INDEX

    // If coordinates were supplied, generate a fresh H3 index.
    // Otherwise, preserve the existing H3 index.

    if (coordinatesProvided) {
      const CUSTOMER_H3_RESOLUTION = 8;

      try {
        updateData.latitude = latitude;
        updateData.longitude = longitude;

        updateData.h3_index = latLngToCell(
          latitude,
          longitude,
          CUSTOMER_H3_RESOLUTION,
        );
      } catch (h3Error) {
        console.error("Customer H3 generation error:", h3Error);

        return res.status(400).json({
          success: false,
          code: "H3_GENERATION_FAILED",
          message: "Unable to process updated customer location.",
        });
      }

      if (!updateData.h3_index) {
        return res.status(400).json({
          success: false,
          code: "INVALID_H3_INDEX",
          message: "Unable to generate customer H3 index.",
        });
      }
    }

    const updatedAddress = await CustomerAddress.findOneAndUpdate(
      {
        _id: addressId,
        customer_id: customerProfile._id,
      },
      {
        $set: updateData,
      },
      {
        returnDocument: "after",
        runValidators: true,
      },
    )
      .populate({
        path: "city_id",
        select: "city_name state_id country_id",
        populate: [
          {
            path: "state_id",
            select: "state_name country_id",
          },
          {
            path: "country_id",
            select: "country_name country_code",
          },
        ],
      })
      .populate({
        path: "pincode_id",
      })
      .lean();

    if (!updatedAddress) {
      return res.status(404).json({
        success: false,
        message: "Address not found or could not be updated.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Address updated successfully.",
      data: {
        address: updatedAddress,

        coordinates_available:
          updatedAddress.latitude != null && updatedAddress.longitude != null,

        h3_resolution: 8,

        location_changed: isLocationChanged,

        h3_index_updated: coordinatesProvided,

        pincode_area: {
          post_offices:
            resolvedPincode?.post_offices?.map((office) => ({
              name: office.name,
            })) || [],
        },
      },
    });
  } catch (error) {
    console.error("Update customer address error:", error);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "Address update conflicts with an existing database record.",
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode
        ? error.message
        : "Failed to update customer address.",
    });
  }
};

export const getCustomerAddresses = async (req, res) => {
  try {
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;
    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({
        success: false,
        message: "Valid customer authentication is required.",
      });
    }

    if (userType !== "CUSTOMER") {
      return res.status(403).json({
        success: false,
        message: "Only customers can access their addresses.",
      });
    }


    const customerProfile = await CustomerProfile.findOne({
      userId,
    }).select("_id address_count");

    if (!customerProfile) {
      return res.status(404).json({
        success: false,
        message: "Customer profile not found.",
      });
    }


    const addresses = await CustomerAddress.find({
      customer_id: customerProfile._id,
    })
      .select(
        [
          "_id",
          "customer_id",
          "label",
          "address_line1",
          "address_line2",
          "landmark",
          "city_id",
          "pincode_id",
          "postal_code",
          "post_office",
          "latitude",
          "longitude",
          "h3_index",
          "is_default",
          "created_at",
          "updated_at",
        ].join(" "),
      )
      .populate({
        path: "city_id",
        select: "city_name state_id country_id",
        populate: [
          {
            path: "state_id",
            select: "state_name country_id",
          },
          {
            path: "country_id",
            select: "country_name country_code",
          },
        ],
      })
      .populate({
        path: "pincode_id",
      })
      .sort({
        is_default: -1,
        created_at: -1,
        _id: -1,
      })
      .lean();

    // -------------------------------------
    // STEP 4: FORMAT ADDRESSES

    const formattedAddresses = addresses.map((address) => ({
      ...address,

      coordinates_available:
        address.latitude != null && address.longitude != null,

      h3_index_available:
        typeof address.h3_index === "string" && address.h3_index.length > 0,
    }));

    const actualAddressCount = addresses.length;

    const addressLimit = 5;

    const remainingAddresses = Math.max(0, addressLimit - actualAddressCount);

    return res.status(200).json({
      success: true,

      message: actualAddressCount
        ? "Customer addresses fetched successfully."
        : "No addresses found for this customer.",

      data: {
        total_addresses: actualAddressCount,

        address_limit: addressLimit,

        remaining_addresses: remainingAddresses,

        addresses: formattedAddresses,
      },
    });
  } catch (error) {
    console.error("Get customer addresses error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch customer addresses.",
    });
  }
};
