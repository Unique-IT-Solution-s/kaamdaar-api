import mongoose from "mongoose";

/* ============================
   1. BOOKING ADDRESS SNAPSHOT */

const bookingAddressSchema = new mongoose.Schema(
  {
    label: {
      type: String,
      enum: ["HOME", "OFFICE", "OTHER"],
      required: true,
    },

    recipient_name: {
      type: String,
      trim: true,
      maxlength: 150,
      default: null,
    },

    recipient_mobile: {
      type: String,
      trim: true,
      default: null,
    },

    address_line1: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },

    address_line2: {
      type: String,
      trim: true,
      maxlength: 150,
      default: null,
    },

    landmark: {
      type: String,
      trim: true,
      maxlength: 100,
      default: null,
    },

    city_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "City",
      required: true,
    },

    pincode_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Pincode",
      required: true,
    },

    city: {
      type: String,
      required: true,
      trim: true,
    },

    state_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "State",
      required: true,
    },

    state: {
      type: String,
      required: true,
      trim: true,
    },

    country_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Country",
      required: true,
    },

    country: {
      type: String,
      required: true,
      trim: true,
    },

    postal_code: {
      type: String,
      required: true,
      trim: true,
      match: /^[1-9][0-9]{5}$/,
    },

    post_office: {
      type: String,
      required: true,
      trim: true,
    },

    latitude: {
      type: Number,
      min: -90,
      max: 90,
      required: true,
    },

    longitude: {
      type: Number,
      min: -180,
      max: 180,
      required: true,
    },

    h3_index: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { _id: false },
);

/* ===============================
   2. BOOKING PRICING SNAPSHOT  */

const bookingPricingSchema = new mongoose.Schema(
  {
    service_price: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: "Service price must be an integer in paise.",
      },
    },

    currency: {
      type: String,
      enum: ["INR"],
      default: "INR",
      required: true,
    },

    commission_percentage: {
      type: Number,
      required: true,
      min: 0,
      max: 100,
      default: 10,
    },

    commission_amount: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: "Commission amount must be an integer in paise.",
      },
    },

    provider_earning: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: "Provider earning must be an integer in paise.",
      },
    },

    total_amount: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: "Total amount must be an integer in paise.",
      },
    },

    pricing_type: {
      type: String,
      enum: ["PER_UNIT", "PER_HOUR", "PER_TASK"],
      required: true,
    },

    quantity: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: "Quantity must be a positive integer.",
      },
    },

    unit_price: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: "Unit price must be an integer in paise.",
      },
    },

    subtotal: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isSafeInteger,
        message: "Subtotal must be an integer in paise.",
      },
    },
  },
  { _id: false },
);

/* ===============================
   3. PROVIDER ASSIGNMENT HISTORY */

const assignmentHistorySchema = new mongoose.Schema(
  {
    provider_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // Link this event to the offer that caused it.
    offer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BookingOffer",
      default: null,
    },

    action: {
      type: String,
      enum: ["ASSIGNED", "ACCEPTED", "CANCELLED", "REASSIGNED"],
      required: true,
    },

    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    action_at: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
);

/* ================================
   BOOKING PROVIDER MATCHING STATE
================================ */

const bookingMatchingSchema = new mongoose.Schema(
  {
    // Unique identifier for one matching attempt.
    search_id: {
      type: String,
      trim: true,
      default: null,
    },

    // Persistent matching process state.
    status: {
      type: String,
      enum: ["IDLE", "RUNNING", "ASSIGNED", "COMPLETED", "FAILED", "CANCELLED"],
      default: "IDLE",
      required: true,
    },

    // Current progressive H3 search ring.
    current_h3_k: {
      type: Number,
      min: 0,
      default: 0,
    },

    // Maximum H3 K calculated for the 5 km search.
    max_search_k: {
      type: Number,
      min: 0,
      default: 0,
    },

    // Next scheduled matching round.
    next_round_at: {
      type: Date,
      default: null,
    },

    // Matching process timestamps.
    started_at: {
      type: Date,
      default: null,
    },

    completed_at: {
      type: Date,
      default: null,
    },

    // Diagnostic information if matching fails.
    failure_reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
  },
  {
    _id: false,
  },
);

/* ==========================
   4. BOOKING STATUS HISTORY */

const bookingStatusHistorySchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: [
        "SEARCHING_PROVIDER",
        "CONFIRMED",
        "IN_PROGRESS",
        "COMPLETED",
        "CANCELLED",
        "NO_PROVIDER_FOUND",
      ],
      required: true,
    },

    changed_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    changed_by_role: {
      type: String,
      enum: ["CUSTOMER", "PROVIDER", "ADMIN", "SYSTEM"],
      required: true,
    },

    note: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    changed_at: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false },
);

/* ========================
   5. BOOKING CANCELLATION */

const cancellationSchema = new mongoose.Schema(
  {
    cancelled_by: {
      type: String,
      enum: ["CUSTOMER", "PROVIDER", "ADMIN"],
      default: null,
    },

    cancelled_by_user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    cancellation_reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },

    cancellation_note: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },

    cancellation_fee: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isSafeInteger,
        message: "Cancellation fee must be an integer in paise.",
      },
    },

    cancelled_at: {
      type: Date,
      default: null,
    },
  },
  { _id: false },
);

/* ======================
   BOOKING RESCHEDULING  */

const rescheduleHistorySchema = new mongoose.Schema(
  {
    previous_scheduled_at: {
      type: Date,
      required: true,
    },

    new_scheduled_at: {
      type: Date,
      required: true,
    },

    rescheduled_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    rescheduled_at: {
      type: Date,
      default: Date.now,
    },

    reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
  },
  {
    _id: false,
  },
);

