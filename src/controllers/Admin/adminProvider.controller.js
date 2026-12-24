import mongoose from "mongoose";

import User from "../../models/User.js";
import Role from "../../models/Role.js";
import ProviderProfile from "../../models/ProviderProfile.js";

import Service from "../../models/Service.js";
import SubService from "../../models/SubService.js";
import City from "../../models/City.js";
import Pincode from "../../models/Pincode.js";

import {
  uploadProviderImageToCloudinary,
  uploadProviderDocumentToCloudinary,
  deleteImageFromCloudinary,
  deleteProviderDocumentFromCloudinary,
} from "../../utils/cloudinary.utils.js";

// ==============
// 1. CONSTANTS
// ==============

const MOBILE_REGEX = /^\+[1-9]\d{7,14}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OBJECT_ID_REGEX = /^[a-fA-F0-9]{24}$/;

const ALLOWED_FIELDS = [
  "name",
  "mobile",
  "email",
  "display_name",
  "description",
  "experience_years",
  "service_ids",
  "sub_service_ids",
  "service_areas",
];

const PROVIDER_DOCUMENT_FIELDS = [
  {
    field: "identityProof",
    document_type: "IDENTITY_PROOF",
  },
  {
    field: "addressProof",
    document_type: "ADDRESS_PROOF",
  },
  {
    field: "drivingLicenseDocument",
    document_type: "DRIVING_LICENSE",
  },
  {
    field: "policeVerificationCertificate",
    document_type: "POLICE_VERIFICATION_CERTIFICATE",
  },
];

// ==================================================
// 2. COMMON HELPERS
// ==================================================

const createError = (message, statusCode, code) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
};

const isValidObjectIdString = (value) => {
  return typeof value === "string" && OBJECT_ID_REGEX.test(value.trim());
};

const parseArrayField = (value, fieldName) => {
  if (value === undefined || value === null || value === "") {
    return [];
  }

  let parsedValue = value;

  if (typeof value === "string") {
    try {
      parsedValue = JSON.parse(value);
    } catch {
      throw createError(
        `${fieldName} must contain valid JSON.`,
        400,
        "INVALID_JSON_FIELD",
      );
    }
  }

  if (!Array.isArray(parsedValue)) {
    throw createError(
      `${fieldName} must be an array.`,
      400,
      "INVALID_ARRAY_FIELD",
    );
  }

  return parsedValue;
};

// ==================================================
// 3. OBJECT ID ARRAY VALIDATION
// ==================================================

const validateObjectIdArray = (values, fieldName) => {
  if (!Array.isArray(values)) {
    throw createError(
      `${fieldName} must be an array.`,
      400,
      "INVALID_ARRAY_FIELD",
    );
  }

  const invalidValues = values.filter((value) => !isValidObjectIdString(value));

  if (invalidValues.length > 0) {
    throw createError(
      `${fieldName} contains invalid MongoDB IDs.`,
      400,
      "INVALID_OBJECT_ID",
    );
  }

  const normalizedValues = values.map((value) => value.trim().toLowerCase());

  const uniqueValues = new Set(normalizedValues);

  if (uniqueValues.size !== values.length) {
    throw createError(
      `${fieldName} contains duplicate IDs.`,
      400,
      "DUPLICATE_IDS",
    );
  }

  return normalizedValues.map((value) => new mongoose.Types.ObjectId(value));
};

// ==================================================
// 4. SERVICE AREA VALIDATION
// ==================================================

