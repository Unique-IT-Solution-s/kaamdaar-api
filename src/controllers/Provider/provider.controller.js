import mongoose from "mongoose";
import User from "../../models/User.js";
import UserSession from "../../models/UserSession.js";
import ProviderProfile from "../../models/ProviderProfile.js";
import Booking from "../../models/Booking.js";
import BookingOffer from "../../models/BookingOffer.js";
import { ErrorResponse, SuccessResponse } from "../../utils/apiResponse.js";

export const getMyProviderProfile = async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId || !mongoose.isObjectIdOrHexString(userId)) {
      return res.status(401).json({
        success: false,
        code: "AUTHENTICATION_REQUIRED",
        message: "Authentication required.",
      });
    }

    const provider = await ProviderProfile.findOne({
      userId,
    })
      .populate("service_ids")
      .populate("sub_service_ids")
      .populate("service_areas.city_id")
      .populate("service_areas.pincode_ids")
      .lean();

    if (!provider) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    // ----------------------------------------------
    // STEP 3: Sanitize KYC documents

    const safeKycDocuments = Array.isArray(provider.kyc?.documents)
      ? provider.kyc.documents.map((document) => ({
          _id: document._id,
          document_type: document.document_type,
          original_filename: document.original_filename,
          document_url: document.document_url,
          mime_type: document.mime_type,
          size_bytes: document.size_bytes,
          status: document.status,
          submitted_at: document.submitted_at,
          reviewed_at: document.reviewed_at,
          rejection_reason: document.rejection_reason,
        }))
      : [];

    // ----------------------------------------------
    // STEP 4: Remove private provider information

    const {
      current_location,
      location_updated_at,
      current_h3_index,
      active_booking_id,
      ...safeProvider
    } = provider;

    // ---------------------------------
    // STEP 5: Prepare safe KYC response

    const safeProviderProfile = {
      ...safeProvider,

      kyc: provider.kyc
        ? {
            status: provider.kyc.status,
            documents: safeKycDocuments,
          }
        : {
            status: "NOT_SUBMITTED",
            documents: [],
          },
    };

    return res.status(200).json({
      success: true,
      code: "PROVIDER_PROFILE_FETCHED",
      message: "Provider profile fetched successfully.",
      data: safeProviderProfile,
    });
  } catch (error) {
    console.error("Get My Provider Profile Error:", error);

    return res.status(500).json({
      success: false,
      code: "INTERNAL_SERVER_ERROR",
      message: "Unable to fetch provider profile.",
    });
  }
};

