import mongoose from "mongoose";
import { startProviderMatching } from "../../../services/matching/providerMatching.orchestrator.js";

export const findProvidersForBooking = async (req, res) => {
  try {
    if (req.user?.role !== "CUSTOMER") {
      return res.status(401).json({
        success: false,
        code: "CUSTOMER_ACCESS_REQUIRED",
        message: "Only customer can start finding provider",
      });
    }

    const customerId = req.user?.id;

    const { bookingId } = req.params;
    console.log("bookingId", bookingId);
    if (!bookingId || !mongoose.isValidObjectId(bookingId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_BOOKING_ID",
        message: "Please provider a valid booking id.",
      });
    }


    if (!mongoose.isValidObjectId(customerId)) {
      return res.status(400).json({
        success: false,
        code: "Invalid_CUSTOMER_ID",
        message: "customer authentication information is Invalid",
      });
    }

    // 3. SOCKET.IO VALIDATION
    // ========================

    const io = req.app.get("io");
    if (!io) {
      return res.status(503).json({
        success: false,
        code: "SOCKET_SERVICE_UNAVAILABLE",
        message:
          "Provider matching is temporarily unavailable, please try again later ",
      });
    }

    // 4. START PROVIDER MATCHING
    // =========================================

    // The orchestration service will:
    // - Validate booking ownership and status.
    // - Prevent duplicate matching requests.
    // - Start progressive H3 search.
    // - Create provider offers.
    // - Emit Socket.IO events.
    // - Handle offer expiry and next search rounds.
    // - Stop when a provider is assigned or search completes.

    const result = await startProviderMatching({
      bookingId,
      customerId,
      io,
    });

    return res.status(202).json({
      success: true,
      code: "PROVIDER_SEARCH_STARTED",
      message: "Provider search has been started successfully.",
      data: result,
    });
  } catch (error) {
    console.log("Error in finding provider for booking", error.message);

    // :: : EXPECTED BUSINESS ERROR HANDLING
    // ===================================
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
        message: "Booking location is invalid.",
      },

      INVALID_BOOKING_H3_INDEX: {
        status: 422,
        message: "Booking location indexing information is invalid.",
      },

      MATCHING_ALREADY_IN_PROGRESS: {
        status: 409,
        message: "Provider matching is already in progress for this booking.",
      },
    };

    const knownError = errorResponses[error.message];

    if (knownError) {
      return res.status(knownError.status).json({
        success: false,
        code: error.message,
        message: knownError.message,
      });
    }

    return res.status(500).json({
      success: false,
      code: "PROVIDER_MATCHING_FAILED",
      message: "You are unable to find the provider. please try again later",
    });
  }
};
