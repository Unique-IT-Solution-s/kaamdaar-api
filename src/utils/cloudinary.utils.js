import cloudinary from "../config/cloudinary.js";
import Path from "path";

export const uploadImageToCloudinary = (
  fileBuffer,
  folder = "kaamdaar/services",
) => {
  return new Promise((resolve, reject) => {
    if (!Buffer.isBuffer(fileBuffer)) {
      return reject(new Error("Invalid image buffer."));
    }

    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: "image",
      },
      (error, result) => {
        if (error) {
          return reject(error);
        }

        if (!result) {
          return reject(new Error("Cloudinary upload failed."));
        }

        resolve({
          url: result.secure_url,
          public_id: result.public_id,
        });
      },
    );

    uploadStream.end(fileBuffer);
  });
};

// console.log("upload image to cloudinary", uploadImageToCloudinary.secure_url);

export const deleteImageFromCloudinary = async (publicId) => {
  if (!publicId) {
    throw new Error("Cloudinary public_id is required.");
  }

  const result = await cloudinary.uploader.destroy(publicId, {
    resource_type: "image",
    invalidate: true,
  });

  if (!["ok", "not found"].includes(result.result)) {
    throw new Error(`Cloudinary image deletion failed: ${result.result}`);
  }

  return result;
};

export const uploadMultipleImagesToCloudinary = async (
  files,
  folder = "kaamdaar/services",
) => {
  const uploadedImages = [];

  try {
    for (const file of files) {
      const uploadedImage = await uploadImageToCloudinary(file.buffer, folder);

      uploadedImages.push(uploadedImage);
    }

    return uploadedImages;
  } catch (error) {
    // Clean up images uploaded before the failure
    const cleanupResults = await Promise.allSettled(
      uploadedImages.map((image) => deleteImageFromCloudinary(image.public_id)),
    );

    cleanupResults.forEach((result) => {
      if (result.status === "rejected") {
        console.error("Cloudinary cleanup failed:", result.reason);
      }
    });

    throw error;
  }
};

// Provider profile image upload
export const uploadProviderImageToCloudinary = (fileBuffer) => {
  if (!Buffer.isBuffer(fileBuffer)) {
    throw new Error("Invalid provider profile image buffer.");
  }

  return uploadImageToCloudinary(
    fileBuffer,
    "kaamdaar/providers/profile-images",
  );
};

// Provider KYC document upload (PRIVATE / AUTHENTICATED)
export const uploadProviderDocumentToCloudinary = (
  file,
  folder = "kaamdaar/providers/documents",
) => {
  return new Promise((resolve, reject) => {
    if (!file || !Buffer.isBuffer(file.buffer)) {
      return reject(new Error("Invalid provider document."));
    }

    const allowedMimeTypes = ["application/pdf", "image/jpeg", "image/png"];

    if (!allowedMimeTypes.includes(file.mimetype)) {
      return reject(
        new Error("Only PDF, JPEG, and PNG documents are allowed."),
      );
    }

    const fileExtension = Path.extname(file.originalname || "")
      .replace(".", "")
      .toLowerCase();

    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: "raw",
        type: "upload",
        unique_filename: true,
        overwrite: false,
      },
      (error, result) => {
        if (error) {
          return reject(error);
        }

        if (!result?.public_id) {
          return reject(
            new Error("Cloudinary provider document upload failed."),
          );
        }

        // console.log("KYC CLOUDINARY UPLOAD RESULT:", {
        //   public_id: result.public_id,
        //   resource_type: result.resource_type,
        //   type: result.type,
        //   version: result.version,
        //   format: result.format || fileExtension,
        //   bytes: result.bytes,
        // });

        
        // Store the public_id as storage_key in ProviderProfile.
        // Do not expose a public document URL.
        resolve({
          public_id: result.public_id,
          url: result.secure_url,
          resource_type: result.resource_type,
          format: result.format || fileExtension || null,
          original_filename: file.originalname,
          mime_type: file.mimetype,
          size_bytes: result.bytes ?? file.size,
        });
      },
    );

    uploadStream.end(file.buffer);
  });
};

// Delete provider KYC document from authenticated Cloudinary storage
export const deleteProviderDocumentFromCloudinary = async (publicId) => {
  if (!publicId || typeof publicId !== "string") {
    throw new Error("Cloudinary document public_id is required.");
  }

  const result = await cloudinary.uploader.destroy(publicId, {
    resource_type: "raw",
    type: "upload",
    invalidate: true,
  });

  if (!["ok", "not found"].includes(result.result)) {
    throw new Error(
      `Cloudinary provider document deletion failed: ${result.result}`,
    );
  }

  return result;
};