export const logoutProvider = async (req, res) => {
  const mongoSession = await mongoose.startSession();

  try {
    const userId = req.user?.id;
    const sessionId = req.user?.sessionId;
    if (
      !userId ||
      !mongoose.isObjectIdOrHexString(userId) ||
      !sessionId ||
      !mongoose.isObjectIdOrHexString(sessionId)
    ) {
      return res.status(401).json({
        success: false,
        code: "INVALID_AUTH_SESSION",
        message: "Invalid provider authentication session.",
      });
    }

    const now = new Date();
    let result = null;

    // ----------------------------------------------
    // STEP 2: Execute logout in a transaction
    // ----------------------------------------------

    await mongoSession.withTransaction(async () => {
      result = null;

      // 2.1 Verify provider profile exists
      const providerProfile = await ProviderProfile.findOne({
        userId,
      })
        .select("_id userId active_booking_id is_online")
        .session(mongoSession)
        .lean();

      if (!providerProfile) {
        result = {
          type: "PROFILE_NOT_FOUND",
        };
        return;
      }

      // 2.2 Check ongoing bookings before logout
      const activeBooking = await Booking.findOne({
        provider_id: userId,
        booking_status: {
          $in: ["CONFIRMED", "IN_PROGRESS"],
        },
      })
        .select("_id booking_number booking_status")
        .session(mongoSession)
        .lean();

      if (activeBooking) {
        result = {
          type: "ACTIVE_BOOKING_EXISTS",
          booking: activeBooking,
        };
        return;
      }

      // 2.3 Revoke only the current authenticated session
      const revokedSession = await UserSession.findOneAndUpdate(
        {
          _id: sessionId,
          user_id: userId,
          revoked_at: null,
          expires_at: { $gt: now },
        },
        {
          $set: {
            revoked_at: now,
            revoke_reason: "LOGOUT",
            is_online: false,
            last_active: now,
          },
        },
        {
          returnDocument: "after",
          session: mongoSession,
        },
      ).select("_id");

      if (!revokedSession) {
        result = {
          type: "SESSION_NOT_ACTIVE",
        };
        return;
      }

      // 2.4 Check whether another active session exists
      const otherActiveSession = await UserSession.exists({
        user_id: userId,
        _id: { $ne: sessionId },
        revoked_at: null,
        expires_at: { $gt: now },
      }).session(mongoSession);

      let providerAvailabilityUpdated = false;

      // 2.5 Set provider offline only when no other
      // active session exists.
      if (!otherActiveSession) {
        const availabilityUpdate = await ProviderProfile.updateOne(
          {
            _id: providerProfile._id,
            userId,
          },
          {
            $set: {
              is_online: false,
              is_accepting_bookings: false,
            },
          },
          {
            session: mongoSession,
          },
        );

        if (availabilityUpdate.matchedCount !== 1) {
          throw new Error(
            "Unable to update provider availability during logout.",
          );
        }

        providerAvailabilityUpdated = true;
      }

      result = {
        type: "SUCCESS",
        otherActiveSession: Boolean(otherActiveSession),
        providerAvailabilityUpdated,
      };
    });

    // ----------------------------------------------
    // STEP 3: Handle transaction result
    // ----------------------------------------------

    if (result?.type === "PROFILE_NOT_FOUND") {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    if (result?.type === "ACTIVE_BOOKING_EXISTS") {
      return res.status(409).json({
        success: false,
        code: "ACTIVE_BOOKING_EXISTS",
        message:
          "You cannot log out while you have an ongoing booking. Please complete your booking first.",
        data: {
          logout_allowed: false,
          active_booking_id: result.booking._id,
          booking_number: result.booking.booking_number,
          booking_status: result.booking.booking_status,
        },
      });
    }

    if (result?.type === "SESSION_NOT_ACTIVE") {
      return res.status(401).json({
        success: false,
        code: "SESSION_NOT_ACTIVE",
        message: "Session is already expired or revoked.",
      });
    }

    if (result?.type !== "SUCCESS") {
      throw new Error("Unexpected logout transaction result.");
    }

    // Disconnect only sockets belonging to the logged-out session.
    const io = req.app.get("io");
    if (io) {
      io.in(`session : ${sessionId}`).disconnectSockets(true);
    }

    return res.status(200).json({
      success: true,
      code: "PROVIDER_LOGOUT_SUCCESS",
      message: "Provider logged out successfully.",
      data: {
        session_revoked: true,
        session_disconnected: Boolean(io),
        other_active_session: result.otherActiveSession,
        provider_availability_updated: result.providerAvailabilityUpdated,
        logout_allowed: true,
      },
    });
  } catch (error) {
    console.error("Provider Logout Error:", error);

    return res.status(500).json({
      success: false,
      code: "INTERNAL_SERVER_ERROR",
      message: "Something went wrong during provider logout.",
    });
  } finally {
    await mongoSession.endSession();
  }
};

// HELPERS
// ===============

const toRupees = (paise = 0) => {
  return Number((Number(paise || 0) / 100).toFixed(2));
};

// Get today's date range in IST
const getTodayISTRange = () => {
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000;

  const istNow = new Date(now.getTime() + istOffset);

  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const date = istNow.getUTCDate();

  const start = new Date(Date.UTC(year, month, date) - istOffset);

  const end = new Date(Date.UTC(year, month, date + 1) - istOffset);

  return { start, end };
};

// Format booking for dashboard
const serializeBooking = (booking) => {
  const customer = booking.customer_id || {};
  const address = booking.address_snapshot || {};
  const service = booking.service_snapshot || {};
  const subService = booking.sub_service_snapshot || {};
  const pricing = booking.pricing || {};

  return {
    bookingId: String(booking._id),
    bookingNumber: booking.booking_number,

    customer: {
      id: customer._id ? String(customer._id) : null,
      name: customer.name || "Customer",
      mobile: customer.mobile || "",
    },

    service: {
      name: service.service_name || "",
      category: service.category_name || "",
      subService: subService.subservice_name || "",
      durationMinutes:
        subService.estimated_duration_minutes ||
        service.estimated_duration_minutes ||
        0,
    },

    address: {
      addressLine1: address.address_line1 || "",
      addressLine2: address.address_line2 || "",
      landmark: address.landmark || "",
      city: address.city || "",
      state: address.state || "",
      postalCode: address.postal_code || "",
      latitude: address.latitude ?? null,
      longitude: address.longitude ?? null,

      fullAddress: [
        address.address_line1,
        address.address_line2,
        address.landmark,
        address.city,
        address.state,
        address.postal_code,
      ]
        .filter(Boolean)
        .join(", "),
    },

    bookingType: booking.booking_type,
    scheduledAt: booking.scheduled_at || null,
    status: booking.booking_status,

    amount: toRupees(pricing.total_amount),
    providerEarning: toRupees(pricing.provider_earning),
  };
};

export const getProviderDashboard = async (req, res) => {
  try {
    const providerId = req.user?.userId;
    if (!mongoose.isObjectIdOrHexString(providerId)) {
      return new ErrorResponse({
        statusCode: 401,
        code: "INVALID_PROVIDER",
        message: "Invalid provider authentication.",
      }).send(res);
    }

    const providerObjectId = new mongoose.Types.ObjectId(providerId);

    // STEP 2: Verify provider and profile
    const [user, profile] = await Promise.all([
      User.findOne({
        _id: providerObjectId,
        user_type: "PROVIDER",
      })
        .select("name mobile profile_image account_status user_type")
        .lean(),

      ProviderProfile.findOne({
        userId: providerObjectId,
      })
        .populate("service_areas.city_id", "city_name")
        .lean(),
    ]);

    if (!user) {
      return new ErrorResponse({
        statusCode: 404,
        code: "PROVIDER_NOT_FOUND",
        message: "Provider account not found.",
      }).send(res);
    }

    if (user.account_status !== "ACTIVE") {
      return new ErrorResponse({
        statusCode: 403,
        code: "PROVIDER_ACCOUNT_INACTIVE",
        message: "Your provider account is not active.",
      }).send(res);
    }

    if (!profile) {
      return new ErrorResponse({
        statusCode: 404,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      }).send(res);
    }

    // STEP 3: Today's booking date range
    const { start, end } = getTodayISTRange();

    // Scheduled jobs: appointment date is today.
    // Instant jobs: confirmed date is today.
    // Completed jobs: completion date is today.
    const todayBookingFilter = {
      provider_id: providerObjectId,
      $or: [
        {
          booking_type: "SCHEDULED",
          scheduled_at: { $gte: start, $lt: end },
          booking_status: {
            $in: ["CONFIRMED", "IN_PROGRESS", "COMPLETED"],
          },
        },
        {
          booking_type: "INSTANT",
          confirmed_at: { $gte: start, $lt: end },
          booking_status: {
            $in: ["CONFIRMED", "IN_PROGRESS"],
          },
        },
        {
          booking_status: "COMPLETED",
          completed_at: { $gte: start, $lt: end },
        },
      ],
    };

    // STEP 4: Fetch dashboard data in parallel
    const [todayStats, pendingOffers, ongoingBookings] = await Promise.all([
      // Today's jobs and completed/paid earnings
      Booking.aggregate([
        {
          $match: todayBookingFilter,
        },
        {
          $group: {
            _id: null,

            jobs: { $sum: 1 },

            earningsPaise: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      {
                        $eq: ["$booking_status", "COMPLETED"],
                      },
                      {
                        $eq: ["$payment_status", "PAID"],
                      },
                    ],
                  },
                  {
                    $ifNull: ["$pricing.provider_earning", 0],
                  },
                  0,
                ],
              },
            },
          },
        },
      ]),

      // Unexpired booking offers
      BookingOffer.find({
        provider_id: providerObjectId,
        offer_status: "PENDING",
        expires_at: { $gt: new Date() },
      })
        .sort({ offered_at: -1 })
        .limit(5)
        .populate({
          path: "booking_id",
          select:
            "booking_number provider_id service_snapshot sub_service_snapshot address_snapshot scheduled_at booking_type booking_status pricing customer_id",
          populate: {
            path: "customer_id",
            select: "name mobile",
          },
        })
        .lean(),

      // Provider's ongoing jobs
      Booking.find({
        provider_id: providerObjectId,
        booking_status: {
          $in: ["CONFIRMED", "IN_PROGRESS"],
        },
      })
        .sort({ scheduled_at: 1, confirmed_at: 1 })
        .limit(5)
        .populate("customer_id", "name mobile")
        .lean(),
    ]);

    // STEP 5: Calculate today's statistics
    const stats = todayStats[0] || {
      jobs: 0,
      earningsPaise: 0,
    };

    // STEP 6: Prepare valid pending requests
    // A pending offer is displayed only if its booking
    // is still searching and has not been assigned.
    const requests = pendingOffers
      .filter((offer) => {
        const booking = offer.booking_id;

        return (
          booking &&
          booking.booking_status === "SEARCHING_PROVIDER" &&
          !booking.provider_id
        );
      })
      .map((offer) => ({
        offerId: String(offer._id),

        distanceKm: Number(
          (Number(offer.distance_meters || 0) / 1000).toFixed(2),
        ),

        offeredAt: offer.offered_at,
        expiresAt: offer.expires_at,

        ...serializeBooking(offer.booking_id),

        requestStatus: offer.offer_status,
      }));

    // STEP 7: Prepare ongoing jobs
    const ongoingJobs = ongoingBookings.map(serializeBooking);

    // STEP 8: Prepare provider service areas
    const serviceAreas = (profile.service_areas || []).map((area) => ({
      cityId: area.city_id?._id ? String(area.city_id._id) : null,

      cityName: area.city_id?.city_name || "",

      pincodeIds: (area.pincode_ids || []).map((id) => String(id)),
    }));

    // STEP 9: Prepare final dashboard response
    return new SuccessResponse({
      statusCode: 200,
      code: "PROVIDER_DASHBOARD_FETCHED",
      message: "Provider dashboard fetched successfully.",

      data: {
        provider: {
          id: String(profile._id),
          userId: String(user._id),

          name: profile.display_name || user.name || "Provider",

          mobile: user.mobile,
          profileImage: user.profile_image?.url || null,

          providerType: profile.provider_type,

          approvalStatus: profile.approval?.status || "PENDING",

          kycStatus: profile.kyc?.status || "NOT_SUBMITTED",

          serviceAreas: (profile.service_areas || []).map((serviceArea) => ({
            cityId: serviceArea.city_id?._id
              ? String(serviceArea.city_id._id)
              : String(serviceArea.city_id),

            cityName: serviceArea.city_id?.city_name || "",

            pincodeIds: (serviceArea.pincode_ids || []).map((id) => String(id)),
          })),
        },

        availability: {
          isOnline: Boolean(profile.is_online),

          isAcceptingBookings: Boolean(profile.is_accepting_bookings),
        },

        today: {
          date: start,
          jobs: stats.jobs || 0,

          earnings: toRupees(stats.earningsPaise || 0),

          currency: "INR",
        },

        rating: {
          average: Number(profile.rating?.average || 0),

          totalReviews: Number(profile.rating?.total_reviews || 0),
        },

        wallet: {
          currency: profile.wallet?.currency || "INR",

          availableBalance: toRupees(profile.wallet?.available_balance_paise),

          pendingBalance: toRupees(profile.wallet?.pending_balance_paise),

          lifetimeEarnings: toRupees(profile.wallet?.lifetime_earnings_paise),

          totalWithdrawn: toRupees(profile.wallet?.total_withdrawn_paise),

          status: profile.wallet?.wallet_status || "ACTIVE",
        },

        newRequests: requests,

        ongoingJobs,
      },
    }).send(res);
  } catch (error) {
    console.error("Get provider dashboard error:", error);

    return new ErrorResponse({
      statusCode: 500,
      code: "PROVIDER_DASHBOARD_ERROR",
      message: "Unable to load provider dashboard.",
    }).send(res);
  }
};

