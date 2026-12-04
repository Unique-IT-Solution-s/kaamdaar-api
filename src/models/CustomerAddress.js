import mongoose from "mongoose";

const customerAddressSchema = new mongoose.Schema(
  {
    customer_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CustomerProfile",
      required: true,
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
      default: null,
    },

    latitude: {
      type: Number,
      min: -90,
      max: 90,
      default: null,
      validate: {
        validator: (value) =>
          value === null || value === undefined || Number.isFinite(value),
        message: "Latitude must be a valid number.",
      },
    },

    longitude: {
      type: Number,
      min: -180,
      max: 180,
      default: null,
      validate: {
        validator: (value) =>
          value === null || value === undefined || Number.isFinite(value),
        message: "Longitude must be a valid number.",
      },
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

// Ensure at most one default address per customer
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

// Useful for filtering addresses by city
customerAddressSchema.index({
  city_id: 1,
  postal_code: 1,
});

const CustomerAddress = mongoose.model(
  "CustomerAddress",
  customerAddressSchema,
);

export default CustomerAddress;
