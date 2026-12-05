import mongoose from "mongoose";
import CustomerProfile from "../models/CustomerProfile.js";
import CustomerAddress from "../models/CustomerAddress.js";
import { resolvePincode } from "../utils/resolvePincode.js";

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
    // STEP 1: Authenticated user
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;

    if (!userId) {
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

    // STEP 2: Extract request body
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

    // STEP 3: Validate required fields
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

    // STEP 4: Validate label
    const normalizedLabel = label.trim().toUpperCase();

    if (!["HOME", "OFFICE", "OTHER"].includes(normalizedLabel)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address label. Use HOME, OFFICE or OTHER.",
      });
    }

    // STEP 5: Validate address fields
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

    // STEP 6: Validate PIN code
    const normalizedPostalCode = postal_code.trim();

    if (!/^[1-9][0-9]{5}$/.test(normalizedPostalCode)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid 6-digit PIN code.",
      });
    }

    // STEP 7: Validate optional customer coordinates
    const hasLatitude = latitude !== undefined && latitude !== null;
    const hasLongitude = longitude !== undefined && longitude !== null;

    if (hasLatitude !== hasLongitude) {
      return res.status(400).json({
        success: false,
        code: "INCOMPLETE_COORDINATES",
        message: "Latitude and longitude must be provided together.",
      });
    }

    let customerLatitude = null;
    let customerLongitude = null;

    if (hasLatitude && hasLongitude) {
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

      customerLatitude = latitude;
      customerLongitude = longitude;
    }

    // STEP 8: Resolve PIN code
    const location = await resolvePincode(normalizedPostalCode);

    const { city, state, country, pincode } = location;

    if (!city || !state || !country || !pincode) {
      return res.status(404).json({
        success: false,
        message: "Location details not found for this PIN code.",
      });
    }

    // STEP 9: Verify location references
    if (
      city.state_id.toString() !== state._id.toString() ||
      city.country_id.toString() !== country._id.toString() ||
      state.country_id.toString() !== country._id.toString()
    ) {
      return res.status(409).json({
        success: false,
        message: "PIN code location mapping is inconsistent.",
      });
    }

    // STEP 10: Verify location status
    if (!city.is_active || !state.is_active || !country.is_active) {
      return res.status(400).json({
        success: false,
        message: "This location is currently unavailable.",
      });
    }

    // STEP 11: Validate selected post office
    const normalizePostOfficeName = (name) =>
      String(name || "")
        .trim()
        .toLowerCase()
        .replace(/\s*\([^)]*\)\s*/g, "")
        .replace(/\s+/g, " ");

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

    // STEP 12: Start transaction
    session = await mongoose.startSession();

    let savedAddressId = null;

    await session.withTransaction(async () => {
      const customerProfile = await CustomerProfile.findOne({
        userId,
      }).session(session);

      if (!customerProfile) {
        const error = new Error("Customer profile not found.");
        error.statusCode = 404;
        throw error;
      }

      // Count actual address documents
      const actualAddressCount = await CustomerAddress.countDocuments({
        customer_id: customerProfile._id,
      }).session(session);

      if (actualAddressCount >= 5) {
        const error = new Error("You can add a maximum of 5 addresses.");
        error.statusCode = 409;
        throw error;
      }

      // Synchronize profile count with actual documents
      customerProfile.address_count = actualAddressCount + 1;
      await customerProfile.save({ session });

      // First address becomes default
      const isDefault = actualAddressCount === 0;

      const [address] = await CustomerAddress.create(
        [
          {
            customer_id: customerProfile._id,

            label: normalizedLabel,
            address_line1: normalizedAddress,
            address_line2: address_line2?.trim() || null,
            landmark: landmark?.trim() || null,

            city_id: city._id,
            postal_code: normalizedPostalCode,
            post_office: selectedPostOffice.name,

            // Actual customer's device coordinates, if available
            latitude: customerLatitude,
            longitude: customerLongitude,

            is_default: isDefault,
          },
        ],
        { session },
      );

      savedAddressId = address._id;
    });

    // STEP 13: Fetch saved address
    const savedAddress = await CustomerAddress.findById(savedAddressId)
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
        coordinates_available:
          savedAddress.latitude !== null && savedAddress.longitude !== null,
      },
    });
  } catch (error) {
    console.error("Add customer address error:", error);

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
    // STEP 1: Get authenticated user
    const userId = req.user?.id;
    const userType = req.user?.user?.user_type ?? req.user?.user_type;
    console.log("user id", userId);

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

    if (!mongoose.Types.ObjectId.isValid(addressId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address ID.",
      });
    }

    // STEP 4: Find customer profile
    const customerProfile = await CustomerProfile.findOne({
      userId,
    }).select("_id");

    if (!customerProfile) {
      return res.status(404).json({
        success: false,
        message: "Customer profile not found.",
      });
    }
    console.log("customer profile", customerProfile);

    // console.log("addressid", addressId)
    // console.log("customer profile id", customerProfile._id.toString())
    // STEP 5: Find address and verify ownership
    const selectedAddress = await CustomerAddress.findOne({
      _id: addressId,
      customer_id: customerProfile._id,
    }).select("_id is_default");

    if (!selectedAddress) {
      return res.status(404).json({
        success: false,
        message: "Address not found.",
      });
    }

    // STEP 6: Check if already default
    if (selectedAddress.is_default) {
      const currentAddress = await CustomerAddress.findOne({
        _id: addressId,
        customer_id: customerProfile._id,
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

      return res.status(200).json({
        success: true,
        message: "This address is already your default address.",
        data: {
          address: currentAddress,
        },
      });
    }

    // STEP 7: Start transaction
    session = await mongoose.startSession();

    await session.withTransaction(async () => {
      // STEP 8: Remove default status from existing address
      await CustomerAddress.updateMany(
        {
          customer_id: customerProfile._id,
          is_default: true,
        },
        {
          $set: { is_default: false },
        },
        { session },
      );

      // STEP 9: Make selected address the default
      const updateResult = await CustomerAddress.updateOne(
        {
          _id: addressId,
          customer_id: customerProfile._id,
        },
        {
          $set: { is_default: true },
        },
        { session },
      );

      if (updateResult.matchedCount !== 1) {
        const error = new Error("Unable to set this address as default.");
        error.statusCode = 404;
        throw error;
      }
    });

    // STEP 10: Fetch updated address
    const updatedAddress = await CustomerAddress.findOne({
      _id: addressId,
      customer_id: customerProfile._id,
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
      return res.status(404).json({
        success: false,
        message: "Updated address not found.",
      });
    }

    // STEP 11: Success response
    return res.status(200).json({
      success: true,
      message: "Default address updated successfully.",
      data: {
        address: updatedAddress,
        coordinates_available:
          updatedAddress.latitude !== null &&
          updatedAddress.latitude !== undefined &&
          updatedAddress.longitude !== null &&
          updatedAddress.longitude !== undefined,
      },
    });
  } catch (error) {
    console.error("Make default address error:", error);

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "A default address already exists for this customer.",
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

    if (!mongoose.Types.ObjectId.isValid(addressId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address ID.",
      });
    }

    session = await mongoose.startSession();

    let deletedAddressId = null;
    let newDefaultAddressId = null;

    // STEP ::: Find customer profile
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

    const customerProfileId = customerProfile._id;
    await session.withTransaction(async () => {
      // STEP ::: Find address and verify ownership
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

      // STEP ::: Delete address
      const deleteResult = await CustomerAddress.deleteOne(
        {
          _id: address._id,
          customer_id: customerProfile._id,
        },
        { session },
      );

      if (deleteResult.deletedCount !== 1) {
        const error = new Error("Unable to delete the address.");
        error.statusCode = 409;
        throw error;
      }

      deletedAddressId = address._id;

      // STEP ::: Count remaining addresses
      const remainingAddressCount = await CustomerAddress.countDocuments({
        customer_id: customerProfile._id,
      }).session(session);

      // STEP 9: Synchronize customer address count
      const profileUpdateResult = await CustomerProfile.updateOne(
        {
          _id: customerProfile._id,
        },
        {
          $set: {
            address_count: remainingAddressCount,
          },
        },
        { session },
      );

      if (profileUpdateResult.matchedCount !== 1) {
        const error = new Error(
          "Unable to synchronize customer address count.",
        );
        error.statusCode = 409;
        throw error;
      }

      // STEP 10: Reassign default address if necessary
      if (wasDefault && remainingAddressCount > 0) {
        // Find the next address
        const remainingAddress = await CustomerAddress.findOne({
          customer_id: customerProfile._id,
        })
          .sort({ created_at: -1, _id: -1 })
          .select("_id")
          .session(session);

        if (!remainingAddress) {
          const error = new Error(
            "Unable to find another address for default assignment.",
          );
          error.statusCode = 409;
          throw error;
        }

        // First unset any existing default addresses
        await CustomerAddress.updateMany(
          {
            customer_id: customerProfile._id,
            is_default: true,
          },
          {
            $set: {
              is_default: false,
            },
          },
          { session },
        );

        // Assign the new default address
        const defaultUpdateResult = await CustomerAddress.updateOne(
          {
            _id: remainingAddress._id,
            customer_id: customerProfile._id,
          },
          {
            $set: {
              is_default: true,
            },
          },
          { session },
        );

        if (defaultUpdateResult.matchedCount !== 1) {
          const error = new Error("Unable to assign a new default address.");
          error.statusCode = 409;
          throw error;
        }

        newDefaultAddressId = remainingAddress._id;
      }
    });

    // STEP 11: Fetch new default address with location details
    let nextDefaultAddress = null;

    if (newDefaultAddressId) {
      nextDefaultAddress = await CustomerAddress.findOne({
        _id: newDefaultAddressId,
        customer_id: customerProfileId,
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
    }

    return res.status(200).json({
      success: true,
      message: "Address deleted successfully.",
      data: {
        deleted_address_id: deletedAddressId,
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
        message: "A conflicting address record already exists.",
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

    const customerProfile = await CustomerProfile.findOne({
      userId,
    }).select("_id");

    if (!customerProfile) {
      return res.status(404).json({
        success: false,
        message: "Customer profile not found.",
      });
    }

    const existingAddress = await CustomerAddress.findOne({
      _id: addressId,
      customer_id: customerProfile._id,
    }).select("_id postal_code post_office latitude longitude city_id");

    if (!existingAddress) {
      return res.status(404).json({
        success: false,
        message: "Address not found.",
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

    const invalidFields = Object.keys(req.body).filter(
      (field) => !allowedFields.includes(field),
    );

    if (invalidFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: "Invalid fields provided.",
        invalid_fields: invalidFields,
      });
    }

    if (Object.keys(req.body).length === 0) {
      return res.status(400).json({
        success: false,
        message: "Please provide at least one field to update.",
      });
    }

    const updateData = {};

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

    // STEP 11: Validate PIN code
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

    // STEP 12: Require post office when PIN code changes
    if (isPostalCodeChanged && post_office === undefined) {
      return res.status(400).json({
        success: false,
        message: "Please select a post office for the new PIN code.",
      });
    }

    // STEP 13: Resolve location when PIN or post office changes
    const isPostOfficeProvided = post_office !== undefined;

    const shouldResolveLocation = isPostalCodeChanged || isPostOfficeProvided;

    let pincode = null;
    let isLocationChanged = false;

    if (shouldResolveLocation) {
      if (typeof post_office !== "string" || !post_office.trim()) {
        return res.status(400).json({
          success: false,
          message: "Please provide a valid post office.",
        });
      }

      const location = await resolvePincode(normalizedPostalCode);

      const { city, state, country } = location;
      pincode = location.pincode;

      // STEP 14: Verify location references
      if (
        !city ||
        !state ||
        !country ||
        !pincode ||
        !city.state_id ||
        !city.country_id ||
        !state.country_id ||
        city.state_id.toString() !== state._id.toString() ||
        city.country_id.toString() !== country._id.toString() ||
        state.country_id.toString() !== country._id.toString()
      ) {
        return res.status(409).json({
          success: false,
          message: "PIN code location mapping is inconsistent.",
        });
      }

      // STEP 15: Validate selected post office
      const selectedPostOffice = pincode.post_offices.find(
        (office) =>
          normalizePostOfficeName(office.name) ===
          normalizePostOfficeName(post_office),
      );

      if (!selectedPostOffice) {
        return res.status(400).json({
          success: false,
          message: "Selected post office does not belong to this PIN code.",
        });
      }

      updateData.postal_code = normalizedPostalCode;
      updateData.post_office = selectedPostOffice.name;
      updateData.city_id = city._id;

      isLocationChanged =
        isPostalCodeChanged ||
        normalizePostOfficeName(existingAddress.post_office) !==
          normalizePostOfficeName(selectedPostOffice.name);
    }

    // STEP 16: Validate customer coordinates
    const hasLatitude = Object.prototype.hasOwnProperty.call(
      req.body,
      "latitude",
    );

    const hasLongitude = Object.prototype.hasOwnProperty.call(
      req.body,
      "longitude",
    );

    if (hasLatitude !== hasLongitude) {
      return res.status(400).json({
        success: false,
        message: "Latitude and longitude must be provided together.",
      });
    }

    if (hasLatitude && hasLongitude) {
      const bothNull = latitude === null && longitude === null;

      const bothValidNumbers =
        typeof latitude === "number" &&
        typeof longitude === "number" &&
        Number.isFinite(latitude) &&
        Number.isFinite(longitude) &&
        latitude >= -90 &&
        latitude <= 90 &&
        longitude >= -180 &&
        longitude <= 180;

      if (!bothNull && !bothValidNumbers) {
        return res.status(400).json({
          success: false,
          message:
            "Please provide valid latitude and longitude, or set both to null.",
        });
      }

      updateData.latitude = latitude;
      updateData.longitude = longitude;
    } else if (isLocationChanged) {
      // Old coordinates may belong to the previous location.
      // Never reuse them for a changed PIN/post office.
      updateData.latitude = null;
      updateData.longitude = null;
    }

    // STEP 17: Update address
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
      .lean();

    if (!updatedAddress) {
      return res.status(404).json({
        success: false,
        message: "Address not found or could not be updated.",
      });
    }

    // STEP 18: Success response
    const coordinatesAvailable =
      updatedAddress.latitude != null && updatedAddress.longitude != null;

    return res.status(200).json({
      success: true,
      message: "Address updated successfully.",
      data: {
        address: updatedAddress,
        coordinates_available: coordinatesAvailable,
        Pincode_area: {
          post_offices:
            pincode?.post_offices?.map((office) => ({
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
        message:
          "Location data already exists or conflicts with another record.",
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
        message: "A Valid customer. authentication is required",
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
        "_id customer_id label address_line1 address_line2 landmark city_id postal_code post_office latitude longitude is_default created_at updated_at",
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
      // Default address first, then newest addresses
      .sort({
        is_default: -1,
        created_at: -1,
        _id: -1,
      })
      .lean();

    const formattedAddresses = addresses.map((address) => ({
      ...address,
      coordinates_available:
        address.latitude != null && address.longitude != null,
    }));

    return res.status(200).json({
      success: true,
      message: addresses.length
        ? "Customer addresses fetched successfully."
        : "No addresses found for this customer.",
      data: {
        total_addresses: addresses.length,
        address_limit: 5,
        remaining_addresses: Math.max(0, 5 - addresses.length),
        addresses : formattedAddresses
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
