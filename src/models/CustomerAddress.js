import mongoose from "mongoose";

const customerAddressSchema = new mongoose.Schema(
  {
    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerProfile",
      required: true,
      immutable: true,
    },

    label: {
      type: String,
      enum: ["HOME", "OFFICE", "OTHER"],
      required: true,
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

    postal_code: {
      type: String,
      trim: true,
      required: true,
      match: /^[1-9][0-9]{5}$/,
    },

    post_office: {
      type: String,
      required: true,
      trim: true,
    },

    // -------------------------------------
    // D. CUSTOMER GEOLOCATION

    // Actual customer service location,
    // not post-office coordinates.

    latitude: {
      type: Number,
      required: true,
      min: -90,
      max: 90,
    },

    longitude: {
      type: Number,
      required: true,
      min: -180,
      max: 180,
    },

    // Generated on backend using H3 resolution 8.
    h3_index: {
      type: String,
      required: true,
      trim: true,
    },

    is_default: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: {
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    collection: "customer_addresses",
  },
);


customerAddressSchema.pre("validate", function () {
  if (!Number.isFinite(this.latitude) || !Number.isFinite(this.longitude)) {
    this.invalidate(
      "latitude",
      "Valid customer latitude and longitude are required.",
    );

    return;
  }

  if (
    this.latitude < -90 ||
    this.latitude > 90 ||
    this.longitude < -180 ||
    this.longitude > 180
  ) {
    this.invalidate(
      "latitude",
      "Customer coordinates are outside valid geographical bounds.",
    );
  }
});


customerAddressSchema.index(
  { customer_id: 1 },
  {
    unique: true,
    partialFilterExpression: {
      is_default: true,
    },
    name: "one_default_address_per_customer",
  },
);


customerAddressSchema.index(
  {
    customer_id: 1,
    created_at: -1,
  },
  {
    name: "customer_address_listing",
  },
);


customerAddressSchema.index(
  {
    city_id: 1,
    postal_code: 1,
  },
  {
    name: "city_postal_code_lookup",
  },
);

customerAddressSchema.index(
  {
    pincode_id: 1,
  },
  {
    name: "address_pincode_lookup",
  },
);


customerAddressSchema.index(
  {
    h3_index: 1,
  },
  {
    name: "customer_address_h3_lookup",
  },
);

const CustomerAddress =
  mongoose.models.CustomerAddress ||
  mongoose.model("CustomerAddress", customerAddressSchema);

export default CustomerAddress;