const validateServiceAreas = (serviceAreas) => {
  if (!Array.isArray(serviceAreas)) {
    throw createError(
      "service_areas must be an array.",
      400,
      "INVALID_SERVICE_AREAS",
    );
  }

  const seenCities = new Set();

  return serviceAreas.map((area, index) => {
    if (!area || typeof area !== "object" || Array.isArray(area)) {
      throw createError(
        `Invalid service area at index ${index}.`,
        400,
        "INVALID_SERVICE_AREA",
      );
    }

    const { city_id, pincode_ids } = area;

    if (!isValidObjectIdString(city_id)) {
      throw createError(
        `Invalid city_id in service area ${index}.`,
        400,
        "INVALID_CITY_ID",
      );
    }

    const normalizedCityId = city_id.trim().toLowerCase();

    if (seenCities.has(normalizedCityId)) {
      throw createError(
        "A city cannot be repeated in service_areas.",
        400,
        "DUPLICATE_SERVICE_CITY",
      );
    }

    seenCities.add(normalizedCityId);

    if (!Array.isArray(pincode_ids) || pincode_ids.length === 0) {
      throw createError(
        `At least one pincode is required for service area ${index}.`,
        400,
        "PINCODE_REQUIRED",
      );
    }

    const pincodeIds = validateObjectIdArray(
      pincode_ids,
      `service_areas[${index}].pincode_ids`,
    );

    return {
      city_id: new mongoose.Types.ObjectId(normalizedCityId),
      pincode_ids: pincodeIds,
    };
  });
};

// ==================================================
// 5. VALIDATE SERVICES AND SERVICE AREAS
// ==================================================

const validateProviderAssignments = async ({
  serviceIds,
  subServiceIds,
  serviceAreas,
}) => {
  // A sub-service must belong to a selected service.
  if (subServiceIds.length > 0 && serviceIds.length === 0) {
    throw createError(
      "Select at least one service before assigning sub-services.",
      400,
      "SERVICE_REQUIRED",
    );
  }

  // ----------------------------------------------
  // Validate services
  // ----------------------------------------------

  if (serviceIds.length > 0) {
    const services = await Service.find({
      _id: { $in: serviceIds },
      is_active: true,
    })
      .select("_id")
      .lean();

    if (services.length !== serviceIds.length) {
      throw createError(
        "One or more selected services are invalid or inactive.",
        400,
        "INVALID_OR_INACTIVE_SERVICE",
      );
    }
  }

  // ----------------------------------------------
  // Validate sub-services
  // ----------------------------------------------

  if (subServiceIds.length > 0) {
    const subServices = await SubService.find({
      _id: { $in: subServiceIds },
      service_id: { $in: serviceIds },
      is_active: true,
    })
      .select("_id service_id")
      .lean();

    if (subServices.length !== subServiceIds.length) {
      throw createError(
        "One or more selected sub-services are invalid, inactive, or do not belong to the selected services.",
        400,
        "INVALID_SUB_SERVICE",
      );
    }
  }

  // ----------------------------------------------
  // Validate cities and pincodes
  // ----------------------------------------------

  if (serviceAreas.length > 0) {
    const cityIds = serviceAreas.map((area) => area.city_id);

    const allPincodeIds = serviceAreas.flatMap((area) => area.pincode_ids);

    const cities = await City.find({
      _id: { $in: cityIds },
      is_active: true,
    })
      .select("_id")
      .lean();

    if (cities.length !== cityIds.length) {
      throw createError(
        "One or more selected cities are invalid or inactive.",
        400,
        "INVALID_OR_INACTIVE_CITY",
      );
    }

    const pincodes = await Pincode.find({
      _id: { $in: allPincodeIds },
      is_active: true,
    })
      .select("_id city_id")
      .lean();

    if (pincodes.length !== allPincodeIds.length) {
      throw createError(
        "One or more selected pincodes are invalid or inactive.",
        400,
        "INVALID_OR_INACTIVE_PINCODE",
      );
    }

    const pincodeCityMap = new Map(
      pincodes.map((pincode) => [
        pincode._id.toString(),
        pincode.city_id?.toString(),
      ]),
    );

    for (const area of serviceAreas) {
      const cityId = area.city_id.toString();

      for (const pincodeId of area.pincode_ids) {
        const actualCityId = pincodeCityMap.get(pincodeId.toString());

        if (actualCityId !== cityId) {
          throw createError(
            "A selected pincode does not belong to its assigned city.",
            400,
            "PINCODE_CITY_MISMATCH",
          );
        }
      }
    }
  }
};

// ==================================================
// 6. DUPLICATE USER VALIDATION
// ==================================================

