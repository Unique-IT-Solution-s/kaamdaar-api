import mongoose from "mongoose";
import Booking from "../../models/Booking.js";
import BookingOffer from "../../models/BookingOffer.js";

export const getProviderBookingOffers = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        messahe: "A Valid provider authentication is required.",
      });
    }

    const { page = "1", limit = "10" } = req.query;
    const pageNumber = Number(page);
    const limitNumber = Number(limit);

    if (
      !Number.isSafeInteger(pageNumber) ||
      pageNumber < 1 ||
      !Number.isSafeInteger(limitNumber) ||
      limitNumber < 1 ||
      limitNumber > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Page must be positive and limit must be between 1 and 100.",
      });
    }

    const skip = (pageNumber - 1) * limitNumber;
    const now = new Date();

    // ::: Find bookings that are still available for assignment
    const eligibleBookings = await Booking.find({
      booking_status: "SEARCHING_PROVIDER",
      provider_id: null,
    })
      .select("_id")
      .lean();
console.log("booking", eligibleBookings);
    const eligibleBookingIds = eligibleBookings.map((booking) => booking._id);

    if (eligibleBookings.length === 0) {
      return res.status(200).json({
        success: true,
        message: "No pending ooking offers found",
        data: [],
        pagination: {
          total: 0,
          page: pageNumber,
          limit: limitNumber,
          total_pages: 0,
        },
      });
    }

    // ::: Build provider-specific offer filter
    const offerFilter = {
      provider_id: new mongoose.Types.ObjectId(providerId),
      booking_id: { $in: eligibleBookingIds },
      offer_status: "PENDING",
      expires_at: { $gt: now },
    };

    // ::: FETCH offers and total count
    const [offers, totalOffers] = await Promise.all([
      BookingOffer.find(offerFilter)
        .populate({
          path: "booking_id",
          select: [
            "booking_number",
            "service_snapshot",
            "sub_service_snapshot",
            "booking_type",
            "scheduled_at",
            "timezone",
            "pricing.total_amount",
            "pricing.currency",
          ].join(" "),
        })
        .sort({ offered_at: -1, _id: -1 })
        .skip(skip)
        .limit(limitNumber)
        .lean(),

      BookingOffer.countDocuments(offerFilter),
    ]);

    // STEP ::: Remove any offer whose booking is unavailable
    // This is an additional safeguard if a booking changes
    // between the eligible-booking query and offer retrieval.

    const validOffers = offers.filter((offer) => offer.booking_id !== null);

    const formattedOffers = validOffers.map((offer) => {
      const booking = offer.booking_id;

      return {
        offer_id: offer._id,
        booking_id: booking._id,
        booking_number: booking.booking_number,

        service_name: booking.service_snapshot?.service_name ?? null,
        subrvice_name: booking.sub_service_snapshot?.subservice_name ?? null,

        distance_km: Number((offer.disance_meters / 1000).toFixed(2)),

        booking_type: booking.booking_type,
        scheduled_at: booking.scheduled_at,
        timezone: booking.timezone,

        estimated_amount: booking.pricing?.total_amount ?? null,
        currency: booking.pricing?.currency ?? "INR",

        offer_round: offer.offer_round,
        search_radius_meters: offer.search_radius_meters,

        offered_at: offer.offered_at,
        expires_at: offer.expires_at,
      };
    });

    return res.status(200).json({
      success: true,
      message: "Booking offers fetched successfully.",
      data: formattedOffers,
      pagination: {
        total: totalOffers,
        page: pageNumber,
        limit: limitNumber,
        total_pages: Math.ceil(totalOffers / limitNumber),
      },
    });
  } catch (error) {
    console.error("Get provider booking offers error:", error);

    return res.status(500).json({
      success: false,
      code: "PROVIDER_BOOKING_OFFERS_FETCH_FAILED",
      message: "Unable to fetch provider booking offers.",
    });
  }
};
