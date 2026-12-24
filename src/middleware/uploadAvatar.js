import multer from "multer";
import { fileTypeFromBuffer } from "file-type";

// ==================================================
// COMMON CONFIGURATION
// ==================================================

const allowedImageMimeTypes = ["image/jpeg", "image/png", "image/webp"];

// ==================================================
// 1. AVATAR UPLOAD
// ==================================================

const avatarUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 1,
  },

  fileFilter: (req, file, callback) => {
    if (!allowedImageMimeTypes.includes(file.mimetype)) {
      return callback(new Error("Only JPG, PNG, and WebP images are allowed."));
    }

    callback(null, true);
  },
});

export const uploadAvatar = avatarUpload.single("avatar");

// ==================================================
// 2. CATEGORY IMPORT UPLOAD
// ==================================================

const allowedCategoryMimeTypes = [
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

const allowedCategoryExtensions = [".csv", ".xlsx"];

const categoryUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },

  fileFilter: (req, file, callback) => {
    const fileName = file.originalname.toLowerCase();
    const extension = fileName.substring(fileName.lastIndexOf("."));

    if (!allowedCategoryExtensions.includes(extension)) {
      return callback(new Error("Only CSV and XLSX files are allowed."));
    }

    if (!allowedCategoryMimeTypes.includes(file.mimetype)) {
      return callback(
        new Error("Invalid file type. Upload a valid CSV or XLSX file."),
      );
    }

    callback(null, true);
  },
});

export const uploadCategoryFile = categoryUpload.single("file");

// ==================================================
// 3. SERVICE IMAGES UPLOAD
// ==================================================

const serviceImageUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 5,
  },

  fileFilter: (req, file, callback) => {
    if (!allowedImageMimeTypes.includes(file.mimetype)) {
      return callback(new Error("Only JPG, PNG, and WebP images are allowed."));
    }

    callback(null, true);
  },
});

export const uploadServiceImages = serviceImageUpload.array("images", 5);

// ==================================================
// SERVICE IMPORT UPLOAD
// ==================================================

const importServiceFileUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },

  fileFilter: (req, file, callback) => {
    const allowedMimeTypes = [
      "text/csv",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/octet-stream",
    ];

    const extension = file.originalname.split(".").pop().toLowerCase();

    if (!["csv", "xlsx"].includes(extension)) {
      return callback(new Error("Only CSV and XLSX files are allowed."));
    }

    if (!allowedMimeTypes.includes(file.mimetype)) {
      return callback(
        new Error("Invalid file type. Only CSV and XLSX are allowed."),
      );
    }

    callback(null, true);
  },
});

export const uploadServiceImportFile = importServiceFileUpload.single("file");

// ==================================================
// SUB-SERVICE IMAGE UPLOAD
// ==================================================

const subServiceImageUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 1,
  },

  fileFilter: (req, file, callback) => {
    if (!allowedImageMimeTypes.includes(file.mimetype)) {
      return callback(new Error("Only JPEG, PNG and WEBP images are allowed."));
    }

    callback(null, true);
  },
});

export const uploadSubServiceImage = subServiceImageUpload.single("image");

// ==================================================
// CATALOGUE IMPORT UPLOAD
// ==================================================

const importCatalogueFileUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1,
  },

  fileFilter: (req, file, callback) => {
    const allowedMimeTypes = [
      "text/csv",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/octet-stream",
    ];

    const extension = file.originalname.split(".").pop().toLowerCase();

    if (!["csv", "xlsx"].includes(extension)) {
      return callback(new Error("Only CSV and XLSX files are allowed."));
    }

    if (!allowedMimeTypes.includes(file.mimetype)) {
      return callback(
        new Error("Invalid file type. Only CSV and XLSX files are allowed."),
      );
    }

    callback(null, true);
  },
});

export const uploadCatalogueImportFile =
  importCatalogueFileUpload.single("file");

// ==================================================
// 4. PROVIDER PROFILE IMAGE + KYC DOCUMENT UPLOAD
// ==================================================

const allowedProviderImageMimeTypes = ["image/jpeg", "image/png", "image/webp"];

const allowedProviderDocumentMimeTypes = [
  "application/pdf",
  "image/jpeg",
  "image/png",
];

const allowedProviderImageExtensions = [".jpg", ".jpeg", ".png", ".webp"];

const allowedProviderDocumentExtensions = [".pdf", ".jpg", ".jpeg", ".png"];

const providerDocumentFields = [
  "identityProof",
  "addressProof",
  "drivingLicenseDocument",
  "policeVerificationCertificate",
];

