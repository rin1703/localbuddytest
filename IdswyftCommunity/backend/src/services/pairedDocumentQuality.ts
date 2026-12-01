import sharp from 'sharp';
import { validateFileType } from '@/middleware/fileValidation.js';

export interface DocumentSideQualityCheck {
  valid: boolean;
  reason?: string;
  metrics?: {
    width: number;
    height: number;
    brightness: number;
    sharpness: number;
    glareRatio: number;
    mimeType: string;
  };
}

export interface PairedDocumentQualityResult {
  valid: boolean;
  side_errors: {
    front?: string;
    back?: string;
  };
  front: DocumentSideQualityCheck;
  back?: DocumentSideQualityCheck;
}

const MIN_FILE_BYTES = 10 * 1024; // 10 KB
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;
const MIN_BRIGHTNESS = 28;
const MAX_BRIGHTNESS = 242;
const MAX_GLARE_RATIO = 0.38;
const MIN_SHARPNESS_VARIANCE = 18;

/**
 * Lightweight buffer-based quality & MIME pre-check for an uploaded ID side.
 * Runs BEFORE mutating VerificationSession state so a blurry/dark/glare/invalid
 * image can be rejected per-side without transitioning the session to HARD_REJECTED.
 */
export async function checkDocumentImageQuality(
  buffer: Buffer,
  sideLabel: 'Mặt trước' | 'Mặt sau',
): Promise<DocumentSideQualityCheck> {
  if (!buffer || buffer.length < MIN_FILE_BYTES) {
    return {
      valid: false,
      reason: `${sideLabel} có dung lượng quá nhỏ hoặc không hợp lệ. Vui lòng chụp lại ảnh rõ nét hơn.`,
    };
  }

  if (buffer.length > MAX_FILE_BYTES) {
    return {
      valid: false,
      reason: `${sideLabel} vượt quá giới hạn 10MB. Vui lòng chọn ảnh nhỏ hơn.`,
    };
  }

  const fileType = await validateFileType(buffer);
  if (!fileType.valid) {
    return {
      valid: false,
      reason: `${sideLabel} sai định dạng (${fileType.detectedType || 'không xác định'}). Chỉ hỗ trợ JPG, PNG hoặc PDF.`,
    };
  }

  // PDFs bypass raster pixel checks here and continue to OCR/extraction pipeline.
  if (fileType.detectedType === 'application/pdf') {
    return {
      valid: true,
      metrics: {
        width: 0,
        height: 0,
        brightness: 128,
        sharpness: 100,
        glareRatio: 0,
        mimeType: 'application/pdf',
      },
    };
  }

  try {
    const metadata = await sharp(buffer).metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;

    if (width < MIN_WIDTH || height < MIN_HEIGHT) {
      return {
        valid: false,
        reason: `${sideLabel} có độ phân giải quá thấp (${width}x${height}). Vui lòng chụp rõ hơn (tối thiểu ${MIN_WIDTH}x${MIN_HEIGHT}).`,
      };
    }

    // Downsample to a fast grayscale grid for brightness, glare, and Laplacian blur metrics.
    const { data, info } = await sharp(buffer)
      .rotate()
      .resize(320, 200, { fit: 'inside', withoutEnlargement: true })
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const w = info.width;
    const h = info.height;
    const totalPixels = w * h;

    if (totalPixels === 0) {
      return {
        valid: false,
        reason: `${sideLabel} không thể đọc dữ liệu ảnh. Vui lòng chọn ảnh khác.`,
      };
    }

    let brightnessSum = 0;
    let glarePixels = 0;
    for (let i = 0; i < totalPixels; i++) {
      const v = data[i];
      brightnessSum += v;
      if (v >= 248) glarePixels++;
    }
    const brightness = brightnessSum / totalPixels;
    const glareRatio = glarePixels / totalPixels;

    // 4-neighbor Laplacian variance (measures focus/sharpness)
    let lapSum = 0;
    let lapSqSum = 0;
    let lapCount = 0;
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        const lap =
          data[idx - w] +
          data[idx + w] +
          data[idx - 1] +
          data[idx + 1] -
          4 * data[idx];
        lapSum += lap;
        lapSqSum += lap * lap;
        lapCount++;
      }
    }
    const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
    const sharpness = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - lapMean * lapMean) : 0;

    const metrics = {
      width,
      height,
      brightness: Number(brightness.toFixed(1)),
      sharpness: Number(sharpness.toFixed(1)),
      glareRatio: Number(glareRatio.toFixed(3)),
      mimeType: fileType.detectedType || 'image/jpeg',
    };

    if (brightness < MIN_BRIGHTNESS) {
      return {
        valid: false,
        reason: `${sideLabel} quá tối. Vui lòng chụp ở nơi đủ ánh sáng.`,
        metrics,
      };
    }

    if (brightness > MAX_BRIGHTNESS || glareRatio > MAX_GLARE_RATIO) {
      return {
        valid: false,
        reason: `${sideLabel} bị lóa sáng hoặc cháy sáng. Hãy nghiêng nhẹ giấy tờ để tránh ánh đèn phản chiếu.`,
        metrics,
      };
    }

    if (sharpness < MIN_SHARPNESS_VARIANCE) {
      return {
        valid: false,
        reason: `${sideLabel} bị mờ hoặc mất nét. Vui lòng giữ chắc tay và chụp lại rõ nét.`,
        metrics,
      };
    }

    return { valid: true, metrics };
  } catch {
    return {
      valid: false,
      reason: `${sideLabel} bị lỗi tệp ảnh hoặc không thể giải mã. Vui lòng chọn ảnh JPG/PNG khác.`,
    };
  }
}

export async function checkPairedDocumentsQuality(
  frontBuffer: Buffer,
  backBuffer?: Buffer | null,
): Promise<PairedDocumentQualityResult> {
  const front = await checkDocumentImageQuality(frontBuffer, 'Mặt trước');
  const back = backBuffer
    ? await checkDocumentImageQuality(backBuffer, 'Mặt sau')
    : undefined;

  const side_errors: { front?: string; back?: string } = {};
  if (!front.valid && front.reason) side_errors.front = front.reason;
  if (back && !back.valid && back.reason) side_errors.back = back.reason;

  return {
    valid: front.valid && (back ? back.valid : true),
    side_errors,
    front,
    back,
  };
}
