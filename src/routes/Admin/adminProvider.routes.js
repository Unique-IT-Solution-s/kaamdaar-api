import express from "express";

import { authenticateUser } from "../../middleware/authmiddleware.js";
import { authorizeRoles } from "../../middleware/authorizeRoles.js";
import { uploadProviderFiles } from "../../middleware/uploadAvatar.js";

import { createProvider } from "../../controllers/Admin/adminProvider.controller.js";

import { getProviderKycDocumentUrl } from "../../controllers/Provider/providerKyc.controller.js";

const routes = express.Router();

// ========================================
// CREATE PROVIDER — ADMIN / SUPER_ADMIN
// ========================================

routes.post(
  "/",
  authenticateUser,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  uploadProviderFiles,
  createProvider,
);

// ========================================
// VIEW PROVIDER KYC DOCUMENT — ADMIN / SUPER_ADMIN
// ========================================

routes.get(
  "/:providerId/kyc/documents/:documentId/url",
  authenticateUser,
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  getProviderKycDocumentUrl,
);

export default routes;