const providerUpload = multer({
  storage: multer.memoryStorage(),

  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 5,
    fields: 20,
    parts: 30,
  },

  fileFilter: (req, file, callback) => {
    const fileName = file.originalname.toLowerCase();

    const extension = fileName.substring(fileName.lastIndexOf("."));

    // Provider profile image
    if (file.fieldname === "profileImage") {
      if (
        !allowedProviderImageMimeTypes.includes(file.mimetype) ||
        !allowedProviderImageExtensions.includes(extension)
      ) {
        return callback(
          new Error("Provider profile image must be JPG, PNG, or WebP."),
        );
      }

      return callback(null, true);
    }

    // Provider KYC documents
    if (providerDocumentFields.includes(file.fieldname)) {
      if (
        !allowedProviderDocumentMimeTypes.includes(file.mimetype) ||
        !allowedProviderDocumentExtensions.includes(extension)
      ) {
        return callback(
          new Error("KYC documents must be PDF, JPG, or PNG files."),
        );
      }

      return callback(null, true);
    }

    return callback(
      new Error(`Unexpected provider upload field: ${file.fieldname}`),
    );
  },
});

// ==================================================
// 5. PROVIDER FILE SIGNATURE VALIDATION
// ==================================================

const validateProviderFileSignatures = async (req) => {
  const allFiles = Object.values(req.files || {}).flat();

  for (const file of allFiles) {
    if (!Buffer.isBuffer(file.buffer)) {
      throw new Error(`Invalid file buffer: ${file.originalname}`);
    }

    const detectedType = await fileTypeFromBuffer(file.buffer);

    if (!detectedType) {
      throw new Error(`Unable to verify file type: ${file.originalname}`);
    }

    const allowedTypes =
      file.fieldname === "profileImage"
        ? allowedProviderImageMimeTypes
        : allowedProviderDocumentMimeTypes;

    if (!allowedTypes.includes(detectedType.mime)) {
      throw new Error(
        `File content does not match an allowed format: ${file.originalname}`,
      );
    }

    // Also verify that the actual content matches the declared MIME type.
    if (file.mimetype !== detectedType.mime) {
      throw new Error(
        `File MIME type does not match its actual content: ${file.originalname}`,
      );
    }
  }
};

// ==================================================
// 6. PROVIDER UPLOAD ERROR HANDLER
// ==================================================

export const uploadProviderFiles = (req, res, next) => {
  const upload = providerUpload.fields([
    { name: "profileImage", maxCount: 1 },
    { name: "identityProof", maxCount: 1 },
    { name: "addressProof", maxCount: 1 },
    { name: "drivingLicenseDocument", maxCount: 1 },
    { name: "policeVerificationCertificate", maxCount: 1 },
  ]);

  upload(req, res, async (error) => {
    // ----------------------------------------------
    // MULTER ERROR HANDLING
    // ----------------------------------------------

    if (error) {
      if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({
            success: false,
            code: "FILE_SIZE_LIMIT_EXCEEDED",
            message: "Each uploaded file must not exceed 5 MB.",
          });
        }

        if (error.code === "LIMIT_FILE_COUNT") {
          return res.status(400).json({
            success: false,
            code: "FILE_COUNT_LIMIT_EXCEEDED",
            message: "Maximum 5 files are allowed.",
          });
        }

        if (error.code === "LIMIT_UNEXPECTED_FILE") {
          return res.status(400).json({
            success: false,
            code: "UNEXPECTED_FILE_FIELD",
            message: "Unexpected file field or too many files in a field.",
          });
        }

        return res.status(400).json({
          success: false,
          code: "PROVIDER_FILE_UPLOAD_FAILED",
          message: "Provider file upload failed.",
          error: error.code,
        });
      }

      return res.status(400).json({
        success: false,
        code: "INVALID_PROVIDER_FILE",
        message: error.message || "Invalid provider file.",
      });
    }

    // ----------------------------------------------
    // PROFILE IMAGE SIZE VALIDATION
    // ----------------------------------------------

    const profileImage = req.files?.profileImage?.[0];

    if (profileImage && profileImage.size > 2 * 1024 * 1024) {
      return res.status(400).json({
        success: false,
        code: "PROFILE_IMAGE_SIZE_LIMIT_EXCEEDED",
        message: "Provider profile image must not exceed 2 MB.",
      });
    }

    // ----------------------------------------------
    // ACTUAL FILE CONTENT VALIDATION
    // ----------------------------------------------

    try {
      await validateProviderFileSignatures(req);

      return next();
    } catch (validationError) {
      return res.status(400).json({
        success: false,
        code: "INVALID_FILE_CONTENT",
        message: validationError.message || "Uploaded file content is invalid.",
      });
    }
  });
};
