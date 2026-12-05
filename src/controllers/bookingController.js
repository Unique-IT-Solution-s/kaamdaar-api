import mongoose from "mongoose";
import crypto from "crypto";

import User from "../models/User.js";
import CustomerProfile from "../models/CustomerProfile.js";
import CustomerAddress from "../models/CustomerAddress.js";
import Category from "../models/Category.js";
import Service from "../models/Service.js";
import SubService from "../models/SubService.js";
import City from "../models/City.js";
import State from "../models/State.js";
import Country from "../models/Country.js";
import Booking from "../models/Booking.js";
import { resolvePincode } from "../utils/resolvePincode.js";

// Normalize the parent Service unit when a SubService
// does not have its own base_price.
const normalizeServiceUnit = (unit = "") => {
  const value = String(unit ?? "")
    .trim()
    .toLowerCase();

  if (["per task", "task", "fixed"].includes(value)) {
    return "PER_TASK";
  }

  if (["per hour", "hour", "hourly"].includes(value)) {
    return "PER_HOUR";
  }

  if (
    value.startsWith("per ") ||
    ["unit", "piece", "quantity"].includes(value)
  ) {
    return "PER_UNIT";
  }

  return null;
};

// Validate latitude and longitude.
const isValidCoordinate = (value, min, max) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;

