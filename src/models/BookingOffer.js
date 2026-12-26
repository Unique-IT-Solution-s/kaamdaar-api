import mongoose from "mongoose";

export const OFFER_ACCEPTANCE_WINDOW_MS = 60 * 1000;

export const OFFER_ACCEPTANCE_WINDOW_SECONDS =
  OFFER_ACCEPTANCE_WINDOW_MS / 1000;

const bookingOfferSchema = new mongoose.Schema(
  {
    booking_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      required: true,
      immutable: true,
    },

    provider_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    // -------------------------------------
    // B. PROGRESSIVE H3 SEARCH INFORMATION
    // -------------------------------------

    // Sequential matching round for this booking.
    // Example: 1, 2, 3, 4...

    search_round: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: "Search round must be a positive integer.",
      },
    },

    // Actual H3 ring used to discover this provider.
    // This is NOT a distance in kilometres.

    h3_k: {
      type: Number,
      required: true,
      min: 1,
      max: 20,
      validate: {
        validator: Number.isSafeInteger,
        message: "H3 K must be a positive integer.",
      },
    },

    // Actual Haversine distance from provider to booking.
    // Stored in meters.

    distance_meters: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isFinite,
        message: "Distance must be a valid number.",
      },
    },

    // Provider H3 index at the time the offer was created.
    // This is a snapshot for matching/debugging purposes.

    provider_h3_index: {
      type: String,
      required: true,
      trim: true,
    },

    // Provider GPS update time when the offer was created.

    provider_location_updated_at: {
      type: Date,
      required: true,
    },

    // -------------------------------------
    // C. OFFER STATUS
    // -------------------------------------

    offer_status: {
      type: String,
      enum: ["PENDING", "ACCEPTED", "REJECTED", "EXPIRED", "CANCELLED"],
      default: "PENDING",
      required: true,
    },

    // -------------------------------------
    // D. OFFER TIMING
    // -------------------------------------

    offered_at: {
      type: Date,
      default: Date.now,
      immutable: true,
      required: true,
    },

    expires_at: {
      type: Date,
      required: true,

      validate: {
        validator: function (expiresAt) {
          if (!(expiresAt instanceof Date)) return false;

          if (Number.isNaN(expiresAt.getTime())) return false;

          if (!(this.offered_at instanceof Date)) return false;

          return (
            expiresAt.getTime() ===
            this.offered_at.getTime() + OFFER_ACCEPTANCE_WINDOW_MS
          );
        },

        message: "Offer expiry must be exactly 60 seconds after offered_at.",
      },
    },

    responded_at: {
      type: Date,
      default: null,
    },

    // -------------------------------------
    // E. RESPONSE INFORMATION
    // -------------------------------------

    rejection_reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    cancellation_reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    // -------------------------------------
    // F. AUDIT INFORMATION
    // -------------------------------------

    created_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "booking_offers",
  },
);

// A provider must receive only one offer
// for the same booking, even across H3 rounds.

bookingOfferSchema.index(
  {
    booking_id: 1,
    provider_id: 1,
  },
  {
    unique: true,
    name: "unique_booking_provider_offer",
  },
);

// Find all offers belonging to a booking.

bookingOfferSchema.index({
  booking_id: 1,
  offer_status: 1,
});

// Find pending offers for a provider.

bookingOfferSchema.index({
  provider_id: 1,
  offer_status: 1,
  expires_at: 1,
});

bookingOfferSchema.index({
  provider_id : 1, 
  offer_status : 1, 
  offered_at : -1,
  _id : -1
})

// Find offers that have expired and need processing.

bookingOfferSchema.index({
  offer_status: 1,
  expires_at: 1,
});

// Find offers by booking and progressive search round.

bookingOfferSchema.index({
  booking_id: 1,
  search_round: 1,
});

// Find offers by booking and H3 ring.

bookingOfferSchema.index({
  booking_id: 1,
  h3_k: 1,
});

const BookingOffer =
  mongoose.models.BookingOffer ||
  mongoose.model("BookingOffer", bookingOfferSchema);

export default BookingOffer;
