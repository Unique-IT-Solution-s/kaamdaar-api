import express from "express";
import { authenticateUser } from "../../middleware/authmiddleware.js";
import { authorizeProvider } from "../../middleware/authorizeProvider.js";
import { updateProviderAvailability } from "../../controllers/Provider/providerAvailabilityController.js";
import { updateProviderLocation } from "../../controllers/Provider/providerLocationController.js";
import { getProviderBookingOffers } from "../../controllers/Provider/providerBookingOfferController.js";
import { getMyProviderProfile, logoutProvider } from "../../controllers/Provider/providerController.js";

const routes = express.Router();

routes.use(authenticateUser, authorizeProvider)


routes.get("/me", authenticateUser, authorizeProvider, getMyProviderProfile);
routes.post("/logout", authenticateUser, authorizeProvider, logoutProvider);

routes.patch("/availability", updateProviderAvailability)
routes.patch("/updateProviderLocation", updateProviderLocation);
routes.get("/booking-offers", getProviderBookingOffers)

export default routes;