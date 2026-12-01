/** Profile pictures: business logos and creator photos. */

/** An uploaded image kept in memory (multer). */
export interface UploadedImage {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;

/** File type to the extension we save it with. */
export const IMAGE_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