export const previewBooking = async (req, res) => {
  try {
    const customerId = req.user?.id;
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({
        success: false,
        message: "Valid customer authentication is required.",
      });
    }

    const customer = await User.findOne({
      _id: customerId,
      user_type: "CUSTOMER",
      account_status: "ACTIVE",
    })
      .select("_id name mobile")
      .lean();

    if (!customer) {
      return res.status(404).json({
        success: false,
        message: "Active customer account not found.",
      });
    }

    const customerProfile = await CustomerProfile.findOne({
      userId: customer._id,
    }).lean();

    if (!customerProfile) {
      return res.status(404).json({
        success: false,
        message: "Customer profile not found.",
      });
    }

    const {
      category_id,
      service_id,
      sub_service_id,
      address_id,
      address,
      save_address = false,
      booking_type,
      scheduled_at,
      quantity = 1,
      special_instructions,
    } = req.body;

    if (
      !mongoose.Types.ObjectId.isValid(category_id) ||
      !mongoose.Types.ObjectId.isValid(service_id) ||
      !mongoose.Types.ObjectId.isValid(sub_service_id)
    ) {
      return res.status(422).json({
        success: false,
        message:
          "Valid category_id, service_id and sub_service_id are required.",
      });
    }

    const category = await Category.findOne({
      _id: category_id,
      is_active: true,
    }).lean();
    if (!category) {
      return res.status(404).json({
        success: false,
        message: "Selected category does not exist or is inactive.",
      });
    }

    const service = await Service.findOne({
      _id: service_id,
      category_id: category._id,
      is_active: true,
    }).lean();

    if (!service) {
      return res.status(404).json({
        success: false,
        message:
          "Selected service does not exist, is inactive, or does not belong to this category.",
      });
    }

    const subService = await SubService.findOne({
      _id: sub_service_id,
      service_id: service._id,
      is_active: true,
    }).lean();

    if (!subService) {
      return res.status(404).json({
        success: false,
        message:
          "Selected subservice does not exist, is inactive, or does not belong to this service.",
      });
    }

    if (!["INSTANT", "SCHEDULED"].includes(booking_type)) {
      return res.status(422).json({
        success: false,
        message: "Booking type must be INSTANT or SCHEDULED.",
      });
    }

    let scheduledDate = null;

    if (booking_type === "INSTANT") {
      if (
        scheduled_at !== undefined &&
        scheduled_at !== null &&
        scheduled_at !== ""
      ) {
        return res.status(422).json({
          success: false,
          message: "scheduled_at must not be provided for instant bookings.",
        });
      }
    } else {
      // Scheduled booking validation
      if (typeof scheduled_at !== "string") {
        return res.status(422).json({
          success: false,
          message: "scheduled_at is required for scheduled bookings.",
        });
      }

      // Require explicit timezone
      const hasTimezone = /(?:Z|[+-]\d{2}:\d{2})$/i.test(scheduled_at);

      if (!hasTimezone) {
        return res.status(422).json({
          success: false,
          message: "scheduled_at must include a timezone, for example +05:30.",
        });
      }

      scheduledDate = new Date(scheduled_at);

      if (Number.isNaN(scheduledDate.getTime())) {
        return res.status(422).json({
          success: false,
          message: "Invalid scheduled_at date.",
        });
      }

      const now = new Date();
      const sevenDaysLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

      if (scheduledDate <= now || scheduledDate > sevenDaysLater) {
        return res.status(422).json({
          success: false,
          message: "Scheduled booking must be within the next 7 days.",
        });
      }

      if (
        scheduledDate.getMinutes() % 30 !== 0 ||
        scheduledDate.getSeconds() !== 0 ||
        scheduledDate.getMilliseconds() !== 0
      ) {
        return res.status(422).json({
          success: false,
          message: "Booking time must be in 30-minute intervals.",
        });
      }
    }

    // STEP 10: Validate address input
    if ((address_id && address) || (!address_id && !address)) {
      return res.status(422).json({
        success: false,
        message:
          "Provide either address_id or address. Both cannot be provided together.",
      });
    }

    if (typeof save_address !== "boolean") {
      return res.status(422).json({
        success: false,
        message: "save_address must be a boolean value.",
      });
    }

    let addressData;
    let resolvedAddressId = null;

    // STEP 11: Get saved customer address
    if (address_id) {
      if (!mongoose.Types.ObjectId.isValid(address_id)) {
        return res.status(422).json({
          success: false,
          message: "Invalid address_id.",
        });
      }

      const savedAddress = await CustomerAddress.findOne({
        _id: address_id,
        customer_id: customerProfile._id,
      }).lean();

      if (!savedAddress) {
        return res.status(404).json({
          success: false,
          message: "Selected customer address not found.",
        });
      }

      addressData = savedAddress;
      resolvedAddressId = savedAddress._id;
    } else {
      // STEP 12: Validate new address
      if (!address || typeof address !== "object" || Array.isArray(address)) {
        return res.status(422).json({
          success: false,
          message: "Valid address details are required.",
        });
      }

      const {
        label,
        address_line1,
        address_line2,
        landmark,
        post_office,
        city_id,
        postal_code,
        latitude,
        longitude,
      } = address;

      if (!["HOME", "OFFICE", "OTHER"].includes(label)) {
        return res.status(422).json({
          success: false,
          message: "Address label must be HOME, OFFICE or OTHER.",
        });
      }

      if (
        typeof address_line1 !== "string" ||
        !address_line1.trim() ||
        address_line1.trim().length > 150
      ) {
        return res.status(422).json({
          success: false,
          message: "Valid address_line1 is required.",
        });
      }

      if (
        address_line2 !== undefined &&
        address_line2 !== null &&
        typeof address_line2 !== "string"
      ) {
        return res.status(422).json({
          success: false,
          message: "address_line2 must be a string.",
        });
      }

      if (
        landmark !== undefined &&
        landmark !== null &&
        typeof landmark !== "string"
      ) {
        return res.status(422).json({
          success: false,
          message: "landmark must be a string.",
        });
      }

      // Required post_office validation
      if (typeof post_office !== "string" || !post_office.trim()) {
        return res.status(422).json({
          success: false,
          message: "post_office is required.",
        });
      }

      if (!mongoose.Types.ObjectId.isValid(city_id)) {
        return res.status(422).json({
          success: false,
          message: "Valid city_id is required.",
        });
      }

      if (
        typeof postal_code !== "string" ||
        !/^[1-9][0-9]{5}$/.test(postal_code.trim())
      ) {
        return res.status(422).json({
          success: false,
          message: "Valid 6-digit postal code is required.",
        });
      }

      addressData = {
        label,
        address_line1: address_line1.trim(),
        address_line2: address_line2?.trim() || null,
        landmark: landmark?.trim() || null,
        post_office: post_office.trim(),
        city_id,
        postal_code: postal_code.trim(),
        latitude,
        longitude,
      };
    }

    // STEP 13: Validate address coordinates
    // Coordinates are optional at address creation,
    // but required before proceeding with booking.
    const hasLatitude =
      addressData.latitude !== null && addressData.latitude !== undefined;

    const hasLongitude =
      addressData.longitude !== null && addressData.longitude !== undefined;

    if (hasLatitude !== hasLongitude) {
      return res.status(422).json({
        success: false,
        message: "Latitude and longitude must be provided together.",
      });
    }

    const coordinatesAvailable =
      hasLatitude &&
      hasLongitude &&
      isValidCoordinate(addressData.latitude, -90, 90) &&
      isValidCoordinate(addressData.longitude, -180, 180);

    if (!coordinatesAvailable) {
      return res.status(409).json({
        success: false,
        code: "ADDRESS_COORDINATES_REQUIRED",
        message:
          "Please confirm your service location before proceeding with booking.",
        data: {
          address_id: resolvedAddressId,
          coordinates_available: false,
          action_required: "CONFIRM_CUSTOMER_LOCATION",
        },
      });
    }

    // STEP 14: Validate city
    const city = await City.findOne({
      _id: addressData.city_id,
      is_active: true,
    }).lean();

    if (!city) {
      return res.status(404).json({
        success: false,
        message: "Selected city does not exist or is inactive.",
      });
    }

    // STEP 15: Validate state
    const state = await State.findOne({
      _id: city.state_id,
      country_id: city.country_id,
      is_active: true,
    }).lean();

    if (!state) {
      return res.status(404).json({
        success: false,
        message: "Selected state does not exist or is inactive.",
      });
    }

    // STEP 16: Validate country
    const country = await Country.findOne({
      _id: city.country_id,
      is_active: true,
    }).lean();

    if (!country) {
      return res.status(404).json({
        success: false,
        message: "Selected country does not exist or is inactive.",
      });
    }

    // STEP 17: Create address snapshot
    const addressSnapshot = {
      label: addressData.label,
      recipient_name: customer.name,
      recipient_mobile: customer.mobile,
      address_line1: addressData.address_line1,
      address_line2: addressData.address_line2 || null,
      landmark: addressData.landmark || null,
      post_office: addressData.post_office,
      city_id: city._id,
      city: city.city_name,
      state_id: state._id,
      state: state.state_name,
      country_id: country._id,
      country: country.country_name,
      postal_code: addressData.postal_code,
      latitude: addressData.latitude,
      longitude: addressData.longitude,
    };

    // STEP 18: Resolve subservice pricing
    const subPricing = subService.pricing;

    if (!subPricing || !subPricing.pricing_type) {
      return res.status(422).json({
        success: false,
        message: "Subservice pricing configuration is missing.",
      });
    }

    const pricingType = subPricing.pricing_type;

    if (!["PER_UNIT", "PER_HOUR", "PER_TASK"].includes(pricingType)) {
      return res.status(422).json({
        success: false,
        message: "Invalid subservice pricing type.",
      });
    }

    let unitPrice = subPricing.base_price;
    let priceSource = "SUBSERVICE";

    // STEP 19: Inherit service price if subservice price is null
    if (unitPrice === null || unitPrice === undefined) {
      const servicePricingType = normalizeServiceUnit(service.service_unit);

      if (servicePricingType !== pricingType) {
        return res.status(422).json({
          success: false,
          message:
            "Subservice price is missing and parent service pricing unit does not match.",
        });
      }

      unitPrice = service.pricing?.base_price;
      priceSource = "SERVICE";
    }

    if (!Number.isSafeInteger(unitPrice) || unitPrice <= 0) {
      return res.status(422).json({
        success: false,
        message: "Valid service price is not configured.",
      });
    }

    // STEP 20: Validate quantity
    let selectedQuantity = 1;

    if (pricingType === "PER_TASK") {
      if (quantity !== undefined && quantity !== 1) {
        return res.status(422).json({
          success: false,
          message: "PER_TASK pricing only allows quantity 1.",
        });
      }
    } else {
      if (
        !Number.isInteger(quantity) ||
        quantity < subPricing.min_quantity ||
        quantity > subPricing.max_quantity
      ) {
        return res.status(422).json({
          success: false,
          message: `Quantity must be between ${subPricing.min_quantity} and ${subPricing.max_quantity}.`,
        });
      }

      selectedQuantity = quantity;
    }

    // STEP 21: Calculate subtotal
    const subtotal = unitPrice * selectedQuantity;

    if (!Number.isSafeInteger(subtotal)) {
      return res.status(422).json({
        success: false,
        message: "Calculated booking amount is invalid.",
      });
    }

    // STEP 22: Calculate commission
    const commissionPercentage = Number.isFinite(category.commission_percentage)
      ? category.commission_percentage
      : 10;

    if (commissionPercentage < 0 || commissionPercentage > 100) {
      return res.status(422).json({
        success: false,
        message: "Invalid category commission percentage.",
      });
    }

    const commissionAmount = Math.round(
      (subtotal * commissionPercentage) / 100,
    );

    const providerEarning = subtotal - commissionAmount;

    // STEP 23: Validate special instructions
    if (
      special_instructions !== undefined &&
      special_instructions !== null &&
      (typeof special_instructions !== "string" ||
        special_instructions.length > 1000)
    ) {
      return res.status(422).json({
        success: false,
        message:
          "Special instructions must be a string of maximum 1000 characters.",
      });
    }

    // STEP 24: Return booking preview
    return res.status(200).json({
      success: true,
      message: "Booking preview generated successfully.",
      data: {
        booking_type,
        scheduled_at: scheduledDate,
        timezone: "Asia/Kolkata",

        service: {
          category_id: category._id,
          category_name: category.category_name,
          service_id: service._id,
          service_name: service.service_name,
          sub_service_id: subService._id,
          subservice_name: subService.subservice_name,
          estimated_duration_minutes:
            subService.estimated_duration_minutes ||
            service.estimated_duration_minutes,
        },

        address: {
          address_id: resolvedAddressId,
          address_snapshot: addressSnapshot,
          save_address: address_id ? false : save_address,
          coordinates_available: true,
        },

        pricing: {
          pricing_type: pricingType,
          price_source: priceSource,
          service_price: unitPrice,
          quantity: selectedQuantity,
          subtotal,
          currency: subPricing.currency || "INR",
          commission_percentage: commissionPercentage,
          commission_amount: commissionAmount,
          provider_earning: providerEarning,
          total_amount: subtotal,
        },

        special_instructions: special_instructions?.trim() || null,
      },
    });
  } catch (error) {
    console.error("Preview booking error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to generate booking preview.",
    });
  }
};

