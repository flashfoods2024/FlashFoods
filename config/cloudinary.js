import dotenv from "dotenv";
import { v2 as cloudinary } from "cloudinary";
import { CloudinaryStorage } from "multer-storage-cloudinary";

dotenv.config();

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

export function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET,
  );
}

export const menuImageStorage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: "fast-food/menu-items",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
    resource_type: "image",
    transformation: [
      { width: 500, height: 500, crop: "fill", gravity: "auto", quality: "auto", fetch_format: "auto" },
    ],
  },
});

export const shopImageStorage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: "fast-food/shops",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
    resource_type: "image",
    transformation: [
      { width: 900, height: 600, crop: "fill", gravity: "auto", quality: "auto", fetch_format: "auto" },
    ],
  },
});

// Wide banner for the home page promotional carousel.
export const promotionImageStorage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: "fast-food/promotions",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
    resource_type: "image",
    transformation: [
      { width: 1200, height: 600, crop: "fill", gravity: "auto", quality: "auto", fetch_format: "auto" },
    ],
  },
});

/**
 * Best-effort removal of a stored image. Never throws: a failed cleanup must
 * not stop the admin action that triggered it.
 */
export async function destroyCloudinaryImage(publicId) {
  if (!publicId || !isCloudinaryConfigured()) return false;
  try {
    await cloudinary.uploader.destroy(publicId);
    return true;
  } catch (error) {
    console.warn(`[cloudinary] could not delete ${publicId}:`, error?.message || error);
    return false;
  }
}