export const getProviderBookings = async (req, res) => {
  try {
    const providerId = req.user?.userId;
    if (!mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "INVALID_PROVIDER",
        message: "Invalid provider account.",
      });
    }

    const tab = String(req.query.tab || "ONGOING").toUpperCase();
    const statusMap = {
      ONGOING: ["CONFIRMED", "IN_PROGRESS"],
      COMPLETED: ["COMPLETED"],
    };
    if (!statusMap[tab]) {
      return res.status(400).json({
        success: false,
        code: "INVALID_BOOKING_TAB",
        message: "Tab must be ONGOING or COMPLETED.",
      });
    }

    // 3. Validate pagination
    const parsePaginationValue = (value, defaultValue, maxValue) => {
      if (value === undefined) return defaultValue;

      if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
        return null;
      }

      const parsed = Number(value);

      if (!Number.isSafeInteger(parsed)) return null;

      return Math.min(parsed, maxValue);
    };

    const page = parsePaginationValue(req.query.page, 1, 1000000);
    const limit = parsePaginationValue(req.query.limit, 10, 50);

    if (page === null || limit === null) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION",
        message: "Page and limit must be positive integers.",
      });
    }

    const skip = (page - 1) * limit;

    if (!Number.isSafeInteger(skip)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PAGINATION",
        message: "Requested page is too large.",
      });
    }

    // 4. Build provider-specific filter
    const filter = {
      provider_id: new mongoose.Types.ObjectId(providerId),
      booking_status: { $in: statusMap[tab] },
    };

    // :: :. Tab-specific sorting
    const sort =
      tab === "COMPLETED"
        ? { completed_at: -1, _id: -1 }
        : { scheduled_at: 1, created_at: -1, _id: -1 };

    // :: :. Fetch bookings and count in parallel
    const [bookings, totalRecords] = await Promise.all([
      Booking.find(filter)
        .select(
          [
            "booking_number",
            "customer_id",
            "service_snapshot",
            "sub_service_snapshot",
            "address_snapshot",
            "booking_type",
            "scheduled_at",
            "booking_status",
            "pricing.total_amount",
            "pricing.provider_earning",
            "created_at",
            "confirmed_at",
            "started_at",
            "completed_at",
          ].join(" "),
        )
        .populate({
          path: "customer_id",
          select: "name mobile",
        })
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),

      Booking.countDocuments(filter),
    ]);

    // 7. Format response
    const formattedBookings = bookings.map((booking) => {
      const customer = booking.customer_id || {};
      const address = booking.address_snapshot || {};
      const service = booking.service_snapshot || {};
      const subService = booking.sub_service_snapshot || {};
      const pricing = booking.pricing || {};

      return {
        bookingId: String(booking._id),
        bookingNumber: booking.booking_number,

        customer: {
          id: customer._id ? String(customer._id) : null,
          name: customer.name || "Customer",
          mobile: customer.mobile || "",
        },

        service: {
          name: service.service_name || "",
          category: service.category_name || "",
          subServiceName: subService.subservice_name || "",
          durationMinutes:
            subService.estimated_duration_minutes ||
            service.estimated_duration_minutes ||
            0,
        },

        address: {
          addressLine1: address.address_line1 || "",
          addressLine2: address.address_line2 || "",
          landmark: address.landmark || "",
          city: address.city || "",
          state: address.state || "",
          country: address.country || "",
          postalCode: address.postal_code || "",
          latitude: address.latitude ?? null,
          longitude: address.longitude ?? null,

          fullAddress: [
            address.address_line1,
            address.address_line2,
            address.landmark,
            address.city,
            address.state,
            address.country,
            address.postal_code,
          ]
            .filter(Boolean)
            .join(", "),
        },

        bookingType: booking.booking_type,
        scheduledAt: booking.scheduled_at || null,
        status: booking.booking_status,

        amount: toRupees(pricing.total_amount),
        providerEarning: toRupees(pricing.provider_earning),

        timestamps: {
          createdAt: booking.created_at || null,
          confirmedAt: booking.confirmed_at || null,
          startedAt: booking.started_at || null,
          completedAt: booking.completed_at || null,
        },
      };
    });

    const totalPages = Math.ceil(totalRecords / limit);

    return res.status(200).json({
      success: true,
      message: "Provider bookings fetched successfully.",
      data: {
        tab,
        bookings: formattedBookings,
        pagination: {
          currentPage: page,
          limit,
          totalRecords,
          totalPages,
          hasNextPage: page < totalPages,
          hasPreviousPage: page > 1,
        },
      },
    });
  } catch (error) {
    console.error("Get provider bookings error:", error.message);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_BOOKINGS_ERROR",
      message: "Unable to fetch provider bookings.",
    });
  }
};

