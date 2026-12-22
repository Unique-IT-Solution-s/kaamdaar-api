import express from "express";
import { authenticateUser } from "../../middleware/authmiddleware.js";
import { authorizeProvider } from "../../middleware/authorizeProvider.js";
import { updateProviderAvailability } from "../../controllers/Provider/providerAvailabilityController.js";
import { updateProviderLocation } from "../../controllers/Provider/providerLocationController.js";
import { acceptProviderBookingOffer, getProviderBookingOffers, rejectProviderBookingOffer } from "../../controllers/Provider/providerBookingOfferController.js";
import { createProvider, getMyProviderProfile, logoutProvider } from "../../controllers/Provider/providerController.js";
import { authorizeRoles } from "../../middleware/authorizeRoles.js";

const routes = express.Router();


routes.post("/providers", authenticateUser, authorizeRoles("ADMIN", "SUPER_ADMIN"), createProvider);


routes.use(authenticateUser, authorizeProvider)



routes.get("/me", authenticateUser, authorizeProvider, getMyProviderProfile);
routes.post("/logout", authenticateUser, authorizeProvider, logoutProvider);

routes.patch("/availability", updateProviderAvailability)
routes.patch("/updateProviderLocation", updateProviderLocation);
routes.get("/booking-offers", getProviderBookingOffers)

routes.patch("/booking-offers/:offerId/accept", acceptProviderBookingOffer)
routes.patch("/booking-offers/:offerId/reject", rejectProviderBookingOffer );


export default routes;