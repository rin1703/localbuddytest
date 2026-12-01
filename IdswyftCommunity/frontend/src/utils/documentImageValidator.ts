import { computeLaplacianVariance } from './camera/computeLaplacianVariance';

export interface ClientDocumentValidationResult {
  valid: boolean;
  error?: string;
  metrics?: {
    width: number;
    height: number;
    blurScore: number;
    brightness: number;
    glareRatio: number;
  };
}

export const ALLOWED_DOCUMENT_MIMES = new Set(['image/jpeg', 'image/png']);
const MIN_FILE_BYTES = 10 * 1024; // 10 KB
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const MIN_BLUR_VARIANCE = 18;
const MIN_BRIGHTNESS = 28;
const MAX_BRIGHTNESS = 242;
const MAX_GLARE_RATIO = 0.38;

/**
 * Pure metrics evaluator — exported for unit tests.
 */
export function evaluateDocumentImageMetrics(
  sideLabel: string,
  metrics: {
    width: number;
    height: number;
    blurScore: number;
    brightness: number;
    glareRatio: number;
  },
): ClientDocumentValidationResult {
  if (metrics.width < MIN_WIDTH || metrics.height < MIN_HEIGHT) {
    return {
      valid: false,
      error: `${sideLabel} có độ phân giải quá thấp (${metrics.width}x${metrics.height}). Vui lòng chọn hoặc chụp ảnh rõ nét hơn.`,
      metrics,
    };
  }

  if (metrics.brightness < MIN_BRIGHTNESS) {
    return {
      valid: false,
      error: `${sideLabel} quá tối. Vui lòng chụp ở nơi đủ ánh sáng.`,
      metrics,
    };
  }

  if (metrics.brightness > MAX_BRIGHTNESS || metrics.glareRatio > MAX_GLARE_RATIO) {
    return {
      valid: false,
      error: `${sideLabel} bị lóa sáng. Hãy điều chỉnh góc chụp để tránh ánh đèn phản chiếu.`,
      metrics,
    };
  }

  if (metrics.blurScore < MIN_BLUR_VARIANCE) {
    return {
      valid: false,
      error: `${sideLabel} bị mờ hoặc mất nét. Vui lòng giữ chắc tay và chụp lại.`,
      metrics,
    };
  }

  return { valid: true, metrics };
}

/**
 * Validate a single document image file on the client before submitting.
 * Checks MIME type, file size, resolution, blur (Laplacian variance), brightness and glare.
 */
export async function validateDocumentImageFile(
  file: File,
  sideLabel: 'Mặt trước' | 'Mặt sau',
): Promise<ClientDocumentValidationResult> {
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_DOCUMENT_MIMES.has(mime)) {
    return {
      valid: false,
      error: `${sideLabel} sai định dạng (${mime || 'không xác định'}). Vui lòng sử dụng ảnh JPG hoặc PNG.`,
    };
  }

  if (file.size < MIN_FILE_BYTES) {
    return {
      valid: false,
      error: `${sideLabel} có dung lượng quá nhỏ. Vui lòng chọn ảnh rõ nét hơn.`,
    };
  }

  if (file.size > MAX_FILE_BYTES) {
    return {
      valid: false,
      error: `${sideLabel} vượt quá giới hạn 10MB. Vui lòng chọn ảnh nhẹ hơn.`,
    };
  }

  // Headless/non-DOM fallback (e.g., SSR or unit test without canvas)
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return { valid: true };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể đọc ảnh'));
      el.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;

    const canvas = document.createElement('canvas');
    const maxW = 320;
    const maxH = 200;
    const scale = Math.min(1, maxW / Math.max(1, width), maxH / Math.max(1, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return { valid: true };
    }

    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    const totalPixels = canvas.width * canvas.height;

    let lumSum = 0;
    let glarePixels = 0;
    for (let i = 0; i < data.length; i += 4) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      lumSum += lum;
      if (lum >= 248) glarePixels++;
    }

    const brightness = totalPixels > 0 ? lumSum / totalPixels : 128;
    const glareRatio = totalPixels > 0 ? glarePixels / totalPixels : 0;
    const blurScore = computeLaplacianVariance(ctx, 0, 0, canvas.width, canvas.height);

    return evaluateDocumentImageMetrics(sideLabel, {
      width,
      height,
      blurScore,
      brightness,
      glareRatio,
    });
  } catch {
    return {
      valid: false,
      error: `${sideLabel} bị lỗi tệp ảnh hoặc không thể mở. Vui lòng chọn ảnh JPG/PNG khác.`,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
