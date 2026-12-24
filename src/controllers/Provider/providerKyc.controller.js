import mongoose from "mongoose";
import ProviderProfile from "../../models/ProviderProfile.js";
import { generateKycDocumentUrl } from "../../services/KYCdocument/kycDocument.service.js";

export const getMyKycDocumentUrl = async (req, res) => {
  try {
    const providerId = req.user?.id;
    if (!providerId || !mongoose.isValidObjectId(providerId)) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Authentication required.",
      });
    }

    const { documentId } = req.params;
    if (!mongoose.isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DOCUMENT_ID",
        message: "Invalid KYC document ID.",
      });
    }

    const provider = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select("kyc.documents")
      .lean();

    if (!provider) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    // STEP 4: Find the requested document inside this profile
    const document = provider.kyc?.documents?.find(
      (item) => String(item._id) === documentId,
    );

    if (!document) {
      return res.status(404).json({
        success: false,
        code: "KYC_DOCUMENT_NOT_FOUND",
        message: "KYC document not found.",
      });
    }

    // STEP 5: Generate temporary signed URL
    const signedDocument = generateKycDocumentUrl(document);

    // STEP 6: Prevent caching of sensitive response
    res.set("Cache-Control", "private, no-store");

    return res.status(200).json({
      success: true,
      code: "KYC_DOCUMENT_URL_GENERATED",
      message: "KYC document URL generated successfully.",
      data: {
        document_id: document._id,
        document_type: document.document_type,
        original_filename: document.original_filename,
        mime_type: document.mime_type,
        status: document.status,
        url: signedDocument.url,
        expires_at: signedDocument.expires_at,
      },
    });
  } catch (error) {
    console.error("Get provider KYC document URL error:", error);

    return res.status(500).json({
      success: false,
      code: "KYC_DOCUMENT_URL_FAILED",
      message: "Unable to generate KYC document URL.",
    });
  }
};

export const getProviderKycDocumentUrl = async (req, res) => {
  try {
    const { providerId, documentId } = req.params;
    if (!mongoose.isValidObjectId(providerId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PROVIDER_ID",
        message: "Invalid provider ID.",
      });
    }

    if (!mongoose.isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DOCUMENT_ID",
        message: "Invalid KYC document ID.",
      });
    }

    const provider = await ProviderProfile.findOne({
      userId: providerId,
    })
      .select("kyc.documents")
      .lean();

    if (!provider) {
      return res.status(404).json({
        success: false,
        code: "PROVIDER_PROFILE_NOT_FOUND",
        message: "Provider profile not found.",
      });
    }

    // STEP 3: Find the requested KYC document
    const document = provider.kyc?.documents?.find(
      (item) => String(item._id) === documentId,
    );

    if (!document) {
      return res.status(404).json({
        success: false,
        code: "KYC_DOCUMENT_NOT_FOUND",
        message: "KYC document not found.",
      });
    }

    // STEP 4: Generate temporary signed URL
    if (!document.document_url) {
      return res.status(404).json({
        success: false,
        code: "KYC_DOCUMENT_URL_NOT_FOUND",
        message: "KYC document URL is not available.",
      });
    }

    res.set("Cache-Control", "private, no-store");

    return res.status(200).json({
      success: true,
      code: "KYC_DOCUMENT_URL_GENERATED",
      message: "KYC document URL generated successfully.",
      data: {
        provider_id: providerId,
        document_id: document._id,
        document_type: document.document_type,
        original_filename: document.original_filename,
        mime_type: document.mime_type,
        status: document.status,
        url: signedDocument.url,
        expires_at: signedDocument.expires_at,
      },
    });
  } catch (error) {
    console.error("Admin get provider KYC document URL error:", error);

    return res.status(500).json({
      success: false,
      code: "KYC_DOCUMENT_URL_FAILED",
      message: "Unable to generate KYC document URL.",
    });
  }
};
