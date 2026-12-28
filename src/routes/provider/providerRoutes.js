import express from "express";

import { authenticateUser } from "../../middleware/authmiddleware.js";
import { authorizeRoles } from "../../middleware/authorizeRoles.js";

// Provider controllers
import { updateProviderAvailability } from "../../controllers/Provider/providerAvailabilityController.js";

import { updateProviderLocation } from "../../controllers/Provider/providerLocationController.js";

import {
  acceptProviderBookingOffer,
  getProviderBookingOffers,
  rejectProviderBookingOffer,
} from "../../controllers/Provider/providerBookingOfferController.js";

import {
  getMyProviderProfile,
  getProviderBookingDetails,
  getProviderBookings,
  getProviderDashboard,
  logoutProvider,
} from "../../controllers/Provider/provider.controller.js";

import { getMyKycDocumentUrl } from "../../controllers/Provider/providerKyc.controller.js";

const routes = express.Router();

// Apply authentication to all provider routes
routes.use(authenticateUser);

// Apply provider role authorization to all provider routes
routes.use(authorizeRoles("PROVIDER"));


// Provider Dashboard
routes.get("/dashboard", getProviderDashboard)
routes.get("/bookings", getProviderBookings)
routes.get("/bookings/:bookingId", getProviderBookingDetails)

// Provider profile
routes.get("/my-profile", getMyProviderProfile);

// Provider logout
routes.post("/logout", logoutProvider);

// Provider availability
routes.patch("/availability", updateProviderAvailability);

// Provider live location
routes.patch("/updateProviderLocation", updateProviderLocation);

// Provider booking offers
routes.get("/booking-offers", getProviderBookingOffers);

routes.patch("/booking-offers/:offerId/accept", acceptProviderBookingOffer);

routes.patch("/booking-offers/:offerId/reject", rejectProviderBookingOffer);

// Provider KYC document viewing
routes.get("/kyc/documents/:documentId/url", getMyKycDocumentUrl);

export default routes;