const TIMEZONE = "Asia/Kolkata";
const MAX_SAVED_ADDRESSES = 5;
const MAX_SCHEDULE_DAYS = 7;

const isValidId = (id) => mongoose.isValidObjectId(id);

const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

const generateBookingNumber = () => {
  const datePart = new Date()
    .toISOString()
    .replace(/[-:.TZ]/g, "")
    .slice(0, 14);

  const randomPart = crypto.randomBytes(3).toString("hex").toUpperCase();

  return `KMD-${datePart}-${randomPart}`;
};

const validateSchedule = (bookingType, scheduledAt) => {
  if (!["INSTANT", "SCHEDULED"].includes(bookingType)) {
    return {
      valid: false,
      message: "booking_type must be INSTANT or SCHEDULED.",
    };
  }

  if (bookingType === "INSTANT") {
    if (
      scheduledAt !== undefined &&
      scheduledAt !== null &&
      scheduledAt !== ""
    ) {
      return {
        valid: false,
        message: "scheduled_at must not be provided for INSTANT bookings.",
      };
    }

    return { valid: true, date: null };
  }

  if (
    typeof scheduledAt !== "string" ||
    !/(Z|[+-]\d{2}:\d{2})$/.test(scheduledAt)
  ) {
    return {
      valid: false,
      message: "Provide scheduled_at as an ISO date-time with timezone offset.",
    };
  }

  const scheduledDate = new Date(scheduledAt);

  if (Number.isNaN(scheduledDate.getTime())) {
    return { valid: false, message: "Invalid scheduled_at date." };
  }

  const now = Date.now();
  const scheduledTime = scheduledDate.getTime();

  if (scheduledTime <= now) {
    return {
      valid: false,
      message: "Scheduled date and time must be in the future.",
    };
  }

  const maxAllowedTime = now + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000;

  if (scheduledTime > maxAllowedTime) {
    return {
      valid: false,
      message: "Scheduled bookings are allowed only within the next 7 days.",
    };
  }

  if (
    scheduledDate.getMinutes() % 30 !== 0 ||
    scheduledDate.getSeconds() !== 0 ||
    scheduledDate.getMilliseconds() !== 0
  ) {
    return {
      valid: false,
      message: "Scheduled time must be in 30-minute intervals.",
    };
  }

  return { valid: true, date: scheduledDate };
};

const createAddressSnapshot = ({
  address,
  city,
  state,
  country,
  customer,
}) => ({
  label: address.label,

  recipient_name: customer.name || null,
  recipient_mobile: customer.mobile || null,

  address_line1: address.address_line1,
  address_line2: address.address_line2 || null,
  landmark: address.landmark || null,
  post_office: address.post_office,

  city_id: city._id,
  city: city.city_name,

  state_id: state._id,
  state: state.state_name,

  country_id: country._id,
  country: country.country_name,

  postal_code: address.postal_code,
  latitude: address.latitude,
  longitude: address.longitude,
});

const validateNewAddress = (address) => {
  if (!address || typeof address !== "object" || Array.isArray(address)) {
    return "A valid Address object is required.";
  }

  if (
    typeof address.label !== "string" ||
    !["HOME", "OFFICE", "OTHER"].includes(address.label.trim().toUpperCase())
  ) {
    return "Address label must be HOME, OFFICE or OTHER.";
  }

  if (
    typeof address.address_line1 !== "string" ||
    !address.address_line1.trim()
  ) {
    return "address_line1 is required.";
  }

  if (address.address_line1.trim().length > 150) {
    return "address_line1 cannot exceed 150 characters.";
  }

  if (
    address.address_line2 != null &&
    (typeof address.address_line2 !== "string" ||
      address.address_line2.trim().length > 150)
  ) {
    return "address_line2 must be a string up to 150 characters.";
  }

  if (
    address.landmark != null &&
    (typeof address.landmark !== "string" ||
      address.landmark.trim().length > 100)
  ) {
    return "landmark must be a string up to 100 characters.";
  }

  if (
    typeof address.post_office !== "string" ||
    !address.post_office.trim() ||
    address.post_office.trim().length > 150
  ) {
    return "A valid post_office is required.";
  }

  if (
    typeof address.postal_code !== "string" ||
    !/^[1-9][0-9]{5}$/.test(address.postal_code.trim())
  ) {
    return "A valid 6-digit Indian postal code is required.";
  }

  return null;
};