/* =======================
   6. BOOKING MAIN SCHEMA  */

const bookingSchema = new mongoose.Schema(
  {
    // -------------------------------------
    // A. BOOKING IDENTIFICATION

    booking_number: {
      type: String,
      required: true,
      trim: true,
    },

    // -------------------------------------
    // B. CUSTOMER AND PROVIDER

    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    provider_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // -------------------------------------
    // C. CATEGORY AND SERVICE

    category_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
      required: true,
    },

    service_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Service",
      required: true,
    },

    sub_service_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubService",
      required: true,
    },

    service_snapshot: {
      service_name: {
        type: String,
        required: true,
        trim: true,
      },

      category_name: {
        type: String,
        required: true,
        trim: true,
      },

      estimated_duration_minutes: {
        type: Number,
        required: true,
        min: 1,
      },
    },

    sub_service_snapshot: {
      subservice_name: {
        type: String,
        required: true,
        trim: true,
      },

      estimated_duration_minutes: {
        type: Number,
        required: true,
        min: 1,
      },
    },

    // -------------------------------------
    // D. SERVICE ADDRESS

    address_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerAddress",
      default: null,
    },

    address_snapshot: {
      type: bookingAddressSchema,
      required: true,
    },

    // -------------------------------------
    // E. BOOKING SCHEDULE

    booking_type: {
      type: String,
      enum: ["INSTANT", "SCHEDULED"],
      required: true,
    },

    scheduled_at: {
      type: Date,
      default: null,
      validate: {
        validator: function (value) {
          if (this.booking_type === "INSTANT") {
            return value === null || value === undefined;
          }

          return value instanceof Date && !Number.isNaN(value.getTime());
        },
        message: "scheduled_at is required for scheduled bookings.",
      },
    },

    timezone: {
      type: String,
      default: "Asia/Kolkata",
    },

    // -------------------------------------
    // F. BOOKING STATUS

    booking_status: {
      type: String,
      enum: [
        "SEARCHING_PROVIDER",
        "CONFIRMED",
        "IN_PROGRESS",
        "COMPLETED",
        "CANCELLED",
        "NO_PROVIDER_FOUND",
      ],
      default: "SEARCHING_PROVIDER",
      required: true,
    },

    // -------------------------------------
    // G. PROVIDER MATCHING STATE

    matching: {
      type: bookingMatchingSchema,
      default: () => ({}),
    },

    // -------------------------------------
    // H. PRICING SNAPSHOT

    pricing: {
      type: bookingPricingSchema,
      required: true,
    },

    // -------------------------------------
    // H. PAYMENT TRACKING

    payment_status: {
      type: String,
      enum: [
        "PENDING",
        "PROCESSING",
        "PAID",
        "FAILED",
        "REFUNDED",
        "PARTIALLY_REFUNDED",
      ],
      default: "PENDING",
    },

    payment_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
    },

    // -------------------------------------
    // I. BOOKING INSTRUCTIONS

    special_instructions: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },

    // -------------------------------------
    // J. PROVIDER ASSIGNMENT HISTORY

    assignment_history: {
      type: [assignmentHistorySchema],
      default: [],
    },

    // -------------------------------------
    // K. BOOKING STATUS HISTORY

    status_history: {
      type: [bookingStatusHistorySchema],
      default: [],
    },

    // -------------------------------------
    // L. CANCELLATION DETAILS

    cancellation: {
      type: cancellationSchema,
      default: () => ({}),
    },

    // -------------------------------------
    // M. IMPORTANT TIMESTAMPS

    confirmed_at: {
      type: Date,
      default: null,
    },

    started_at: {
      type: Date,
      default: null,
    },

    completed_at: {
      type: Date,
      default: null,
    },

    cancelled_at: {
      type: Date,
      default: null,
    },

    // -------------------------------------
    // N. ADMIN TRACKING
    // -------------------------------------

    created_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    updated_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // -------------------------------------
    // o. RESCHEDULING Booking
    reschedule_history: {
      type: [rescheduleHistorySchema],
      default: [],
    },
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    collection: "bookings",
  },
);

/* ===========
   7. INDEXES */

// Unique booking number.
bookingSchema.index(
  { booking_number: 1 },
  {
    unique: true,
    name: "unique_booking_number",
  },
);

// Customer booking history.
bookingSchema.index({
  customer_id: 1,
  created_at: -1,
});

// Provider booking history.
bookingSchema.index({
  provider_id: 1,
  booking_status: 1,
});

// Provider scheduling and conflict lookup.
bookingSchema.index({
  provider_id: 1,
  booking_status: 1,
  scheduled_at: 1,
});

// Admin dashboard booking filters.
bookingSchema.index({
  booking_status: 1,
  created_at: -1,
});

// Scheduled booking lookup.
bookingSchema.index({
  booking_status: 1,
  scheduled_at: 1,
});

// SubService booking history
bookingSchema.index({
  sub_service_id: 1,
  created_at: -1,
});

// Service analytics.
bookingSchema.index({
  service_id: 1,
  created_at: -1,
});

// Category analytics.
bookingSchema.index({
  category_id: 1,
  created_at: -1,
});

// Find matching processes that are due for their next round.
bookingSchema.index(
  {
    "matching.status": 1,
    "matching.next_round_at": 1,
  },
  {
    name: "matching_recovery_lookup",
  },
);

/* =============== 
   8. EXPORT MODEL  */

const Booking =
  mongoose.models.Booking || mongoose.model("Booking", bookingSchema);

export default Booking;
