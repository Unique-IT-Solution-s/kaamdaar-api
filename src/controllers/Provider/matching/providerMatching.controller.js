import mongoose from "mongoose";

import { startProviderMatching } from "../../../services/matching/providerMatching.orchestrator.js";

export const findProvidersForBooking = async (req, res) => {
  try {
    // =========================================
    // 1. AUTHENTICATION & AUTHORIZATION CHECK
    // =========================================

    if (req.user?.role !== "CUSTOMER") {
      return res.status(403).json({
        success: false,
        code: "CUSTOMER_ACCESS_REQUIRED",
        message: "Only customers can start provider matching.",
      });
    }

    const customerId = req.user?.id;

    if (!mongoose.isObjectIdOrHexString(customerId)) {
      return res.status(401).json({
        success: false,
        code: "INVALID_CUSTOMER_ID",
        message: "Customer authentication information is invalid.",
      });
    }

    // =========================================
    // 2. REQUEST PARAMETER VALIDATION
    // =========================================

    const { bookingId } = req.params;

    if (!mongoose.isObjectIdOrHexString(bookingId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_BOOKING_ID",
        message: "Please provide a valid booking ID.",
      });
    }

    // =========================================
    // 3. SOCKET.IO AVAILABILITY CHECK
    // =========================================

    const io = req.app.get("io");

    if (!io) {
      return res.status(503).json({
        success: false,
        code: "SOCKET_SERVICE_UNAVAILABLE",
        message:
          "Provider matching is temporarily unavailable. Please try again later.",
      });
    }

    // =========================================
    // 4. START PROVIDER MATCHING
    // =========================================

    const result = await startProviderMatching({
      bookingId,
      customerId,
      io,
    });

    // =========================================
    // 5. SUCCESS RESPONSE
    // =========================================

    return res.status(202).json({
      success: true,
      code: "PROVIDER_SEARCH_STARTED",
      message: "Provider search has been started successfully.",
      data: result,
    });
  } catch (error) {
    // =========================================
    // 6. ERROR HANDLING
    // =========================================

    // Use error.code when available, otherwise fall back to error.message.
    const errorCode = error.code || error.message;

    // Expected business errors.
    const errorResponses = {
      BOOKING_NOT_FOUND: {
        status: 404,
        message: "Booking not found.",
      },

      BOOKING_NOT_SEARCHABLE: {
        status: 409,
        message: "This booking is not available for provider matching.",
      },

      BOOKING_ALREADY_ASSIGNED: {
        status: 409,
        message: "A provider has already been assigned to this booking.",
      },

      SCHEDULED_MATCHING_NOT_ENABLED: {
        status: 409,
        message:
          "Provider matching is currently available only for instant bookings.",
      },

      BOOKING_ADDRESS_NOT_FOUND: {
        status: 422,
        message: "Booking address information is missing.",
      },

      INVALID_BOOKING_LOCATION: {
        status: 422,
        message: "Booking location information is invalid.",
      },

      INVALID_BOOKING_H3_INDEX: {
        status: 422,
        message: "Booking location indexing information is invalid.",
      },

      MATCHING_ALREADY_IN_PROGRESS: {
        status: 409,
        message: "Provider matching is already in progress for this booking.",
      },

      MAXIMUM_SEARCH_RADIUS_REACHED: {
        status: 409,
        message: "The maximum provider search radius has already been reached.",
      },

      INVALID_BOOKING_ID: {
        status: 400,
        message: "Please provide a valid booking ID.",
      },

      INVALID_CUSTOMER_ID: {
        status: 401,
        message: "Customer authentication information is invalid.",
      },
    };

    const knownError = errorResponses[errorCode];

    if (knownError) {
      return res.status(knownError.status).json({
        success: false,
        code: errorCode,
        message: knownError.message,
      });
    }

    // Unexpected server errors.
    console.error("Error in findProvidersForBooking:", error.message);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_MATCHING_FAILED",
      message: "Unable to start provider matching. Please try again later.",
    });
  }
};