export const createBooking = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    const customerId = req.user?.id;
    if (!customerId || !isValidId(customerId)) {
      return res.status(401).json({
        success: false,
        message: "Valid customer authentication is required.",
      });
    }

    const {
      category_id,
      service_id,
      sub_service_id,
      address_id,
      address,
      save_address = false,
      booking_type,
      scheduled_at,
      quantity = 1,
      special_instructions,
    } = req.body;

    if (
      !isValidId(category_id) ||
      !isValidId(service_id) ||
      !isValidId(sub_service_id)
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Valid category_id, service_id and sub_service_id are required.",
      });
    }

    if (!isPositiveInteger(quantity)) {
      return res.status(400).json({
        success: false,
        message: "Quantity must be a positive integer.",
      });
    }

    if (typeof save_address !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "save_address must be a Boolean.",
      });
    }

    if (
      special_instructions != null &&
      (typeof special_instructions !== "string" ||
        special_instructions.trim().length > 1000)
    ) {
      return res.status(400).json({
        success: false,
        message: "special_instructions must be a string up to 1000 characters.",
      });
    }

    if (address_id && address) {
      return res.status(400).json({
        success: false,
        message: "Provide either address_id or address, not both.",
      });
    }

    if (!address_id && !address) {
      return res.status(400).json({
        success: false,
        message: "A saved address ID or a new address is required.",
      });
    }

    if (address_id && !isValidId(address_id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid address_id.",
      });
    }

    // STEP 4: Validate new address input

    if (address) {
      const addressError = validateNewAddress(address);

      if (addressError) {
        return res.status(400).json({
          success: false,
          message: addressError,
        });
      }

      const hasLatitude = address.latitude !== undefined && address.latitude !== null;

      const hasLongitude = address.longitude !== undefined && address.longitude !== null;

      // Both coordinates must be provided together
      if (hasLatitude !== hasLongitude) {
        return res.status(400).json({
          success: false,
          code: "INVALID_ADDRESS_COORDINATES",
          message: "Latitude and longitude must be provided together.",
        });
      }

      // Coordinates are mandatory for booking

      if (!hasLatitude && !hasLongitude) {
        return res.status(409).json({
          success: false,
          code: "ADDRESS_COORDINATES_REQUIRED",
          message:
            "Please confirm your service location before proceeding with booking.",
          data: {
            address_id: null,
            coordinates_available: false,
            action_required: "CONFIRM_CUSTOMER_LOCATION",
          },
        });
      }

      const latitude = address.latitude;
      const longitude = address.longitude;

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
          code: "INVALID_ADDRESS_COORDINATES",
          message: "Please provide valid latitude and longitude.",
        });
      }
    }

    // STEP 5: Validate booking schedule

    const scheduleResult = validateSchedule(booking_type, scheduled_at);

    if (!scheduleResult.valid) {
      return res.status(400).json({
        success: false,
        message: scheduleResult.message,
      });
    }

    // STEP 6: Resolve new address using PIN code
    // Coordinates come from customer-confirmed device/map location.
    // Never use post-office coordinates.

    let resolvedNewAddress = null;

    if (address) {
      const location = await resolvePincode(address.postal_code.trim());
      const { city, state, country, pincode } = location;

      if (
        !city ||
        !state ||
        !country ||
        !pincode ||
        !city.is_active ||
        !state.is_active ||
        !country.is_active
      ) {
        throw new Error("LOCATION_NOT_AVAILABLE");
      }

      // Verify location hierarchy
      const cityStateId = city.state_id?._id?.toString() || city.state_id?.toString();

      const cityCountryId = city.country_id?._id?.toString() || city.country_id?.toString();

      const stateCountryId = state.country_id?._id?.toString() || state.country_id?.toString();

      if (
        cityStateId !== state._id.toString() ||
        cityCountryId !== country._id.toString() ||
        stateCountryId !== country._id.toString()
      ) {
        throw new Error("LOCATION_HIERARCHY_INVALID");
      }

      // Verify selected post office belongs to this PIN code

      const normalizeName = (value) =>
        value?.trim().replace(/\s+/g, " ").toLowerCase();

      const selectedPostOffice = pincode.post_offices?.find(
        (office) =>
          normalizeName(office.name) === normalizeName(address.post_office),
      );

      if (!selectedPostOffice) {
        throw new Error("INVALID_POST_OFFICE");
      }

      // Build trusted address object

      resolvedNewAddress = {
        label: address.label,

        address_line1: address.address_line1.trim(),

        address_line2: address.address_line2?.trim() || null,

        landmark: address.landmark?.trim() || null,

        city_id: city._id,

        postal_code: address.postal_code.trim(),

        post_office: selectedPostOffice.name,

        latitude: address.latitude,

        longitude: address.longitude,

        is_default: false,
      };
    }

    // STEP 7: Transaction variables

    let createdBooking = null;
    let addressSaved = false;

    // STEP 8: Start MongoDB transaction

    await session.withTransaction(async () => {
      // STEP 9: Find active customer

      const customer = await User.findOne({
        _id: customerId,
        user_type: "CUSTOMER",
        account_status: "ACTIVE",
      })
        .select("_id name mobile")
        .session(session)
        .lean();

      if (!customer) {
        throw new Error("CUSTOMER_NOT_FOUND");
      }

      // STEP 10: Find customer profile

      const customerProfile = await CustomerProfile.findOne({
        userId: customer._id,
      })
        .session(session)
        .lean();

      if (!customerProfile) {
        throw new Error("CUSTOMER_PROFILE_NOT_FOUND");
      }

      // STEP 11: Validate category
      const category = await Category.findOne({
        _id: category_id,
        is_active: true,
      })
        .session(session)
        .lean();

      if (!category) {
        throw new Error("CATEGORY_NOT_FOUND");
      }

      // STEP 12: Validate service

      const service = await Service.findOne({
        _id: service_id,
        category_id: category._id,
        is_active: true,
      })
        .session(session)
        .lean();

      if (!service) {
        throw new Error("SERVICE_NOT_FOUND");
      }

      // STEP 13: Validate sub-service

      const subService = await SubService.findOne({
        _id: sub_service_id,
        service_id: service._id,
        is_active: true,
      })
        .session(session)
        .lean();

      if (!subService) {
        throw new Error("SUBSERVICE_NOT_FOUND");
      }

      // STEP 14: Resolve customer address

      let selectedAddress;
      let selectedAddressId = null;

      // CASE 1: Existing saved address

      if (address_id) {
        selectedAddress = await CustomerAddress.findOne({
          _id: address_id,
          customer_id: customerProfile._id,
        })
          .session(session)
          .lean();

        if (!selectedAddress) {
          throw new Error("ADDRESS_NOT_FOUND");
        }

        selectedAddressId = selectedAddress._id;
        addressSaved = true;
      }

      // CASE 2: New address
      else {
        selectedAddress = resolvedNewAddress;

        if (!selectedAddress) {
          throw new Error("ADDRESS_RESOLUTION_FAILED");
        }

        // Save address only when requested

        if (save_address) {
          // Get actual saved address count

          const savedAddressCount = await CustomerAddress.countDocuments({
            customer_id: customerProfile._id,
          }).session(session);

          // Maximum 5 saved addresses

          if (savedAddressCount < MAX_SAVED_ADDRESSES) {
            // First synchronize profile counter with actual count
            // and increment it in the same transaction.

            const profileUpdate = await CustomerProfile.updateOne(
              {
                _id: customerProfile._id,
              },
              {
                $set: {
                  address_count: savedAddressCount + 1,
                },
              },
              { session },
            );

            if (profileUpdate.matchedCount !== 1) {
              throw new Error("CUSTOMER_PROFILE_UPDATE_FAILED");
            }

            // First saved address becomes default

            const isFirstAddress = savedAddressCount === 0;

            const [newAddress] = await CustomerAddress.create(
              [
                {
                  ...selectedAddress,

                  customer_id: customerProfile._id,

                  is_default: isFirstAddress,
                },
              ],
              { session },
            );

            selectedAddressId = newAddress._id;

            selectedAddress = newAddress.toObject();

            addressSaved = true;
          }

          // If 5 addresses already exist:
          // Use the address for this booking without saving it.
        }
      }

      // STEP 15: Validate post office

      if (
        typeof selectedAddress.post_office !== "string" ||
        !selectedAddress.post_office.trim()
      ) {
        throw new Error("ADDRESS_POST_OFFICE_REQUIRED");
      }

      // STEP 16: Validate city, state and country

      const city = await City.findOne({
        _id: selectedAddress.city_id,
        is_active: true,
      })
        .session(session)
        .lean();

      if (!city) {
        throw new Error("CITY_NOT_FOUND");
      }

      const [state, country] = await Promise.all([
        State.findOne({
          _id: city.state_id,
          country_id: city.country_id,
          is_active: true,
        })
          .session(session)
          .lean(),

        Country.findOne({
          _id: city.country_id,
          is_active: true,
        })
          .session(session)
          .lean(),
      ]);

      if (!state || !country) {
        throw new Error("LOCATION_HIERARCHY_INVALID");
      }

      // STEP 17: Validate customer-confirmed coordinates

      const hasLatitude =
        selectedAddress.latitude !== undefined &&
        selectedAddress.latitude !== null;

      const hasLongitude =
        selectedAddress.longitude !== undefined &&
        selectedAddress.longitude !== null;

      if (hasLatitude !== hasLongitude) {
        throw new Error("INVALID_ADDRESS_COORDINATES");
      }

      if (!hasLatitude && !hasLongitude) {
        throw new Error("ADDRESS_COORDINATES_REQUIRED");
      }

      const latitude = selectedAddress.latitude;
      const longitude = selectedAddress.longitude;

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
        throw new Error("INVALID_ADDRESS_COORDINATES");
      }

      // STEP 18: Create address snapshot

      const addressSnapshot = createAddressSnapshot({
        address: selectedAddress,
        city,
        state,
        country,
        customer,
      });

      // STEP 19: Resolve sub-service pricing

      const pricing = subService.pricing || {};

      const pricingType = pricing.pricing_type;

      let unitPrice = pricing.base_price;

      let priceSource = "SUBSERVICE";

      // Inherit service price only when sub-service price is missing

      if (unitPrice === null || unitPrice === undefined) {
        const servicePricingType = normalizeServiceUnit(service.service_unit);

        if (!servicePricingType || servicePricingType !== pricingType) {
          throw new Error("SERVICE_PRICE_INHERITANCE_NOT_ALLOWED");
        }

        unitPrice = service.pricing?.base_price;

        priceSource = "SERVICE";
      }

      if (!isPositiveInteger(unitPrice)) {
        throw new Error("INVALID_SERVICE_PRICE");
      }

      if (!["PER_TASK", "PER_UNIT", "PER_HOUR"].includes(pricingType)) {
        throw new Error("INVALID_PRICING_TYPE");
      }

      // STEP 20: Validate quantity

      const minQuantity = pricing.min_quantity ?? 1;
      const maxQuantity = pricing.max_quantity ?? 1;

      if (
        !Number.isSafeInteger(minQuantity) ||
        !Number.isSafeInteger(maxQuantity) ||
        minQuantity < 1 ||
        maxQuantity < minQuantity
      ) {
        throw new Error("INVALID_SUBSERVICE_QUANTITY_CONFIGURATION");
      }

      if (pricingType === "PER_TASK" && quantity !== 1) {
        throw new Error("PER_TASK_QUANTITY_MUST_BE_ONE");
      }

      if (quantity < minQuantity || quantity > maxQuantity) {
        throw new Error("QUANTITY_OUT_OF_RANGE");
      }

      // STEP 21: Calculate price (all amounts in paise)

      const subtotal = unitPrice * quantity;

      if (!Number.isSafeInteger(subtotal) || subtotal < 1) {
        throw new Error("INVALID_BOOKING_SUBTOTAL");
      }

      const commissionPercentage = Number(category.commission_percentage ?? 10);

      if (
        !Number.isFinite(commissionPercentage) ||
        commissionPercentage < 0 ||
        commissionPercentage > 100
      ) {
        throw new Error("INVALID_COMMISSION_CONFIGURATION");
      }

      const commissionAmount = Math.round(
        (subtotal * commissionPercentage) / 100,
      );

      const providerEarning = subtotal - commissionAmount;

      // STEP 22: Resolve service duration

      const serviceDuration = service.estimated_duration_minutes;

      const subServiceDuration =
        subService.estimated_duration_minutes || serviceDuration;

      if (
        !Number.isFinite(serviceDuration) ||
        serviceDuration < 1 ||
        !Number.isFinite(subServiceDuration) ||
        subServiceDuration < 1
      ) {
        throw new Error("INVALID_SERVICE_DURATION");
      }

      // STEP 23: Build booking document

      const bookingData = {
        booking_number: generateBookingNumber(),

        customer_id: customer._id,
        provider_id: null,

        category_id: category._id,
        service_id: service._id,
        sub_service_id: subService._id,

        service_snapshot: {
          service_name: service.service_name,
          category_name: category.category_name,
          estimated_duration_minutes: serviceDuration,
        },

        sub_service_snapshot: {
          subservice_name: subService.subservice_name,
          estimated_duration_minutes: subServiceDuration,
        },

        address_id: selectedAddressId,
        address_snapshot: addressSnapshot,

        booking_type,
        scheduled_at: scheduleResult.date,
        timezone: TIMEZONE,

        booking_status: "SEARCHING_PROVIDER",

        pricing: {
          service_price: unitPrice,
          currency: "INR",
          commission_percentage: commissionPercentage,
          commission_amount: commissionAmount,
          provider_earning: providerEarning,
          total_amount: subtotal,
          pricing_type: pricingType,
          quantity,
          unit_price: unitPrice,
          subtotal,
        },

        payment_status: "PENDING",
        payment_id: null,

        special_instructions: special_instructions?.trim() || null,

        assignment_history: [],

        status_history: [
          {
            status: "SEARCHING_PROVIDER",
            changed_by: customer._id,
            changed_by_role: "CUSTOMER",
            note: "Booking created by customer.",
            changed_at: new Date(),
          },
        ],

        created_by: customer._id,
        updated_by: null,
      };

      // STEP 24: Save booking

      const [booking] = await Booking.create([bookingData], { session });

      createdBooking = {
        booking,
        priceSource,
      };
    });

    if (!createdBooking) {
      throw new Error("BOOKING_CREATION_FAILED");
    }

    const booking = createdBooking.booking;

    return res.status(201).json({
      success: true,
      message: "Booking created successfully.",

      data: {
        booking_id: booking._id,
        booking_number: booking.booking_number,

        booking_status: booking.booking_status,
        payment_status: booking.payment_status,

        booking_type: booking.booking_type,
        scheduled_at: booking.scheduled_at,
        timezone: booking.timezone,

        service: {
          category: booking.service_snapshot.category_name,
          service_name: booking.service_snapshot.service_name,
          subservice_name: booking.sub_service_snapshot.subservice_name,

          estimated_duration_minutes:
            booking.sub_service_snapshot.estimated_duration_minutes,
        },

        address_id: booking.address_id,
        address_saved: addressSaved,

        address_message:
          save_address && !addressSaved && !address_id
            ? "You have reached the maximum limit of 5 saved addresses. This address was used for your booking but was not saved."
            : null,

        address: booking.address_snapshot,

        pricing: {
          ...booking.pricing.toObject(),
          price_source: createdBooking.priceSource,
        },

        special_instructions: booking.special_instructions,
        created_at: booking.created_at,
      },
    });
  } catch (error) {
    console.error("========== CREATE BOOKING ERROR ==========");
    console.error("Error name:", error.name);
    console.error("Error message:", error.message);
    console.error("Error code:", error.code);
    console.error("Error stack:", error.stack);
    console.error("==========================================");

    const errors = {
      CUSTOMER_NOT_FOUND: [404, "Active customer account not found."],

      CUSTOMER_PROFILE_NOT_FOUND: [404, "Customer profile not found."],

      CUSTOMER_PROFILE_UPDATE_FAILED: [
        500,
        "Unable to update customer address count.",
      ],

      CATEGORY_NOT_FOUND: [404, "Active category not found."],

      SERVICE_NOT_FOUND: [404, "Active service not found for this category."],

      SUBSERVICE_NOT_FOUND: [
        404,
        "Active sub-service not found for this service.",
      ],

      ADDRESS_NOT_FOUND: [404, "Saved address not found for this customer."],

      ADDRESS_RESOLUTION_FAILED: [
        400,
        "Unable to resolve the provided address.",
      ],

      ADDRESS_POST_OFFICE_REQUIRED: [
        400,
        "The selected address does not have a post office.",
      ],

      LOCATION_NOT_AVAILABLE: [
        400,
        "This PIN code location is currently unavailable.",
      ],

      INVALID_POST_OFFICE: [
        400,
        "Selected post office does not belong to this PIN code.",
      ],

      CITY_NOT_FOUND: [400, "Selected city is not active or does not exist."],

      LOCATION_HIERARCHY_INVALID: [
        400,
        "City, state and country relationship is invalid.",
      ],

      ADDRESS_COORDINATES_REQUIRED: [
        409,
        "Please confirm your service location before booking.",
      ],

      INVALID_ADDRESS_COORDINATES: [
        400,
        "Please provide valid latitude and longitude.",
      ],

      SERVICE_PRICE_INHERITANCE_NOT_ALLOWED: [
        400,
        "Sub-service price is missing and service pricing unit does not match.",
      ],

      INVALID_SERVICE_PRICE: [400, "A valid service price is not configured."],

      INVALID_PRICING_TYPE: [400, "Sub-service pricing type is invalid."],

      INVALID_SUBSERVICE_QUANTITY_CONFIGURATION: [
        400,
        "Sub-service quantity configuration is invalid.",
      ],

      PER_TASK_QUANTITY_MUST_BE_ONE: [
        400,
        "PER_TASK services must have quantity 1.",
      ],

      QUANTITY_OUT_OF_RANGE: [
        400,
        "Selected quantity is outside the allowed range.",
      ],

      INVALID_BOOKING_SUBTOTAL: [400, "Calculated booking amount is invalid."],

      INVALID_COMMISSION_CONFIGURATION: [
        400,
        "Category commission configuration is invalid.",
      ],

      INVALID_SERVICE_DURATION: [
        400,
        "Service duration is not configured correctly.",
      ],

      BOOKING_CREATION_FAILED: [500, "Booking creation failed."],
    };

    const knownError = errors[error.message];

    if (knownError) {
      return res.status(knownError[0]).json({
        success: false,
        code: error.message,
        message: knownError[1],
      });
    }

    // Handle errors thrown by resolvePincode()

    if (error.statusCode) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "Duplicate booking number generated. Please retry.",
      });
    }

    if (error.name === "ValidationError") {
      return res.status(400).json({
        success: false,
        message: "Booking validation failed.",
        errors: Object.values(error.errors).map((item) => item.message),
      });
    }

    return res.status(500).json({
      success: false,
      message: "Unable to create booking. Please try again.",
    });
  } finally {
    await session.endSession();
  }
};