const checkDuplicateUser = async ({ mobile, email, session }) => {
  const conditions = [{ mobile }];

  if (email) {
    conditions.push({ email });
  }

  let query = User.findOne({
    $or: conditions,
  });

  if (session) {
    query = query.session(session);
  }

  const existingUser = await query;

  if (!existingUser) return;

  const duplicateField = existingUser.mobile === mobile ? "mobile" : "email";

  throw createError(
    `A user with this ${duplicateField} already exists.`,
    409,
    duplicateField === "mobile"
      ? "MOBILE_ALREADY_REGISTERED"
      : "EMAIL_ALREADY_REGISTERED",
  );
};

// ==================================================
// 7. CLOUDINARY CLEANUP
// ==================================================

const cleanupUploadedAssets = async (uploadedAssets) => {
  if (!uploadedAssets.length) return;

  const cleanupResults = await Promise.allSettled(
    uploadedAssets.map((asset) => {
      if (asset.type === "image") {
        return deleteImageFromCloudinary(asset.public_id);
      }

      if (asset.type === "document") {
        return deleteProviderDocumentFromCloudinary(asset.public_id);
      }

      return Promise.resolve();
    }),
  );

  cleanupResults.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error(
        "Cloudinary cleanup failed:",
        uploadedAssets[index]?.public_id,
        result.reason,
      );
    }
  });
};

// ==================================================
// 8. CREATE PROVIDER BY ADMIN
// ==================================================

// ==============================================
// CREATE PROVIDER BY ADMIN
// ==============================================

