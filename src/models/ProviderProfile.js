import mongoose from "mongoose";

/* ================================
   1. PROVIDER KYC DOCUMENT SCHEMA
================================ */

const providerDocumentSchema = new mongoose.Schema(
  {
    document_type: {
      type: String,
      enum: [
        "IDENTITY_PROOF",
        "ADDRESS_PROOF",
        "BUSINESS_REGISTRATION",
        "TAX_REGISTRATION",
        "PROFESSIONAL_CERTIFICATE",
        "OTHER",
      ],
      required: true,
    },

    // Private storage key, not a public URL.
    storage_key: {
      type: String,
      required: true,
      trim: true,
    },

    original_filename: {
      type: String,
      trim: true,
      maxlength: 255,
      default: null,
    },

    mime_type: {
      type: String,
      trim: true,
      default: null,
    },

    size_bytes: {
      type: Number,
      min: 0,
      default: null,
    },

    status: {
      type: String,
      enum: ["PENDING", "APPROVED", "REJECTED"],
      default: "PENDING",
    },

    submitted_at: {
      type: Date,
      default: Date.now,
    },

    reviewed_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    reviewed_at: {
      type: Date,
      default: null,
    },

    rejection_reason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: null,
    },
  },
  { _id: true },
);

/* ================================
   2. PROVIDER SERVICE AREA SCHEMA
================================ */

const providerServiceAreaSchema = new mongoose.Schema(
  {
    city_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "City",
      required: true,
    },

    pincode_ids: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "Pincode",
        },
      ],
      required: true,

      validate: [
        {
          validator: function (value) {
            return Array.isArray(value) && value.length > 0;
          },
          message: "At least one pincode is required for each service area.",
        },
        {
          validator: function (value) {
            if (!Array.isArray(value)) return false;

            const uniqueIds = new Set(value.map((id) => id.toString()));

            return uniqueIds.size === value.length;
          },
          message: "Duplicate pincodes are not allowed in a service area.",
        },
      ],
    },
  },
  { _id: false },
);

/* ================================
   3. PROVIDER RATING SCHEMA
================================ */

const providerRatingSchema = new mongoose.Schema(
  {
    average: {
      type: Number,
      default: 0,
      min: 0,
      max: 5,
    },

    total_reviews: {
      type: Number,
      default: 0,
      min: 0,
    },

    distribution: {
      one_star: {
        type: Number,
        default: 0,
        min: 0,
      },

      two_star: {
        type: Number,
        default: 0,
        min: 0,
      },

      three_star: {
        type: Number,
        default: 0,
        min: 0,
      },

      four_star: {
        type: Number,
        default: 0,
        min: 0,
      },

      five_star: {
        type: Number,
        default: 0,
        min: 0,
      },
    },
  },
  { _id: false },
);

/* ================================
   4. PROVIDER PERFORMANCE SCHEMA
================================ */