const formatBookingStatusHistory = (history = []) => {
  return history
    .map((item) => ({
      status: item.status,
      changed_by_role: item.changed_by_role,
      note: item.note,
      changed_at: item.changed_at,
    }))
    .sort(
      (a, b) =>
        new Date(a.changed_at).getTime() - new Date(b.changed_at).getTime(),
    );
};

export const getBookingDetails = async (req, res) => {
  try {
    // STEP 1: Authenticate customer

    const customerId = req.user?.id;

    if (!customerId || !mongoose.isValidObjectId(customerId)) {
      return res.status(401).json({
        success: false,
        message: "Valid customer authentication is required.",
      });
    }

    // STEP 2: Validate booking ID

    const { bookingId } = req.params;

    if (!mongoose.isValidObjectId(bookingId)) {
      return res.status(400).json({
        success: false,
        message: "A valid booking ID is required.",
      });
    }

    // STEP 3: Find booking belonging to this customer

    const booking = await Booking.findOne({
      _id: bookingId,
      customer_id: customerId,
    })
      .populate({
        path: "provider_id",
        select: "name mobile profile_image user_type",
      })
      .lean();

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found.",
      });
    }

    // STEP 4: Format provider details

    let provider = null;

    if (booking.provider_id) {
      provider = {
        provider_id: booking.provider_id._id,
        name: booking.provider_id.name,
        mobile: booking.provider_id.mobile,
        profile_image: booking.provider_id.profile_image?.url || null,
      };
    }

    // STEP 5: Format status history

    const statusHistory = formatBookingStatusHistory(booking.status_history);

    // STEP 6: Prepare booking response

    const bookingDetails = {
      booking_id: booking._id,
      booking_number: booking.booking_number,

      provider,

      service: {
        category_id: booking.category_id,
        service_id: booking.service_id,
        sub_service_id: booking.sub_service_id,

        category_name: booking.service_snapshot?.category_name,

        service_name: booking.service_snapshot?.service_name,

        subservice_name: booking.sub_service_snapshot?.subservice_name,

        estimated_duration_minutes:
          booking.sub_service_snapshot?.estimated_duration_minutes,
      },

      address_id: booking.address_id,
      address: booking.address_snapshot,

      booking_type: booking.booking_type,
      scheduled_at: booking.scheduled_at,
      timezone: booking.timezone,

      booking_status: booking.booking_status,

      pricing: booking.pricing,

      payment: {
        payment_status: booking.payment_status,
        payment_id: booking.payment_id,
      },

      special_instructions: booking.special_instructions,

      status_history: statusHistory,

      cancellation: booking.cancellation || null,

      timestamps: {
        created_at: booking.created_at,
        updated_at: booking.updated_at,
        confirmed_at: booking.confirmed_at,
        started_at: booking.started_at,
        completed_at: booking.completed_at,
        cancelled_at: booking.cancelled_at,
      },
    };

    // STEP 7: Return success response

    return res.status(200).json({
      success: true,
      message: "Booking details fetched successfully.",
      data: bookingDetails,
    });
  } catch (error) {
    console.error("Get Booking Details Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch booking details. Please try again.",
    });
  }
};

