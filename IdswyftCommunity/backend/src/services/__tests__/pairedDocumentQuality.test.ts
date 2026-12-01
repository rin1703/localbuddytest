import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { checkPairedDocumentsQuality } from '../pairedDocumentQuality.js';

async function createSharpCheckeredJpeg(width = 800, height = 500): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  // Deterministic high-detail texture simulating text/photo detail (>20KB compressed JPEG)
  let seed = 1337;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const idx = (y * width + x) * 3;
      const edge = ((x % 12 < 6) !== (y % 12 < 6)) ? 190 : 60;
      const noise = (seed % 30) - 15;
      const v = Math.max(20, Math.min(235, edge + noise));
      raw[idx] = v;
      raw[idx + 1] = Math.max(20, Math.min(235, v - 5));
      raw[idx + 2] = Math.max(20, Math.min(235, v + 5));
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 92 })
    .toBuffer();
}

async function createBlurryFlatJpeg(width = 800, height = 500, level = 120): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3, level);
  // Smooth low-frequency gradient -> near-zero Laplacian variance, padded EXIF/comment isn't needed with smooth waves
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const v = Math.round(level + Math.sin(x / 40) * 18 + Math.cos(y / 40) * 18);
      raw[idx] = v;
      raw[idx + 1] = v;
      raw[idx + 2] = v;
    }
  }
  const jpg = await sharp(raw, { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 100 })
    .toBuffer();
  // Ensure buffer exceeds 10KB minimum so blur check (not file-size check) is exercised
  if (jpg.length < 12 * 1024) {
    return Buffer.concat([jpg, Buffer.alloc(12 * 1024 - jpg.length, 0)]);
  }
  return jpg;
}

describe('checkPairedDocumentsQuality', () => {
  it('passes when both front and back images are valid and sharp', async () => {
    const front = await createSharpCheckeredJpeg();
    const back = await createSharpCheckeredJpeg();
    const result = await checkPairedDocumentsQuality(front, back);
    expect(result.valid).toBe(true);
    expect(result.side_errors).toEqual({});
  });

  it('reports error ONLY for blurry back while keeping sharp front valid', async () => {
    const front = await createSharpCheckeredJpeg();
    const back = await createBlurryFlatJpeg();
    const result = await checkPairedDocumentsQuality(front, back);
    expect(result.valid).toBe(false);
    expect(result.front.valid).toBe(true);
    expect(result.back?.valid).toBe(false);
    expect(result.side_errors.front).toBeUndefined();
    expect(result.side_errors.back).toBeTruthy();
  });

  it('reports format error ONLY for invalid front bytes while keeping valid back', async () => {
    const invalidFront = Buffer.alloc(20 * 1024, 0x41); // plain ASCII, not JPEG/PNG/PDF
    const back = await createSharpCheckeredJpeg();
    const result = await checkPairedDocumentsQuality(invalidFront, back);
    expect(result.valid).toBe(false);
    expect(result.side_errors.front).toContain('Mặt trước');
    expect(result.side_errors.back).toBeUndefined();
  });
});