const providerPerformanceSchema = new mongoose.Schema(
  {
    total_bookings: {
      type: Number,
      default: 0,
      min: 0,
    },

    completed_bookings: {
      type: Number,
      default: 0,
      min: 0,
    },

    cancelled_bookings: {
      type: Number,
      default: 0,
      min: 0,
    },

    active_bookings: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { _id: false },
);

/* ================================
   5. PROVIDER PROFILE MAIN SCHEMA
================================ */

const providerProfileSchema = new mongoose.Schema(
  {
    // -------------------------------------
    // A. USER REFERENCE
    // -------------------------------------

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    // -------------------------------------
    // B. BASIC PROVIDER INFORMATION
    // -------------------------------------

    provider_type: {
      type: String,
      enum: ["INDIVIDUAL", "BUSINESS"],
      required: true,
    },

    display_name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 150,
    },

    business_name: {
      type: String,
      trim: true,
      maxlength: 150,
      default: null,

      required: function () {
        return this.provider_type === "BUSINESS";
      },
    },

    description: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: null,
    },

    experience_years: {
      type: Number,
      min: 0,
      max: 60,
      default: 0,
    },

    // -------------------------------------
    // C. PROVIDER APPROVAL
    // -------------------------------------

    approval: {
      status: {
        type: String,
        enum: ["PENDING", "APPROVED", "REJECTED"],
        default: "PENDING",
      },

      reviewed_by: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },

      reviewed_at: {
        type: Date,
        default: null,
      },

      rejection_reason: {
        type: String,
        trim: true,
        maxlength: 500,
        default: null,
      },
    },

    // -------------------------------------
    // D. KYC VERIFICATION
    // -------------------------------------

    kyc: {
      status: {
        type: String,
        enum: ["NOT_SUBMITTED", "PENDING", "APPROVED", "REJECTED"],
        default: "NOT_SUBMITTED",
      },

      documents: {
        type: [providerDocumentSchema],
        default: [],
      },
    },

    // -------------------------------------
    // E. SERVICES OFFERED
    // -------------------------------------

    service_ids: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Service",
      },
    ],

    sub_service_ids: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "SubService",
      },
    ],

    // -------------------------------------
    // F. PROVIDER SERVICE COVERAGE AREAS
    // -------------------------------------

    service_areas: {
      type: [providerServiceAreaSchema],
      default: [],

      validate: [
        {
          validator: function (areas) {
            if (!Array.isArray(areas)) return false;

            const uniqueCities = new Set();

            for (const area of areas) {
              if (!area.city_id) return false;

              const cityId = area.city_id.toString();

              if (uniqueCities.has(cityId)) return false;

              uniqueCities.add(cityId);
            }

            return true;
          },

          message:
            "Each city can only be added once to provider service areas.",
        },
      ],
    },

    // -------------------------------------
    // G. LIVE PROVIDER LOCATION

    // Latest live GPS location.
    // GeoJSON coordinates: [longitude, latitude]

    current_location: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },

      coordinates: {
        type: [Number],
        default: undefined,

        validate: {
          validator: function (coordinates) {
            if (!coordinates) return true;

            return (
              Array.isArray(coordinates) &&
              coordinates.length === 2 &&
              Number.isFinite(coordinates[0]) &&
              Number.isFinite(coordinates[1]) &&
              coordinates[0] >= -180 &&
              coordinates[0] <= 180 &&
              coordinates[1] >= -90 &&
              coordinates[1] <= 90
            );
          },

          message: "Invalid current location coordinates.",
        },
      },
    },

    // Last successful live GPS update.
    location_updated_at: {
      type: Date,
      default: null,
    },

    // H3 index generated from latest live GPS location.
    current_h3_index: {
      type: String,
      default: null,
      trim: true,
    },

    // -------------------------------------
    // H. PROVIDER RATINGS

    rating: {
      type: providerRatingSchema,
      default: () => ({}),
    },

    // -------------------------------------
    // I. PROVIDER BOOKING PERFORMANCE

    performance: {
      type: providerPerformanceSchema,
      default: () => ({}),
    },

    // -------------------------------------
    // J. BOOKING AVAILABILITY

    is_accepting_bookings: {
      type: Boolean,
      default: false,
    },

    is_online: {
      type: Boolean,
      default: false,
    },

    active_booking_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Booking",
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "provider_profiles",
  },
);


// Find provider profile using User ID.
providerProfileSchema.index({ userId: 1 }, { unique: true });

// Admin approval queue.
providerProfileSchema.index({
  "approval.status": 1,
  createdAt: -1,
});

// KYC filtering.
providerProfileSchema.index({
  "kyc.status": 1,
});

// Find providers offering a particular service.
providerProfileSchema.index({
  service_ids: 1,
});

// Find providers offering a particular sub-service.
providerProfileSchema.index({
  sub_service_ids: 1,
});

// Find providers operating in a city.
providerProfileSchema.index({
  "service_areas.city_id": 1,
});

// Find providers operating in a particular pincode.
providerProfileSchema.index({
  "service_areas.pincode_ids": 1,
});

// Find available and approved providers.
providerProfileSchema.index({
  "approval.status": 1,
  "kyc.status": 1,
  is_online: 1,
  is_accepting_bookings: 1,
});

// GeoJSON index for live provider location.
providerProfileSchema.index({
  current_location: "2dsphere",
});

// H3 lookup for providers using live location.
providerProfileSchema.index({
  current_h3_index: 1,
});


const ProviderProfile =
  mongoose.models.ProviderProfile ||
  mongoose.model("ProviderProfile", providerProfileSchema);

export default ProviderProfile;