// =========================================
// FORMAT CUSTOMER BOOKING HISTORY CARD
// =========================================

const formatCustomerBookingCard = (booking) => {
  return {
    booking_id: booking._id,
    booking_number: booking.booking_number,

    provider: booking.provider_id
      ? {
          provider_id: booking.provider_id._id,
          name: booking.provider_id.name,
          profile_image: booking.provider_id.profile_image?.url || null,
        }
      : null,

    service: {
      category_name: booking.service_snapshot?.category_name,
      service_name: booking.service_snapshot?.service_name,
      subservice_name: booking.sub_service_snapshot?.subservice_name,
      estimated_duration_minutes:
        booking.sub_service_snapshot?.estimated_duration_minutes,
    },

    address: booking.address_snapshot,

    booking_type: booking.booking_type,
    scheduled_at: booking.scheduled_at,
    timezone: booking.timezone,

    booking_status: booking.booking_status,

    pricing: booking.pricing,

    payment_status: booking.payment_status,

    timestamps: {
      created_at: booking.created_at,
      confirmed_at: booking.confirmed_at,
      started_at: booking.started_at,
      completed_at: booking.completed_at,
      cancelled_at: booking.cancelled_at,
    },
  };
};

export const getCustomerBookingHistory = async (req, res) => {
  try {
    const customerId = req.user?.id;

    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({
        success: false,
        message: "A valid customer authentication is required.",
      });
    }

    const { page = 1, limit = 10, booking_status, booking_type } = req.query;

    const currentPage = Number(page);
    const pageLimit = Number(limit);

    if (
      !Number.isInteger(currentPage) ||
      currentPage < 1 ||
      !Number.isInteger(pageLimit) ||
      pageLimit < 1 ||
      pageLimit > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid pagination parameters.",
      });
    }

    const allowedStatuses = [
      "SEARCHING_PROVIDER",
      "CONFIRMED",
      "IN_PROGRESS",
      "COMPLETED",
      "CANCELLED",
      "NO_PROVIDER_FOUND",
    ];

    if (booking_status && !allowedStatuses.includes(booking_status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking status.",
      });
    }

    const allowedTypes = ["INSTANT", "SCHEDULED"];

    if (booking_type && !allowedTypes.includes(booking_type)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking type.",
      });
    }

    // STEP 6: Prepare MongoDB filter
    const filter = {
      customer_id: customerId,
    };

    if (booking_status) {
      filter.booking_status = booking_status;
    }

    if (booking_type) {
      filter.booking_type = booking_type;
    }

    const skip = (currentPage - 1) * pageLimit;

    const [bookings, totalBookings] = await Promise.all([
      Booking.find(filter)
        .select(
          [
            "booking_number",
            "provider_id",
            "service_snapshot",
            "sub_service_snapshot",
            "address_snapshot",
            "booking_type",
            "scheduled_at",
            "timezone",
            "booking_status",
            "pricing",
            "payment_status",
            "created_at",
            "confirmed_at",
            "started_at",
            "completed_at",
            "cancelled_at",
          ].join(" "),
        )
        .populate({
          path: "provider_id",
          select: "name profile_image",
        })
        .sort({ created_at: -1, _id: -1 })
        .skip(skip)
        .limit(pageLimit)
        .lean(),

      Booking.countDocuments(filter),
    ]);

    // STEP 9: Format booking cards
    const formattedBookings = bookings.map(formatCustomerBookingCard);

    // STEP ::: Calculate pagination metadata
    const totalPages = Math.ceil(totalBookings / pageLimit);

    return res.status(200).json({
      success: true,
      message: "Booking history fetched successfully.",

      data: {
        bookings: formattedBookings,

        pagination: {
          current_page: currentPage,
          limit: pageLimit,
          total_bookings: totalBookings,
          total_pages: totalPages,
          has_next_page: currentPage < totalPages,
          has_previous_page: currentPage > 1,
        },
      },
    });
  } catch (error) {
    console.error("Get Customer Booking History Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch booking history. Please try again.",
    });
  }
};

