import cloudinary from "../../config/cloudinary.js";

const getDocumentFormat = (document) => {
  if (document.format) {
    return document.format;
  }

  const formatByMimeType = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
  };

  return formatByMimeType[document.mime_type] || null;
};

export const generateKycDocumentUrl = (document) => {
  if (!document?.storage_key) {
    throw new Error("KYC document storage key is missing.");
  }

  const format = getDocumentFormat(document);

  if (!format) {
    throw new Error("KYC document format is unavailable.");
  }

  const url = cloudinary.url(document.storage_key, {
    resource_type: document.resource_type || "raw",
    type: "upload",
    format,
    sign_url: true,
    secure: true,
  });

  return url;
};
