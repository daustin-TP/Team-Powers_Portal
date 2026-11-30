export const photoAccept = "image/*,.heic,.heif";
export const photoOrPdfAccept = `${photoAccept},application/pdf,.pdf`;
export const maxPhotoAttachments = 6;
const MB = 1024 * 1024;
const standardTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

async function openPhoto(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch { /* Some mobile browsers can load a photo in an image element only. */ }
  }
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Image decoding failed."));
      image.src = url;
    });
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export async function preparePhoto(file: File, { maxBytes = 4.5 * MB, maxEdge = 2400, forceJpeg = false, allowGif = false } = {}) {
  if (!file.size) throw new Error(`${file.name} is empty. Choose the original photo and try again.`);
  if (!forceJpeg && file.size <= maxBytes && (standardTypes.has(file.type) || (allowGif && file.type === "image/gif"))) return file;

  let photo;
  try {
    photo = await openPhoto(file);
  } catch {
    try {
      const { heicTo, isHeic } = await import("heic-to/csp");
      if (!await isHeic(file)) throw new Error("Unsupported image.");
      photo = await openPhoto(await heicTo({ blob: file, type: "image/jpeg", quality: 0.9 }));
    } catch {
      throw new Error(`${file.name} could not be opened as a photo. Try a JPG, PNG, or a screenshot.`);
    }
  }
  const canvas = document.createElement("canvas");
  try {
    let scale = Math.min(1, maxEdge / Math.max(photo.width, photo.height));
    for (const quality of [0.88, 0.76, 0.64]) {
      canvas.width = Math.max(1, Math.round(photo.width * scale));
      canvas.height = Math.max(1, Math.round(photo.height * scale));
      const context = canvas.getContext("2d");
      if (!context) break;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo.source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob?.type === "image/jpeg" && blob.size <= maxBytes) {
        const base = file.name.replace(/\.[^.]+$/, "") || "photo";
        return new File([blob], `${base}.jpg`, { type: blob.type, lastModified: file.lastModified });
      }
      scale *= 0.75;
    }
    throw new Error(`${file.name} could not be resized for upload. Try a smaller photo.`);
  } finally {
    photo.release();
    canvas.width = canvas.height = 1;
  }
}

export async function preparePhotoOrPdf(file: File, pdfLimit = 10 * MB) {
  if (file.type === "application/pdf" || (!file.type && /\.pdf$/i.test(file.name))) {
    if (!file.size) throw new Error("This PDF is empty. Choose another file.");
    if (file.size > pdfLimit) throw new Error(`Choose a PDF that is ${pdfLimit / MB} MB or smaller.`);
    return file.type ? file : new File([file], file.name, { type: "application/pdf", lastModified: file.lastModified });
  }
  return preparePhoto(file, { maxEdge: 2800 });
}

export function uploadErrorMessage(error: unknown, fallback: string) {
  const message = error && typeof error === "object" && "message" in error ? String(error.message) : "";
  if (/row.level|unauthorized|forbidden|not allowed.*access/i.test(message)) return "Your account does not have permission to upload this file.";
  if (/failed to fetch|network|load failed/i.test(message)) return "The upload connection dropped. Try again when your connection is stable.";
  return message || fallback;
}