const validateCustomerCancellation = (booking) => {
  if (booking.provider_id) {
    return {
      valid: false,
      message:
        "You cannot cancel this booking because a provider has already been assigned.",
    };
  }

  if (booking.booking_status !== "SEARCHING_PROVIDER") {
    return {
      valid: false,
      message: `This booking cannot be cancelled because its current status is ${booking.booking_status}.`,
    };
  }

  if (booking.booking_type === "SCHEDULED") {
    if (
      !booking.scheduled_at ||
      !Number.isFinite(new Date(booking.scheduled_at).getTime())
    ) {
      return {
        valid: false,
        message: "Invalid scheduled booking time.",
      };
    }

    const scheduledAt = new Date(booking.scheduled_at).getTime();
    const currentTime = Date.now();

    const fiveHoursInMilliseconds = 5 * 60 * 60 * 1000;

    const remainingTime = scheduledAt - currentTime;

    if (remainingTime <= fiveHoursInMilliseconds) {
      return {
        valid: false,
        message:
          "You cannot cancel a scheduled booking within 5 hours of its scheduled time.",
      };
    }
  }

  return {
    valid: true,
    message: "Booking is eligible for cancellation.",
  };
};

export const cancelCustomerBooking = async (req, res) => {
  try {
    const customerId = req.user?.id;
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({
        success: false,
        message: "A valid customer authentication is required.",
      });
    }

    const { bookingId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(bookingId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking ID.",
      });
    }

    const { cancellation_reason, note } = req.body || {};
    if (
      typeof cancellation_reason !== "string" ||
      !cancellation_reason.trim()
    ) {
      return res.status(400).json({
        success: false,
        message: "Cancellation reason is required.",
      });
    }

    const cancellationReason = cancellation_reason.trim();

    if (cancellationReason.length > 100) {
      return res.status(400).json({
        success: false,
        message: "Cancellation reason cannot exceed 100 characters.",
      });
    }

    if (
      note !== undefined &&
      note !== null &&
      (typeof note !== "string" || note.trim().length > 500)
    ) {
      return res.status(400).json({
        success: false,
        message: "Cancellation note must be a string of up to 500 characters.",
      });
    }

    const existingBooking = await Booking.findOne({
      _id: bookingId,
      customer_id: customerId,
    })
      .select(
        "_id booking_number booking_type scheduled_at booking_status provider_id",
      )
      .lean();

    if (!existingBooking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found.",
      });
    }

    // STEP 5: Validate cancellation eligibility
    const cancellationValidation =
      validateCustomerCancellation(existingBooking);

    if (!cancellationValidation.valid) {
      return res.status(400).json({
        success: false,
        message: cancellationValidation.message,
      });
    }

    // STEP 6: Prepare cancellation information
    const cancelledAt = new Date();

    const cancellationNote = note?.trim() || null;

    const statusNote = cancellationNote
      ? `Customer cancelled booking. Reason: ${cancellationReason}. Note: ${cancellationNote}`
      : `Customer cancelled booking. Reason: ${cancellationReason}`;

    // STEP 7: Prepare atomic cancellation filter
    const cancellationFilter = {
      _id: bookingId,
      customer_id: customerId,
      booking_status: "SEARCHING_PROVIDER",
      provider_id: null,
    };

    // Apply the 5-hour restriction only to scheduled bookings
    if (existingBooking.booking_type === "SCHEDULED") {
      cancellationFilter.booking_type = "SCHEDULED";

      // Ensure scheduled time has not changed since validation
      cancellationFilter.scheduled_at = existingBooking.scheduled_at;

      // Ensure more than 5 hours remain at update time
      cancellationFilter.$expr = {
        $gt: ["$scheduled_at", new Date(Date.now() + 5 * 60 * 60 * 1000)],
      };
    }

    // STEP 8: Atomically cancel the booking
    const cancelledBooking = await Booking.findOneAndUpdate(
      cancellationFilter,
      {
        $set: {
          booking_status: "CANCELLED",
          cancelled_at: cancelledAt,
          updated_by: customerId,

          cancellation: {
            cancelled_by: "CUSTOMER",
            cancelled_by_user_id: customerId,
            cancellation_reason: cancellationReason,
            cancellation_note: cancellationNote,
            cancellation_fee: 0,
            cancelled_at: cancelledAt,
          },
        },

        $push: {
          status_history: {
            status: "CANCELLED",
            changed_by: customerId,
            changed_by_role: "CUSTOMER",
            note: statusNote,
            changed_at: cancelledAt,
          },
        },
      },
      {
        returnDocument: "after",
        runValidators: true,
      },
    ).lean();

    // STEP 9: Handle unsuccessful atomic update
    if (!cancelledBooking) {
      const latestBooking = await Booking.findOne({
        _id: bookingId,
        customer_id: customerId,
      })
        .select("_id booking_type scheduled_at booking_status provider_id")
        .lean();

      if (!latestBooking) {
        return res.status(404).json({
          success: false,
          message: "Booking not found.",
        });
      }

      // Check the latest booking state again
      const latestValidation = validateCustomerCancellation(latestBooking);

      if (!latestValidation.valid) {
        return res.status(400).json({
          success: false,
          message: latestValidation.message,
        });
      }

      return res.status(409).json({
        success: false,
        message:
          "The booking was updated by another operation. Please refresh and try again.",
      });
    }

    // STEP 10: Return successful response
    return res.status(200).json({
      success: true,
      message: "Booking cancelled successfully.",
      data: {
        booking_id: cancelledBooking._id,
        booking_number: cancelledBooking.booking_number,
        booking_status: cancelledBooking.booking_status,
        cancellation: cancelledBooking.cancellation,
        cancelled_at: cancelledBooking.cancelled_at,
      },
    });
  } catch (error) {
    console.error("Cancel Customer Booking Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to cancel booking. Please try again.",
    });
  }
};

