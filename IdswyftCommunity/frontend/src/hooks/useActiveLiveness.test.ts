import { describe, it, expect } from 'vitest';
import {
  estimateYawFromMediaPipeLandmarks,
  evaluateFaceFrameMetrics,
  type NormalizedPoint,
} from '../utils/liveness/faceLandmarkerService';
import {
  evaluateHeadTurnProgress,
  isWithinFrontalTolerance,
  validateLivenessMetadataForSubmission,
  type LivenessMetadata,
} from './useActiveLiveness';
import { evaluateDocumentImageMetrics } from '../utils/documentImageValidator';

function makeMockLandmarks(noseX: number, leftEyeX = 0.4, rightEyeX = 0.6): NormalizedPoint[] {
  const pts: NormalizedPoint[] = Array.from({ length: 468 }, () => ({ x: 0.5, y: 0.45 }));
  // Set bounding box spanning oval
  pts[10] = { x: 0.35, y: 0.25 };
  pts[152] = { x: 0.65, y: 0.65 };
  // Key yaw landmarks: nose=1, viewer-left outer eye=33, viewer-right outer eye=263
  pts[1] = { x: noseX, y: 0.46 };
  pts[33] = { x: leftEyeX, y: 0.40 };
  pts[263] = { x: rightEyeX, y: 0.40 };
  return pts;
}

describe('Active Liveness yaw & direction alignment with HeadTurnVerifier', () => {
  it('computes ~0 deg yaw when facing straight ahead', () => {
    const lm = makeMockLandmarks(0.5, 0.4, 0.6);
    const yaw = estimateYawFromMediaPipeLandmarks(lm);
    expect(Math.abs(yaw)).toBeLessThan(0.1);
  });

  it('produces positive yaw for physical LEFT turn (nose moves right in raw unmirrored video)', () => {
    // interEyeDist = 0.2, eyeMid = 0.5, nose at 0.54 -> offset = +0.2 -> yaw = +18 deg
    const lm = makeMockLandmarks(0.54, 0.4, 0.6);
    const yaw = estimateYawFromMediaPipeLandmarks(lm);
    expect(yaw).toBeGreaterThan(13.5);

    const evalLeft = evaluateHeadTurnProgress(yaw, 0, 'left');
    expect(evalLeft.reachedTarget).toBe(true);
    expect(evalLeft.wrongDirection).toBe(false);

    const evalRight = evaluateHeadTurnProgress(yaw, 0, 'right');
    expect(evalRight.reachedTarget).toBe(false);
    expect(evalRight.wrongDirection).toBe(true);
  });

  it('produces negative yaw for physical RIGHT turn (nose moves left in raw unmirrored video)', () => {
    // nose at 0.46 -> offset = -0.2 -> yaw = -18 deg
    const lm = makeMockLandmarks(0.46, 0.4, 0.6);
    const yaw = estimateYawFromMediaPipeLandmarks(lm);
    expect(yaw).toBeLessThan(-13.5);

    const evalRight = evaluateHeadTurnProgress(yaw, 0, 'right');
    expect(evalRight.reachedTarget).toBe(true);
    expect(evalRight.wrongDirection).toBe(false);
  });

  it('rejects insufficient turn angle (< 12 deg)', () => {
    // nose at 0.52 -> offset = 0.1 -> yaw = +9 deg
    const lm = makeMockLandmarks(0.52, 0.4, 0.6);
    const yaw = estimateYawFromMediaPipeLandmarks(lm);
    const evalLeft = evaluateHeadTurnProgress(yaw, 0, 'left');
    expect(evalLeft.reachedTarget).toBe(false);
    expect(evalLeft.wrongDirection).toBe(false);
  });

  it('detects face out of oval when shifted far off-center', () => {
    const lm = Array.from({ length: 468 }, () => ({ x: 0.9, y: 0.9 }));
    const metrics = evaluateFaceFrameMetrics(lm);
    expect(metrics.faceDetected).toBe(true);
    expect(metrics.inOval).toBe(false);
    expect(metrics.alignmentHint).toBeTruthy();
  });

  it('validates return-to-center tolerance strictly within HeadTurnVerifier 8 deg limit', () => {
    expect(isWithinFrontalTolerance(4.5, 0)).toBe(true);
    expect(isWithinFrontalTolerance(9.0, 0)).toBe(false);
  });
});

describe('validateLivenessMetadataForSubmission', () => {
  const buildMetadata = (durationMs: number, overrides?: Partial<LivenessMetadata>): LivenessMetadata => ({
    challenge_type: 'head_turn',
    challenge_direction: 'right',
    start_timestamp: 1000,
    end_timestamp: 1000 + durationMs,
    frames: [
      { frame_base64: 'abc', timestamp: 1000, phase: 'turn1_start' },
      { frame_base64: 'abc', timestamp: 3000, phase: 'turn1_peak' },
      { frame_base64: 'abc', timestamp: 5000, phase: 'turn1_return' },
      { frame_base64: 'abc', timestamp: 5050, phase: 'turn_start' },
      { frame_base64: 'abc', timestamp: 7500, phase: 'turn_peak' },
      { frame_base64: 'abc', timestamp: 1000 + durationMs - 50, phase: 'turn_return' },
    ],
    ...overrides,
  });

  it('accepts valid 6-frame chronological metadata within 8-90s', () => {
    expect(validateLivenessMetadataForSubmission(buildMetadata(12000)).valid).toBe(true);
  });

  it('rejects challenge shorter than 8 seconds', () => {
    const res = validateLivenessMetadataForSubmission(buildMetadata(5000));
    expect(res.valid).toBe(false);
  });

  it('rejects challenge longer than 90 seconds', () => {
    const res = validateLivenessMetadataForSubmission(buildMetadata(95000));
    expect(res.valid).toBe(false);
  });

  it('rejects missing frames or non-chronological timestamps', () => {
    const missing = buildMetadata(12000);
    missing.frames = missing.frames.slice(0, 5);
    expect(validateLivenessMetadataForSubmission(missing).valid).toBe(false);

    const outOfOrder = buildMetadata(12000);
    outOfOrder.frames[2].timestamp = 2000;
    expect(validateLivenessMetadataForSubmission(outOfOrder).valid).toBe(false);
  });
});

describe('evaluateDocumentImageMetrics (per-side client quality check)', () => {
  it('passes sharp well-lit document image', () => {
    const res = evaluateDocumentImageMetrics('Mặt trước', {
      width: 1200,
      height: 800,
      blurScore: 140,
      brightness: 135,
      glareRatio: 0.04,
    });
    expect(res.valid).toBe(true);
  });

  it('flags blurry image with side-specific error message', () => {
    const res = evaluateDocumentImageMetrics('Mặt sau', {
      width: 1200,
      height: 800,
      blurScore: 6,
      brightness: 130,
      glareRatio: 0.02,
    });
    expect(res.valid).toBe(false);
    expect(res.error).toContain('Mặt sau');
  });

  it('flags glare / overexposed image', () => {
    const res = evaluateDocumentImageMetrics('Mặt trước', {
      width: 1200,
      height: 800,
      blurScore: 100,
      brightness: 210,
      glareRatio: 0.55,
    });
    expect(res.valid).toBe(false);
    expect(res.error).toContain('lóa');
  });
});
