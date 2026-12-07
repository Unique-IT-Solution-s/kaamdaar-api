import express from "express";
import { authenticateUser } from "../../middleware/authmiddleware.js";
import { authorizeProvider } from "../../middleware/authorizeProvider.js";
import { updateProviderAvailability } from "../../controllers/Provider/providerAvailabilityController.js";

const routes = express.Router();

routes.use(authenticateUser, authorizeProvider)


routes.patch("/availability", updateProviderAvailability)

export default routes;