const validateCustomerReschedule = (booking) => {
  if (booking.booking_type !== "SCHEDULED") {
    return {
      valid: false,
      message: "Only scheduled bookings can be rescheduled.",
    };
  }

  if (booking.provider_id) {
    return {
      valid: false,
      message:
        "You cannot reschedule this booking because a provider has already been assigned.",
    };
  }

  if (booking.booking_status !== "SEARCHING_PROVIDER") {
    return {
      valid: false,
      message: `This booking cannot be rescheduled because its current status is ${booking.booking_status}.`,
    };
  }

  if (
    !booking.scheduled_at ||
    !Number.isFinite(new Date(booking.scheduled_at).getTime())
  ) {
    return {
      valid: false,
      message: "Invalid existing scheduled booking time.",
    };
  }

  const scheduledAt = new Date(booking.scheduled_at).getTime();
  const currentTime = Date.now();

  const fiveHoursInMilliseconds = 5 * 60 * 60 * 1000;

  const remainingTime = scheduledAt - currentTime;

  if (remainingTime <= fiveHoursInMilliseconds) {
    return {
      valid: false,
      message:
        "You cannot reschedule a booking within 5 hours of its scheduled time.",
    };
  }

  return {
    valid: true,
    message: "Booking is eligible for rescheduling.",
  };
};

export const rescheduleCustomerBooking = async (req, res) => {
  try {
    const customerId = req.user?.id;
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({
        success: false,
        message: "A valid customer authentication is required.",
      });
    }

    const { bookingId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(bookingId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid booking ID.",
      });
    }

    const { scheduled_at, reason } = req.body || {};
    if (
      reason !== undefined &&
      reason !== null &&
      (typeof reason !== "string" || reason.trim().length > 500)
    ) {
      return res.status(400).json({
        success: false,
        message: "Reschedule reason must be a string of up to 500 characters.",
      });
    }

    const scheduleValidation = validateSchedule("SCHEDULED", scheduled_at);
    if (!scheduleValidation.valid) {
      return res.status(400).json({
        success: false,
        message: scheduleValidation.message,
      });
    }

    const newScheduledAt = scheduleValidation.date;

    const existingBooking = await Booking.findOne({
      _id: bookingId,
      customer_id: customerId,
    })
      .select(
        "_id booking_number booking_type scheduled_at booking_status provider_id timezone",
      )
      .lean();

    if (!existingBooking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found.",
      });
    }

    // STEP 6: Validate rescheduling eligibility
    const rescheduleValidation = validateCustomerReschedule(existingBooking);

    if (!rescheduleValidation.valid) {
      return res.status(400).json({
        success: false,
        message: rescheduleValidation.message,
      });
    }

    // STEP 7: Prevent selecting the same scheduled time
    const existingScheduledAt = new Date(existingBooking.scheduled_at);

    if (existingScheduledAt.getTime() === newScheduledAt.getTime()) {
      return res.status(400).json({
        success: false,
        message: "New scheduled time must be different from the existing time.",
      });
    }

    // STEP 8: Prepare reschedule information
    const rescheduledAt = new Date();
    const rescheduleReason = reason?.trim() || null;

    // STEP 9: Prepare atomic update filter
    const rescheduleFilter = {
      _id: bookingId,
      customer_id: customerId,
      booking_type: "SCHEDULED",
      booking_status: "SEARCHING_PROVIDER",
      provider_id: null,

      // Ensure existing scheduled time has not changed
      scheduled_at: existingBooking.scheduled_at,

      // Ensure more than 5 hours remain at update time
      $expr: {
        $gt: ["$scheduled_at", new Date(Date.now() + 5 * 60 * 60 * 1000)],
      },
    };

    // STEP 10: Atomically update booking schedule
    const updatedBooking = await Booking.findOneAndUpdate(
      rescheduleFilter,
      {
        $set: {
          scheduled_at: newScheduledAt,
          updated_by: customerId,
        },

        $push: {
          reschedule_history: {
            previous_scheduled_at: existingBooking.scheduled_at,
            new_scheduled_at: newScheduledAt,
            rescheduled_by: customerId,
            rescheduled_at: rescheduledAt,
            reason: rescheduleReason,
          },
        },
      },
      {
        returnDocument: "after",
        runValidators: true,
      },
    ).lean();

    // STEP 11: Handle unsuccessful atomic update
    if (!updatedBooking) {
      const latestBooking = await Booking.findOne({
        _id: bookingId,
        customer_id: customerId,
      })
        .select("_id booking_type scheduled_at booking_status provider_id")
        .lean();

      if (!latestBooking) {
        return res.status(404).json({
          success: false,
          message: "Booking not found.",
        });
      }

      const latestValidation = validateCustomerReschedule(latestBooking);

      if (!latestValidation.valid) {
        return res.status(400).json({
          success: false,
          message: latestValidation.message,
        });
      }

      return res.status(409).json({
        success: false,
        message:
          "The booking was updated by another operation. Please refresh and try again.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Booking rescheduled successfully.",
      data: {
        booking_id: updatedBooking._id,
        booking_number: updatedBooking.booking_number,
        booking_type: updatedBooking.booking_type,
        booking_status: updatedBooking.booking_status,
        previous_scheduled_at: existingBooking.scheduled_at,
        scheduled_at: updatedBooking.scheduled_at,
        timezone: updatedBooking.timezone,
        reschedule_history: updatedBooking.reschedule_history,
      },
    });
  } catch (error) {
    console.error("Reschedule Customer Booking Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to reschedule booking. Please try again.",
    });
  }
};