export const createProvider = async (req, res) => {
  let session;
  let databaseCommitted = false;

  const uploadedAssets = [];

  try {
    const body = req.body || {};
    const invalidFields = Object.keys(body).filter(
      (field) => !ALLOWED_FIELDS.includes(field),
    );

    if (invalidFields.length > 0) {
      throw createError(
        `Unsupported request fields: ${invalidFields.join(", ")}.`,
        400,
        "UNSUPPORTED_FIELDS",
      );
    }

    const { name, mobile, email, display_name, description, experience_years } =
      body;

    if (
      typeof name !== "string" ||
      name.trim().length < 2 ||
      name.trim().length > 100
    ) {
      throw createError(
        "Name must contain between 2 and 100 characters.",
        400,
        "INVALID_PROVIDER_NAME",
      );
    }

    const normalizedName = name.trim();

    if (typeof mobile !== "string" || !MOBILE_REGEX.test(mobile.trim())) {
      throw createError(
        "Please provide a valid mobile number with country code.",
        400,
        "INVALID_MOBILE_NUMBER",
      );
    }

    const normalizedMobile = mobile.trim();

    const normalizedEmail =
      typeof email === "string" && email.trim()
        ? email.trim().toLowerCase()
        : undefined;

    if (normalizedEmail !== undefined && !EMAIL_REGEX.test(normalizedEmail)) {
      throw createError(
        "Please provide a valid email address.",
        400,
        "INVALID_EMAIL",
      );
    }

    const providerDisplayName =
      typeof display_name === "string" && display_name.trim()
        ? display_name.trim()
        : normalizedName;

    if (providerDisplayName.length < 2 || providerDisplayName.length > 150) {
      throw createError(
        "Display name must contain between 2 and 150 characters.",
        400,
        "INVALID_DISPLAY_NAME",
      );
    }

    if (
      description !== undefined &&
      description !== null &&
      typeof description !== "string"
    ) {
      throw createError(
        "Description must be a string.",
        400,
        "INVALID_DESCRIPTION",
      );
    }

    const normalizedDescription =
      typeof description === "string" ? description.trim() : "";

    if (normalizedDescription.length > 1000) {
      throw createError(
        "Description cannot exceed 1000 characters.",
        400,
        "INVALID_DESCRIPTION",
      );
    }

    let experience = 0;

    if (
      experience_years !== undefined &&
      experience_years !== null &&
      experience_years !== ""
    ) {
      const experienceString = String(experience_years).trim();

      if (!/^\d+(\.\d+)?$/.test(experienceString)) {
        throw createError(
          "Experience must be a valid number.",
          400,
          "INVALID_EXPERIENCE",
        );
      }

      experience = Number(experienceString);
    }

    if (!Number.isFinite(experience) || experience < 0 || experience > 60) {
      throw createError(
        "Experience must be between 0 and 60 years.",
        400,
        "INVALID_EXPERIENCE",
      );
    }

    const rawServiceIds = parseArrayField(body.service_ids, "service_ids");

    const rawSubServiceIds = parseArrayField(
      body.sub_service_ids,
      "sub_service_ids",
    );

    const rawServiceAreas = parseArrayField(
      body.service_areas,
      "service_areas",
    );

    const serviceIds = validateObjectIdArray(rawServiceIds, "service_ids");

    const subServiceIds = validateObjectIdArray(
      rawSubServiceIds,
      "sub_service_ids",
    );

    const serviceAreas = validateServiceAreas(rawServiceAreas);

    await validateProviderAssignments({
      serviceIds,
      subServiceIds,
      serviceAreas,
    });

    await checkDuplicateUser({
      mobile: normalizedMobile,
      email: normalizedEmail,
    });

    // ------------------------------------------
    // STEP 11: VERIFY PROVIDER ROLE
    // ------------------------------------------

    const providerRole = await Role.findOne({
      role_name: "PROVIDER",
    }).select("_id");

    if (!providerRole) {
      throw createError(
        "Provider role is not configured in the database.",
        500,
        "PROVIDER_ROLE_NOT_FOUND",
      );
    }

    // ------------------------------------------
    // STEP 12: UPLOAD PROFILE IMAGE
    // ------------------------------------------

    let uploadedProfileImage = null;

    const profileImage = req.files?.profileImage?.[0];

    if (profileImage) {
      const imageResult = await uploadProviderImageToCloudinary(
        profileImage.buffer,
      );

      if (!imageResult?.public_id || !imageResult?.url) {
        throw createError(
          "Provider profile image upload failed.",
          502,
          "PROFILE_IMAGE_UPLOAD_FAILED",
        );
      }

      uploadedProfileImage = imageResult;

      uploadedAssets.push({
        type: "image",
        public_id: imageResult.public_id,
      });
    }

    // ------------------------------------------
    // STEP 13: UPLOAD KYC DOCUMENTS
    // ------------------------------------------

    const uploadedDocuments = [];

    for (const documentField of PROVIDER_DOCUMENT_FIELDS) {
      const file = req.files?.[documentField.field]?.[0];

      if (!file) continue;

      const documentResult = await uploadProviderDocumentToCloudinary(file);

      if (!documentResult?.public_id) {
        throw createError(
          `Unable to upload ${documentField.document_type}.`,
          502,
          "KYC_DOCUMENT_UPLOAD_FAILED",
        );
      }

      // Track uploaded asset for failure cleanup.
      uploadedAssets.push({
        type: "document",
        public_id: documentResult.public_id,
        resource_type: documentResult.resource_type || "raw",
      });

      const documentData = {
        document_type: documentField.document_type,
        storage_key: documentResult.public_id,
        document_url: documentResult.url,
        resource_type: documentResult.resource_type,
        format: documentResult.format,
        original_filename: documentResult.original_filename,
        mime_type: documentResult.mime_type,
        size_bytes: documentResult.size_bytes,
        status: "PENDING",
        submitted_at: new Date(),
      };

      uploadedDocuments.push(documentData);
    }

    // ------------------------------------------
    // STEP 14: START DATABASE TRANSACTION
    // ------------------------------------------

    session = await mongoose.startSession();

    let createdUser;
    let createdProvider;

    await session.withTransaction(async () => {
      // Recheck duplicates inside transaction.
      await checkDuplicateUser({
        mobile: normalizedMobile,
        email: normalizedEmail,
        session,
      });

      // Recheck provider role inside transaction.
      const currentProviderRole = await Role.findOne({
        role_name: "PROVIDER",
      })
        .select("_id")
        .session(session);

      if (!currentProviderRole) {
        throw createError(
          "Provider role is not configured in the database.",
          500,
          "PROVIDER_ROLE_NOT_FOUND",
        );
      }

      const users = await User.create(
        [
          {
            name: normalizedName,
            mobile: normalizedMobile,

            ...(normalizedEmail && {
              email: normalizedEmail,
            }),

            role_id: currentProviderRole._id,
            user_type: "PROVIDER",

            mobile_verified: false,
            email_verified: false,

            account_status: "ACTIVE",
            profile_completed: false,

            profile_image: uploadedProfileImage
              ? {
                  url: uploadedProfileImage.url,
                  public_id: uploadedProfileImage.public_id,
                }
              : null,
          },
        ],
        { session },
      );

      createdUser = users[0];

      const providers = await ProviderProfile.create(
        [
          {
            userId: createdUser._id,

            provider_type: "INDIVIDUAL",

            display_name: providerDisplayName,

            description: normalizedDescription || null,

            experience_years: experience,

            // IMPORTANT:
            // Admin creates the provider.
            // Super Admin must approve the provider.
            approval: {
              status: "PENDING",
            },

            // KYC verification is separate from approval.
            kyc: {
              status: uploadedDocuments.length ? "PENDING" : "NOT_SUBMITTED",

              documents: uploadedDocuments,
            },

            service_ids: serviceIds,
            sub_service_ids: subServiceIds,
            service_areas: serviceAreas,

            // Provider starts offline.
            is_online: false,
            is_accepting_bookings: false,

            active_booking_id: null,
          },
        ],
        { session },
      );

      createdProvider = providers[0];
    });

    databaseCommitted = true;

    // ------------------------------------------
    // STEP 17: SAFE RESPONSE
    // ------------------------------------------

    // Never expose signed KYC URLs in this response.
    const safeDocuments = (createdProvider.kyc?.documents || []).map(
      (document) => ({
        _id: document._id,
        document_type: document.document_type,

        document_url: document.document_url,

        original_filename: document.original_filename,
        mime_type: document.mime_type,
        size_bytes: document.size_bytes,

        status: document.status,
        submitted_at: document.submitted_at,
        reviewed_at: document.reviewed_at,
        reviewed_by: document.reviewed_by,
      }),
    );

    return res.status(201).json({
      success: true,
      code: "PROVIDER_CREATED",
      message: "Provider created successfully. Awaiting Super Admin approval.",

      data: {
        user: {
          _id: createdUser._id,
          name: createdUser.name,
          mobile: createdUser.mobile,
          email: createdUser.email,
          user_type: createdUser.user_type,
          account_status: createdUser.account_status,
          mobile_verified: createdUser.mobile_verified,
          profile_image: createdUser.profile_image?.url || null,
        },

        provider: {
          _id: createdProvider._id,
          userId: createdProvider.userId,

          provider_type: createdProvider.provider_type,
          display_name: createdProvider.display_name,
          description: createdProvider.description,
          experience_years: createdProvider.experience_years,

          approval: {
            status: createdProvider.approval.status,
            submitted_at: createdProvider.approval.submitted_at || null,
            reviewed_at: createdProvider.approval.reviewed_at || null,
            reviewed_by: createdProvider.approval.reviewed_by || null,
          },

          kyc: {
            status: createdProvider.kyc.status,
            documents: safeDocuments,
          },

          service_ids: createdProvider.service_ids,
          sub_service_ids: createdProvider.sub_service_ids,
          service_areas: createdProvider.service_areas,

          is_online: createdProvider.is_online,
          is_accepting_bookings: createdProvider.is_accepting_bookings,
        },
      },
    });
  } catch (error) {
    console.error("Admin Create Provider Error:", error);

    // ------------------------------------------
    // STEP 18: CLOUDINARY CLEANUP
    // ------------------------------------------

    if (!databaseCommitted) {
      await cleanupUploadedAssets(uploadedAssets);
    }

    // ------------------------------------------
    // DUPLICATE KEY ERROR
    // ------------------------------------------

    if (error.code === 11000) {
      const duplicateField =
        Object.keys(error.keyPattern || {})[0] ||
        Object.keys(error.keyValue || {})[0];

      return res.status(409).json({
        success: false,
        code: "DUPLICATE_PROVIDER_DATA",
        message: `A user with this ${
          duplicateField || "information"
        } already exists.`,
      });
    }

    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({
        success: false,
        code: "PROVIDER_VALIDATION_FAILED",
        message: error.message,
      });
    }

    return res.status(error.statusCode || 500).json({
      success: false,
      code: error.code || "PROVIDER_CREATION_FAILED",
      message: error.statusCode
        ? error.message
        : "Unable to create provider. Please try again.",
    });
  } finally {
    if (session) {
      await session.endSession();
    }
  }
};
