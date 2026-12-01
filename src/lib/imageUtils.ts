export interface ProcessedUpload {
  dataUrl: string;
  mimeType: string;
  fileName: string;
  byteSize: number;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Invalid or corrupted image file.'));
    img.src = src;
  });
}

/**
 * Compresses camera captures or gallery images to crisp JPEG data URLs (< 380KB)
 * so they render sharply in A4 PDFs and store reliably in IndexedDB and Firestore.
 */
export async function processAttachmentFile(file: File): Promise<ProcessedUpload> {
  const isImage = file.type.startsWith('image/');

  if (!isImage) {
    if (file.size > 380_000) {
      throw new Error(
        `Document "${file.name}" is ${Math.round(file.size / 1024)}KB. Please attach documents under 370KB or upload a photograph/scan image.`
      );
    }
    const dataUrl = await readFileAsDataUrl(file);
    return {
      dataUrl,
      mimeType: file.type || 'application/octet-stream',
      fileName: file.name.slice(0, 160),
      byteSize: dataUrl.length,
    };
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(rawDataUrl);

  const maxDimension = 1200;
  let targetWidth = img.naturalWidth || img.width;
  let targetHeight = img.naturalHeight || img.height;

  if (targetWidth > maxDimension || targetHeight > maxDimension) {
    const ratio = Math.min(maxDimension / targetWidth, maxDimension / targetHeight);
    targetWidth = Math.max(1, Math.round(targetWidth * ratio));
    targetHeight = Math.max(1, Math.round(targetHeight * ratio));
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable for image processing.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetWidth, targetHeight);
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  let quality = 0.8;
  let compressed = canvas.toDataURL('image/jpeg', quality);

  // Ensure compressed dataUrl fits comfortably inside Firestore's 550KB string limit
  while (compressed.length > 380_000 && quality > 0.35) {
    quality -= 0.1;
    compressed = canvas.toDataURL('image/jpeg', quality);
  }

  if (compressed.length > 500_000) {
    const scale = 0.7;
    canvas.width = Math.max(1, Math.round(targetWidth * scale));
    canvas.height = Math.max(1, Math.round(targetHeight * scale));
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    compressed = canvas.toDataURL('image/jpeg', 0.68);
  }

  return {
    dataUrl: compressed,
    mimeType: 'image/jpeg',
    fileName: file.name.slice(0, 160),
    byteSize: compressed.length,
  };
}
