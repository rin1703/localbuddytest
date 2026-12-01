import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

export interface NormalizedPoint {
  x: number;
  y: number;
  z?: number;
}

export interface FaceFrameMetrics {
  faceDetected: boolean;
  yaw: number;
  inOval: boolean;
  alignmentHint: string | null;
  bbox: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
    centerX: number;
    centerY: number;
  } | null;
}

// MediaPipe 468-point Face Mesh indices matching HeadTurnVerifier's 68-point geometry:
//   - nose tip: index 1 (matches 68-point index 30)
//   - image-left outer eye corner (subject's right eye): index 33 (matches 68-point index 36)
//   - image-right outer eye corner (subject's left eye): index 263 (matches 68-point index 45)
const MP_NOSE_TIP = 1;
const MP_LEFT_EYE_OUTER = 33;
const MP_RIGHT_EYE_OUTER = 263;

const LOCAL_WASM_ROOT = '/mediapipe/wasm';
const CDN_WASM_ROOT = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm';
const LOCAL_MODEL_URL = '/models/face_landmarker.task';
const CDN_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

let landmarkerPromise: Promise<FaceLandmarker> | null = null;

/**
 * Estimate head yaw in degrees from raw (unmirrored) MediaPipe normalized landmarks.
 * Uses the exact same formula and sign convention as backend HeadTurnVerifier.ts:
 *   - Physical LEFT turn -> nose moves RIGHT in raw unmirrored video -> positive yaw (+1)
 *   - Physical RIGHT turn -> nose moves LEFT in raw unmirrored video -> negative yaw (-1)
 */
export function estimateYawFromMediaPipeLandmarks(landmarks: NormalizedPoint[]): number {
  if (!landmarks || landmarks.length <= MP_RIGHT_EYE_OUTER) return 0;

  const noseTip = landmarks[MP_NOSE_TIP];
  const leftEyeOuter = landmarks[MP_LEFT_EYE_OUTER];
  const rightEyeOuter = landmarks[MP_RIGHT_EYE_OUTER];
  if (!noseTip || !leftEyeOuter || !rightEyeOuter) return 0;

  const eyeMidX = (leftEyeOuter.x + rightEyeOuter.x) / 2;
  const interEyeDist = Math.abs(rightEyeOuter.x - leftEyeOuter.x);
  if (interEyeDist < 0.01) return 0;

  const offset = (noseTip.x - eyeMidX) / interEyeDist;
  return Math.max(-90, Math.min(90, offset * 90));
}

/**
 * Evaluate face bounding box, oval framing, and yaw from raw unmirrored landmarks.
 */
export function evaluateFaceFrameMetrics(landmarks: NormalizedPoint[] | null | undefined): FaceFrameMetrics {
  if (!landmarks || landmarks.length <= MP_RIGHT_EYE_OUTER) {
    return {
      faceDetected: false,
      yaw: 0,
      inOval: false,
      alignmentHint: 'Không thấy khuôn mặt — hãy đưa mặt vào trong khung oval',
      bbox: null,
    };
  }

  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < landmarks.length; i++) {
    const p = landmarks[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const yaw = estimateYawFromMediaPipeLandmarks(landmarks);

  let alignmentHint: string | null = null;
  if (width < 0.16 || height < 0.20) {
    alignmentHint = 'Hãy đưa mặt lại gần camera hơn';
  } else if (width > 0.78 || height > 0.85) {
    alignmentHint = 'Hãy đưa mặt ra xa camera một chút';
  } else if (centerX < 0.24 || centerX > 0.76 || centerY < 0.16 || centerY > 0.76) {
    alignmentHint = 'Hãy căn chỉnh khuôn mặt vào giữa khung oval';
  }

  return {
    faceDetected: true,
    yaw,
    inOval: alignmentHint === null,
    alignmentHint,
    bbox: { minX, minY, maxX, maxY, width, height, centerX, centerY },
  };
}

/**
 * Sample average brightness (0..255) in the central oval area of the video frame.
 */
export function computeVideoCenterBrightness(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
): number {
  const ctx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || video.videoWidth === 0 || video.videoHeight === 0) return 128;

  const w = 96;
  const h = 96;
  scratchCanvas.width = w;
  scratchCanvas.height = h;
  ctx.drawImage(video, 0, 0, w, h);

  const img = ctx.getImageData(24, 16, 48, 56).data;
  let sum = 0;
  const count = img.length / 4;
  for (let i = 0; i < img.length; i += 4) {
    sum += 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
  }
  return count > 0 ? sum / count : 128;
}

async function resolveWorkingModelUrl(): Promise<string> {
  try {
    const res = await fetch(LOCAL_MODEL_URL, { method: 'HEAD' });
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    // Guard against Nginx SPA fallback returning index.html with HTTP 200
    if (res.ok && !contentType.includes('text/html')) {
      return LOCAL_MODEL_URL;
    }
  } catch {
    // Fall back to official MediaPipe CDN
  }
  return CDN_MODEL_URL;
}

async function createLandmarkerInstance(): Promise<FaceLandmarker> {
  let vision;
  try {
    vision = await FilesetResolver.forVisionTasks(LOCAL_WASM_ROOT);
  } catch {
    vision = await FilesetResolver.forVisionTasks(CDN_WASM_ROOT);
  }

  const modelAssetPath = await resolveWorkingModelUrl();

  // Try GPU delegate first for smooth 30fps tracking; fall back to CPU on older WebViews.
  try {
    return await FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath, delegate: 'GPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  } catch {
    return await FaceLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath, delegate: 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }
}

/**
 * Lazily initialize and cache a singleton MediaPipe FaceLandmarker instance.
 */
export function getFaceLandmarker(): Promise<FaceLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = createLandmarkerInstance().catch((err) => {
      landmarkerPromise = null;
      throw err;
    });
  }
  return landmarkerPromise;
}
