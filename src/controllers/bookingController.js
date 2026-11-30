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
import { type } from "os";
import Booking from "../models/Booking.js";

// Normalize service unit
const normalizeServiceUnit = (unit = "") => {
  const value = unit.trim().toLowerCase();

  if (["per task", "task", "fixed"].includes(value)) return "PER_TASK";
  if (["per hour", "hour", "hourly"].includes(value)) return "PER_HOUR";

  if (
    value.startsWith("per ") ||
    ["unit", "piece", "quantity"].includes(value)
  ) {
    return "PER_UNIT";
  }

  return null;
};

// Validate coordinates
const isValidCoordinate = (value, min, max) =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= min &&
  value <= max;

export const previewBooking = async (req, res) => {
  try {
    // STEP 1: Validate customer authentication
    const customerId = req.user?.id;
    console.log("Authenticated user:", req.user);
    console.log("customer Id", customerId);

    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return res.status(401).json({
        success: false,
        message: "Valid customer authentication is required.",
      });
    }

    // STEP 2: Find active customer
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

    // STEP 3: Find customer profile
    const customerProfile = await CustomerProfile.findOne({
      userId: customer._id,
    }).lean();

    if (!customerProfile) {
      return res.status(404).json({
        success: false,
        message: "Customer profile not found.",
      });
    }

    // STEP 4: Get request body
    const {
      category_id,
      service_id,
      sub_service_id,
      address_id,
      address,
      save_address = false,
      booking_type,
      scheduled_at,
      quantity,
      special_instructions,
    } = req.body;

    // STEP 5: Validate required IDs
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

    // STEP 6: Validate category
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

    // STEP 7: Validate service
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

    // STEP 8: Validate subservice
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

    // STEP 9: Validate booking type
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
        city_id,
        postal_code: postal_code.trim(),
        latitude,
        longitude,
      };
    }

    // STEP 13: Validate address coordinates
    console.log("Selected Address:", {
      address_id: addressData._id,
      latitude: addressData.latitude,
      longitude: addressData.longitude,
      //   latitude_type: typeof addressData.latitude,
      //   longitude_type: typeof addressData.longitude,
    });
    if (
      !isValidCoordinate(addressData.latitude, -90, 90) ||
      !isValidCoordinate(addressData.longitude, -180, 180)
    ) {
      return res.status(422).json({
        success: false,
        message: "Selected address must have valid latitude and longitude.",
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
  if (bookingType === "INSTANT") {
    if (
      scheduledAt !== null &&
      scheduledAt !== undefined &&
      scheduledAt !== ""
    ) {
      return {
        valid: false,
        message: "scheduled_at must not be provided for instant bookings.",
      };
    }
    return { valid: true, date: null };
  }

  if (bookingType !== "SCHEDULED") {
    return {
      valid: false,
      message: "booking_type must be INSTANT or SCHEDULED.",
    };
  }

  if (
    typeof scheduledAt !== String ||
    !/(Z|[+-]\d{2}:\d{2})$/.test(scheduledAt)
  ) {
    return {
      valid: false,
      message: "Provide scheduled_at as an ISO date-time with timezone offset.",
    };
  }

  const date = new Date(scheduledAt);

  if (Number.isNaN(date.getTime())) {
    return {
      valid: false,
      message: "Invalid scheduled_at time.",
    };
  }

  const now = new Date();
  const maxDate = new Date(
    date.getTime() + MAX_SCHEDULE_DAYS * 24 * 60 * 60 * 1000,
  );

  if (date <= now) {
    return {
      valid: false,
      message: "Scheduled time must be in the future.",
    };
  }

  if (date > maxDate) {
    return {
      valid: false,
      message: "Bookings can only be scheduled within the next 7 days.",
    };
  }

  // The booking time is interpreted in Asia/Kolkata.
  // Validate the time entered by the customer is on a 30-minute interval.
  const timeMatch = scheduledAt.match(/T\d{2}:(\d{2})/);
  const minute = timeMatch ? Number(timeMatch[1]) : -1;

  if (![o, 30].includes(minute)) {
    return {
      valid: false,
      message: "Scheduled bookings must use 30-minute intervals.",
    };
  }

  return { valid: true, date };
};

const createAddressSnapshot = ({ address, city, state, country, customer }) => ({
  label: address.label,
  recipient_name: customer.name || null,
  recipient_mobile: customer.mobile || null,

  address_line1: address.address_line1,
  address_line2: address.address_line2 || null,
  landmark: address.landmark || null,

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
  if (!address || typeof address !== "object" || !Array.isArray(address)) {
    return "A valid Address object must be required.";
  }

  if (!["HOME", "OFFICE", "OTHER"].includes(address.label)) {
    return "Address label must be HOME, OFFICE or OTHER.";
  }

  if (
    typeof address.address_line1 !== String ||
    !address.address_line1.trim()
  ) {
    return "address_line1 is required.";
  }

  if (!isValidId(address.city_id)) {
    return "A Valid city_id Is requires";
  }

  if (
    typeof address.postal_code !== String ||
    !/^$[1-9][0-9]{5}/.test(address.postal_code.trim())
  ) {
    return "A valid 6-digit Indian postal code is required.";
  }

  if (
    address.latitude !== Number ||
    !Number.isFinite(address.latitude) ||
    address.latitude < -90 ||
    address.latitude > 90
  ) {
    return "A valid latitue is required.";
  }
  if (
    address.longitude !== Number ||
    !Number.isFinite(address.longitude) ||
    address.longitude < -180 ||
    address.longitude > 180
  ) {
    return "A valid longitude is required.";
  }

  if (address.address_line1.trim().length > 150) {
    return "address_line1 can not exceed 150 characters";
  }
  if (
    address.address_line2 &&
    String(address.address_line2).trim().length > 150
  ) {
    return "address_line2 can not exceed 150 Charachers";
  }

  if (address.landmark && String(address.landmark).trim().length > 100) {
    return "landmark cannot exceed 100 characters.";
  }

  return null;
};

export const createBooking = async (req, res) => {
  const session = await mongoose.startSession();

  try {
    // =========================================
    // STEP 1: AUTHENTICATE CUSTOMER
    // =========================================

    const customerId = req.user?.id;

    if (!customerId || !mongoose.isValidObjectId(customerId)) {
      return res.status(401).json({
        success: false,
        message: "Valid customer authentication is required.",
      });
    }

    // =========================================
    // STEP 2: GET REQUEST BODY
    // =========================================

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

    // =========================================
    // STEP 3: BASIC VALIDATIONS
    // =========================================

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

    if (special_instructions !== undefined && special_instructions !== null) {
      if (
        typeof special_instructions !== "string" ||
        special_instructions.trim().length > 1000
      ) {
        return res.status(400).json({
          success: false,
          message:
            "special_instructions must be a string up to 1000 characters.",
        });
      }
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

    if (address) {
      const addressError = validateNewAddress(address);

      if (addressError) {
        return res.status(400).json({
          success: false,
          message: addressError,
        });
      }
    }

    // =========================================
    // STEP 4: VALIDATE BOOKING SCHEDULE
    // =========================================

    const scheduleResult = validateSchedule(booking_type, scheduled_at);

    if (!scheduleResult.valid) {
      return res.status(400).json({
        success: false,
        message: scheduleResult.message,
      });
    }

    // =========================================
    // STEP 5: TRANSACTION RESULT VARIABLE
    // =========================================

    let createdBooking = null;

    await session.withTransaction(async () => {
      // =========================================
      // STEP 6: FIND ACTIVE CUSTOMER
      // =========================================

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

      // =========================================
      // STEP 7: FIND CUSTOMER PROFILE
      // =========================================

      const customerProfile = await CustomerProfile.findOne({
        userId: customer._id,
      })
        .session(session)
        .lean();

      if (!customerProfile) {
        throw new Error("CUSTOMER_PROFILE_NOT_FOUND");
      }

      // =========================================
      // STEP 8: VALIDATE CATEGORY
      // =========================================

      const category = await Category.findOne({
        _id: category_id,
        is_active: true,
      })
        .session(session)
        .lean();

      if (!category) {
        throw new Error("CATEGORY_NOT_FOUND");
      }

      // =========================================
      // STEP 9: VALIDATE SERVICE
      // =========================================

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

      // =========================================
      // STEP 10: VALIDATE SUB-SERVICE
      // =========================================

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

      // =========================================
      // STEP 11: RESOLVE CUSTOMER ADDRESS
      // =========================================

      let selectedAddress;
      let selectedAddressId = null;

      // CASE 1: EXISTING SAVED ADDRESS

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
      }

      // CASE 2: NEW ADDRESS
      else {
        selectedAddress = {
          label: address.label,
          address_line1: address.address_line1.trim(),
          address_line2: address.address_line2?.trim() || null,
          landmark: address.landmark?.trim() || null,
          city_id: address.city_id,
          postal_code: address.postal_code.trim(),
          latitude: address.latitude,
          longitude: address.longitude,
          is_default: false,
        };

        // Save new address only when requested.

        if (save_address) {
          const savedAddressCount = await CustomerAddress.countDocuments({
            customer_id: customerProfile._id,
          }).session(session);

          if (savedAddressCount >= MAX_SAVED_ADDRESSES) {
            throw new Error("ADDRESS_LIMIT_REACHED");
          }

          const [newAddress] = await CustomerAddress.create(
            [
              {
                ...selectedAddress,
                customer_id: customerProfile._id,
              },
            ],
            { session },
          );

          selectedAddressId = newAddress._id;
          selectedAddress = newAddress.toObject();
        }
      }

      // =========================================
      // STEP 12: VALIDATE CITY, STATE AND COUNTRY
      // =========================================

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

      // Validate coordinates.

      if (
        selectedAddress.latitude === null ||
        selectedAddress.latitude === undefined ||
        selectedAddress.longitude === null ||
        selectedAddress.longitude === undefined
      ) {
        throw new Error("ADDRESS_COORDINATES_REQUIRED");
      }

      // =========================================
      // STEP 13: CREATE ADDRESS SNAPSHOT
      // =========================================

      const addressSnapshot = createAddressSnapshot({
        address: selectedAddress,
        city,
        state,
        country,
        customer,
      });

      // =========================================
      // STEP 14: RESOLVE SUB-SERVICE PRICING
      // =========================================

      const pricing = subService.pricing || {};

      const pricingType = pricing.pricing_type;
      let unitPrice = pricing.base_price;

      let priceSource = "SUBSERVICE";

      // Inherit Service price only if SubService price is missing.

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

      // =========================================
      // STEP 15: VALIDATE QUANTITY
      // =========================================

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

      // =========================================
      // STEP 16: CALCULATE BOOKING PRICE
      // All amounts are in paise.
      // =========================================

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

      // =========================================
      // STEP 17: RESOLVE SERVICE DURATION
      // =========================================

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

      // =========================================
      // STEP 18: BUILD BOOKING DOCUMENT
      // =========================================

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

      // =========================================
      // STEP 19: SAVE BOOKING
      // =========================================

      const [booking] = await Booking.create([bookingData], { session });

      createdBooking = {
        booking,
        priceSource,
      };
    });


    // STEP 20: RETURN SUCCESS AFTER COMMIT
    // =========================================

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

      CATEGORY_NOT_FOUND: [404, "Active category not found."],

      SERVICE_NOT_FOUND: [404, "Active service not found for this category."],

      SUBSERVICE_NOT_FOUND: [
        404,
        "Active sub-service not found for this service.",
      ],

      ADDRESS_NOT_FOUND: [404, "Saved address not found for this customer."],

      ADDRESS_LIMIT_REACHED: [400, "You can save a maximum of 5 addresses."],

      CITY_NOT_FOUND: [400, "Selected city is not active or does not exist."],

      LOCATION_HIERARCHY_INVALID: [
        400,
        "City, state and country relationship is invalid.",
      ],

      ADDRESS_COORDINATES_REQUIRED: [
        400,
        "Address latitude and longitude are required.",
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
        message: knownError[1],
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
