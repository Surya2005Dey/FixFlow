// What may be uploaded. Used by the server and by the upload form in the browser.
export const TYPES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};
export const MAX_FILES = 5;
export const MAX_SIZE = 25 * 1024 * 1024;
export const MAX_TOTAL = 50 * 1024 * 1024;

/** Where files sit in cloud storage. Local files are plain names without a folder. */
export const CLOUD_PREFIX = "uploads/";
/** The name a browser may ask to upload to: a random id and a known ending. */
export const CLOUD_UPLOAD_NAME = /^uploads\/[0-9a-f-]{36}\.(jpg|png|webp|mp4|webm|mov)$/;
/** The stored name, after storage added its own random ending. */
export const CLOUD_STORED_NAME = /^uploads\/[\w-]{36,120}\.(jpg|png|webp|mp4|webm|mov)$/;