// ==========================================
// GET PROVIDER BOOKING DETAILS
// GET /api/v1/provider/bookings/:bookingId
// ==========================================

export const getProviderBookingDetails = async (req, res) => {
  try {
    const providerId = req.user?.userId;
    if (!mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "INVALID_PROVIDER",
        message: "Invalid provider account.",
      });
    }

    const { bookingId } = req.params;
    if (!mongoose.isValidObjectId(bookingId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_BOOKING_ID",
        message: "Invalid booking ID.",
      });
    }

    // :: :: Fetch only this provider's assigned booking
    const booking = await Booking.findOne({
      _id: bookingId,
      provider_id: new mongoose.Types.ObjectId(providerId),
    })
      .select(
        [
          "booking_number",
          "customer_id",
          "service_snapshot",
          "sub_service_snapshot",
          "address_snapshot",
          "booking_type",
          "scheduled_at",
          "timezone",
          "booking_status",
          "pricing",
          "payment_status",
          "special_instructions",
          "created_at",
          "updated_at",
          "confirmed_at",
          "started_at",
          "completed_at",
          "cancelled_at",
        ].join(" "),
      )
      .populate({
        path: "customer_id",
        select: "name mobile profile_image",
      })
      .lean();

    if (!booking) {
      return res.status(404).json({
        success: false,
        code: "BOOKING_NOT_FOUND",
        message: "Booking not found for this provider.",
      });
    }

    // STEP :: :: Prepare booking data
    const customer = booking.customer_id || {};
    const address = booking.address_snapshot || {};
    const service = booking.service_snapshot || {};
    const subService = booking.sub_service_snapshot || {};
    const pricing = booking.pricing || {};

    const fullAddress = [
      address.address_line1,
      address.address_line2,
      address.landmark,
      address.city,
      address.state,
      address.country,
      address.postal_code,
    ]
      .filter(Boolean)
      .join(", ");

    // STEP :: :: Format response
    const bookingDetails = {
      bookingId: String(booking._id),
      bookingNumber: booking.booking_number,

      customer: {
        id: customer._id ? String(customer._id) : null,
        name: customer.name || address.recipient_name || "Customer",
        mobile: customer.mobile || address.recipient_mobile || "",
        profileImage: customer.profile_image?.url || null,
      },

      service: {
        category: service.category_name || "",
        name: service.service_name || "",
        subServiceName: subService.subservice_name || "",
        durationMinutes:
          subService.estimated_duration_minutes ||
          service.estimated_duration_minutes ||
          0,
      },

      address: {
        label: address.label || "",
        recipientName: address.recipient_name || "",
        recipientMobile: address.recipient_mobile || "",
        addressLine1: address.address_line1 || "",
        addressLine2: address.address_line2 || "",
        landmark: address.landmark || "",
        city: address.city || "",
        state: address.state || "",
        country: address.country || "",
        postalCode: address.postal_code || "",
        latitude: address.latitude ?? null,
        longitude: address.longitude ?? null,
        fullAddress,
      },

      bookingType: booking.booking_type,
      scheduledAt: booking.scheduled_at || null,
      timezone: booking.timezone || null,
      status: booking.booking_status,

      payment: {
        status: booking.payment_status || "PENDING",
      },

      instructions: booking.special_instructions || "",

      pricing: {
        servicePrice: toRupees(pricing.service_price),
        totalAmount: toRupees(pricing.total_amount),
        providerEarning: toRupees(pricing.provider_earning),
        currency: pricing.currency || "INR",
      },

      timestamps: {
        createdAt: booking.created_at || null,
        updatedAt: booking.updated_at || null,
        confirmedAt: booking.confirmed_at || null,
        startedAt: booking.started_at || null,
        completedAt: booking.completed_at || null,
        cancelledAt: booking.cancelled_at || null,
      },
    };

    return res.status(200).json({
      success: true,
      message: "Provider booking details fetched successfully.",
      data: bookingDetails,
    });
  } catch (error) {
    console.error("Get Provider Booking Details Error :", error.message);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_BOOKING_DETAILS_ERROR",
      message: "Unable to fetch booking details.",
    });
  }
};
