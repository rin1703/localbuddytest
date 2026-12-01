import { useEffect, useRef, useState, useCallback } from 'react';
import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import {
  computeVideoCenterBrightness,
  evaluateFaceFrameMetrics,
  getFaceLandmarker,
} from '../utils/liveness/faceLandmarkerService';

// ─── Types ──────────────────────────────────────────────

/**
 * 7-stage real landmark-driven Active Liveness flow:
 *   1. preparing    — camera & FaceLandmarker ready, lighting + oval check
 *   2. center_align — face frontal, centered, and steady
 *   3. turn1        — first head turn (random left/right), real yaw >= 12°
 *   4. return1      — return to frontal within tolerance
 *   5. turn2        — second head turn (scored challenge_direction), real yaw >= 12°
 *   6. return2      — return to frontal & satisfy >= 8s minimum challenge duration
 *   7. submitting   — validate 6 frames + timestamps + capture final selfie blob
 * Terminal UI states: completed (handed off to backend) | failed
 */
export type LivenessPhase =
  | 'preparing'
  | 'center_align'
  | 'turn1'
  | 'return1'
  | 'turn2'
  | 'return2'
  | 'submitting'
  | 'completed'
  | 'failed';

export type LivenessErrorCategory = 'action_error' | 'camera_error' | 'backend_error' | null;

export type ChallengeDirection = 'left' | 'right';

export type AnalysisFramePhase =
  | 'turn1_start'
  | 'turn1_peak'
  | 'turn1_return'
  | 'turn_start'
  | 'turn_peak'
  | 'turn_return';

export interface AnalysisFrame {
  frame_base64: string;
  timestamp: number;
  phase: AnalysisFramePhase;
  color_rgb?: [number, number, number];
}

export interface LivenessMetadata {
  challenge_type: 'head_turn';
  challenge_direction: ChallengeDirection;
  frames: AnalysisFrame[];
  color_sequence?: [number, number, number][];
  start_timestamp: number;
  end_timestamp: number;
  screen_width?: number;
  screen_height?: number;
  virtual_camera_check?: {
    label: string;
    suspected_virtual: boolean;
  };
}

export interface UseActiveLivenessOptions {
  videoElement: HTMLVideoElement | null;
  canvasElement: HTMLCanvasElement | null;
  enabled: boolean;
  onComplete: (bestFrame: Blob, metadata: LivenessMetadata) => void;
  /** Maximum wait per individual action stage (default 14s, within 10–15s) */
  stepTimeoutMs?: number;
  /** Maximum total challenge duration (must stay <= HeadTurnVerifier's 90s) */
  maxTotalDurationMs?: number;
}

export interface UseActiveLivenessReturn {
  phase: LivenessPhase;
  stageNumber: number; // 1..7
  direction: ChallengeDirection;
  instruction: string;
  guidanceHint: string | null;
  progress: number; // 0..1 overall progress
  turnProgress: number; // 0..1 live yaw progress for current turn
  faceDetected: boolean;
  faceInOval: boolean;
  lightingOk: boolean;
  currentYaw: number;
  modelReady: boolean;
  error: string | null;
  errorCategory: LivenessErrorCategory;
  retry: () => void;
}

// ─── Constants (aligned with shared HeadTurnVerifier.ts) ─

export const MIN_TURN_YAW_DEG = 13.5; // > HeadTurnVerifier MIN_YAW_DELTA (12°) with safety margin
export const RETURN_CENTER_TOLERANCE_DEG = 6.5; // < HeadTurnVerifier RETURN_YAW_TOLERANCE (8°)
export const INITIAL_FRONTAL_TOLERANCE_DEG = 9.0;
export const WRONG_DIRECTION_THRESHOLD_DEG = 8.0;

export const MIN_TOTAL_CHALLENGE_MS = 8200; // > HeadTurnVerifier MIN_CHALLENGE_DURATION (8000ms)
export const MAX_TOTAL_CHALLENGE_MS = 85000; // < HeadTurnVerifier MAX_CHALLENGE_DURATION (90000ms)
export const DEFAULT_STEP_TIMEOUT_MS = 14000; // 14s per action stage (10–15s window)
const CAMERA_STALL_TIMEOUT_MS = 4500;

const CENTER_ALIGN_HOLD_MS = 700;
const TURN_PEAK_HOLD_MS = 280;
const RETURN_HOLD_MS = 450;

const MIN_LIGHTING_BRIGHTNESS = 32;
const MAX_LIGHTING_BRIGHTNESS = 245;

const MAX_ANALYSIS_WIDTH = 640;
const MAX_ANALYSIS_HEIGHT = 480;
const MAX_FRAME_BASE64_LENGTH = 200_000;

const REQUIRED_FRAME_PHASES: AnalysisFramePhase[] = [
  'turn1_start',
  'turn1_peak',
  'turn1_return',
  'turn_start',
  'turn_peak',
  'turn_return',
];

const VIRTUAL_CAMERA_REGEX = /obs|virtual|manycam|snap camera|fake|xsplit|streamlabs/i;

// ─── Pure exported helpers (unit-testable) ───────────────

export function pickRandomDirection(): ChallengeDirection {
  return Math.random() < 0.5 ? 'left' : 'right';
}

export function oppositeDirection(dir: ChallengeDirection): ChallengeDirection {
  return dir === 'left' ? 'right' : 'left';
}

/**
 * Evaluate directional head turn against HeadTurnVerifier's raw yaw sign convention:
 *   - 'left'  -> positive yaw shift (+1)
 *   - 'right' -> negative yaw shift (-1)
 */
export function evaluateHeadTurnProgress(
  currentYaw: number,
  baselineYaw: number,
  direction: ChallengeDirection,
  targetDeg: number = MIN_TURN_YAW_DEG,
): {
  yawShift: number;
  directionalDelta: number;
  reachedTarget: boolean;
  wrongDirection: boolean;
  turnRatio: number;
} {
  const expectedSign = direction === 'left' ? 1 : -1;
  const yawShift = currentYaw - baselineYaw;
  const directionalDelta = yawShift * expectedSign;
  return {
    yawShift,
    directionalDelta,
    reachedTarget: directionalDelta >= targetDeg,
    wrongDirection: directionalDelta <= -WRONG_DIRECTION_THRESHOLD_DEG,
    turnRatio: Math.max(0, Math.min(1, directionalDelta / targetDeg)),
  };
}

export function isWithinFrontalTolerance(
  currentYaw: number,
  baselineYaw: number,
  toleranceDeg: number = RETURN_CENTER_TOLERANCE_DEG,
): boolean {
  return Math.abs(currentYaw - baselineYaw) <= toleranceDeg;
}

/**
 * Validate LivenessMetadata strictly against headTurnLivenessSchema & HeadTurnVerifier
 * constraints before sending to backend.
 */
export function validateLivenessMetadataForSubmission(
  metadata: LivenessMetadata,
): { valid: boolean; reason?: string } {
  if (metadata.challenge_type !== 'head_turn') {
    return { valid: false, reason: 'Invalid challenge_type' };
  }
  if (metadata.frames.length !== REQUIRED_FRAME_PHASES.length) {
    return {
      valid: false,
      reason: `Thiếu khung hình xác minh (${metadata.frames.length}/${REQUIRED_FRAME_PHASES.length}).`,
    };
  }

  for (let i = 0; i < REQUIRED_FRAME_PHASES.length; i++) {
    const frame = metadata.frames[i];
    if (frame.phase !== REQUIRED_FRAME_PHASES[i]) {
      return { valid: false, reason: `Sai thứ tự phase khung hình (${frame.phase}).` };
    }
    if (!frame.frame_base64 || frame.frame_base64.length > MAX_FRAME_BASE64_LENGTH) {
      return { valid: false, reason: `Khung hình ${frame.phase} không hợp lệ hoặc quá dung lượng.` };
    }
    if (i > 0 && frame.timestamp < metadata.frames[i - 1].timestamp) {
      return { valid: false, reason: 'Thứ tự thời gian khung hình không hợp lệ.' };
    }
  }

  const duration = metadata.end_timestamp - metadata.start_timestamp;
  if (duration < 8000) {
    return { valid: false, reason: 'Thời lượng thử thách quá ngắn (cần tối thiểu 8 giây).' };
  }
  if (duration > 90000) {
    return { valid: false, reason: 'Thời lượng thử thách vượt quá 90 giây. Vui lòng thử lại.' };
  }

  return { valid: true };
}

export function getStageNumber(phase: LivenessPhase): number {
  switch (phase) {
    case 'preparing': return 1;
    case 'center_align': return 2;
    case 'turn1': return 3;
    case 'return1': return 4;
    case 'turn2': return 5;
    case 'return2': return 6;
    case 'submitting':
    case 'completed': return 7;
    case 'failed': return 1;
  }
}

function getInstructionForPhase(phase: LivenessPhase, direction: ChallengeDirection): string {
  switch (phase) {
    case 'preparing':
      return 'Đang chuẩn bị camera và nhận diện khuôn mặt...';
    case 'center_align':
      return 'Nhìn thẳng vào camera và giữ yên trong khung oval';
    case 'turn1':
      return direction === 'left'
        ? 'Từ từ quay đầu sang TRÁI'
        : 'Từ từ quay đầu sang PHẢI';
    case 'return1':
      return 'Quay lại nhìn thẳng vào camera';
    case 'turn2':
      return direction === 'left'
        ? 'Tiếp theo, từ từ quay đầu sang TRÁI'
        : 'Tiếp theo, từ từ quay đầu sang PHẢI';
    case 'return2':
      return 'Quay lại chính diện và giữ yên để hoàn tất';
    case 'submitting':
      return 'Đang tạo ảnh chân dung và gửi xác minh...';
    case 'completed':
      return 'Đã ghi nhận thao tác — đang chờ máy chủ xác minh...';
    case 'failed':
      return 'Chưa hoàn thành kiểm tra người thật';
  }
}

/**
 * Capture raw (unmirrored) video frame as base64 JPEG under 200KB schema cap.
 */
function captureFrameAsBase64(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  quality = 0.68,
): string {
  const srcW = video.videoWidth || 640;
  const srcH = video.videoHeight || 480;
  const scale = Math.min(1, MAX_ANALYSIS_WIDTH / srcW, MAX_ANALYSIS_HEIGHT / srcH);
  canvas.width = Math.max(1, Math.round(srcW * scale));
  canvas.height = Math.max(1, Math.round(srcH * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  let encoded = canvas.toDataURL('image/jpeg', quality).replace(/^data:image\/jpeg;base64,/, '');
  // Safety down-quality if frame somehow exceeds 200K char schema cap
  if (encoded.length > MAX_FRAME_BASE64_LENGTH) {
    encoded = canvas.toDataURL('image/jpeg', 0.5).replace(/^data:image\/jpeg;base64,/, '');
  }
  return encoded;
}

// ─── Hook ────────────────────────────────────────────────

export function useActiveLiveness(options: UseActiveLivenessOptions): UseActiveLivenessReturn {
  const {
    videoElement,
    canvasElement,
    enabled,
    onComplete,
    stepTimeoutMs = DEFAULT_STEP_TIMEOUT_MS,
    maxTotalDurationMs = MAX_TOTAL_CHALLENGE_MS,
  } = options;

  const [phase, setPhase] = useState<LivenessPhase>('preparing');
  const [direction, setDirection] = useState<ChallengeDirection>(pickRandomDirection);
  const [guidanceHint, setGuidanceHint] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [turnProgress, setTurnProgress] = useState(0);
  const [faceDetected, setFaceDetected] = useState(false);
  const [faceInOval, setFaceInOval] = useState(false);
  const [lightingOk, setLightingOk] = useState(true);
  const [currentYaw, setCurrentYaw] = useState(0);
  const [modelReady, setModelReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCategory, setErrorCategory] = useState<LivenessErrorCategory>(null);
  const [runNonce, setRunNonce] = useState(0);

  const phaseRef = useRef<LivenessPhase>('preparing');
  const directionRef = useRef<ChallengeDirection>(direction);
  const scoredDirectionRef = useRef<ChallengeDirection>(oppositeDirection(direction));
  const framesRef = useRef<AnalysisFrame[]>([]);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const virtualCameraRef = useRef<{ label: string; suspected_virtual: boolean } | undefined>(undefined);

  const challengeStartRef = useRef<number>(0);
  const stepEnteredAtRef = useRef<number>(0);
  const holdSinceRef = useRef<number | null>(null);
  const baselineYawRef = useRef<number>(0);
  const smoothedYawRef = useRef<number>(0);
  const lastTimestampRef = useRef<number>(0);
  const lastVideoTimeRef = useRef<number>(-1);
  const lastVideoAdvanceAtRef = useRef<number>(0);
  const lastBrightnessCheckRef = useRef<number>(0);
  const lightingOkRef = useRef<boolean>(true);
  const finalizingRef = useRef<boolean>(false);

  const setStage = useCallback((next: LivenessPhase) => {
    phaseRef.current = next;
    holdSinceRef.current = null;
    stepEnteredAtRef.current = performance.now();
    setPhase(next);
  }, []);

  const failChallenge = useCallback((category: Exclude<LivenessErrorCategory, null>, message: string) => {
    phaseRef.current = 'failed';
    holdSinceRef.current = null;
    setPhase('failed');
    setErrorCategory(category);
    setError(message);
    setGuidanceHint(null);
  }, []);

  const pushFrame = useCallback(
    (framePhase: AnalysisFramePhase, video: HTMLVideoElement, canvas: HTMLCanvasElement): boolean => {
      const base64 = captureFrameAsBase64(video, canvas);
      if (!base64) return false;
      const now = performance.now();
      const monotonicTs = Math.max(now, lastTimestampRef.current + 1);
      lastTimestampRef.current = monotonicTs;
      framesRef.current.push({
        frame_base64: base64,
        timestamp: monotonicTs,
        phase: framePhase,
      });
      return true;
    },
    [],
  );

  const finalizeAndSubmit = useCallback(
    (video: HTMLVideoElement, canvas: HTMLCanvasElement) => {
      if (finalizingRef.current) return;
      finalizingRef.current = true;
      setStage('submitting');
      setProgress(0.95);
      setTurnProgress(0);
      setGuidanceHint(null);

      const endTimestamp = Math.max(performance.now(), lastTimestampRef.current + 1);
      lastTimestampRef.current = endTimestamp;

      const metadata: LivenessMetadata = {
        challenge_type: 'head_turn',
        challenge_direction: scoredDirectionRef.current,
        frames: [...framesRef.current],
        start_timestamp: challengeStartRef.current,
        end_timestamp: endTimestamp,
        screen_width: window.innerWidth,
        screen_height: window.innerHeight,
        virtual_camera_check: virtualCameraRef.current,
      };

      const validation = validateLivenessMetadataForSubmission(metadata);
      if (!validation.valid) {
        finalizingRef.current = false;
        failChallenge('action_error', validation.reason || 'Dữ liệu xác minh liveness chưa đầy đủ. Vui lòng thử lại.');
        return;
      }

      // Capture final high-quality frontal portrait JPEG
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finalizingRef.current = false;
        failChallenge('camera_error', 'Không thể chụp khung hình từ camera. Vui lòng khởi động lại camera.');
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(
        (blob) => {
          if (!blob) {
            finalizingRef.current = false;
            failChallenge('camera_error', 'Không thể tạo ảnh chân dung từ camera. Vui lòng thử lại.');
            return;
          }
          setProgress(1);
          setStage('completed');
          onComplete(blob, metadata);
        },
        'image/jpeg',
        0.92,
      );
    },
    [failChallenge, onComplete, setStage],
  );

  // ── Virtual camera check on stream ready ──
  useEffect(() => {
    if (!enabled || !videoElement) return;
    const stream = videoElement.srcObject as MediaStream | null;
    const track = stream?.getVideoTracks()[0];
    if (track) {
      virtualCameraRef.current = {
        label: track.label,
        suspected_virtual: VIRTUAL_CAMERA_REGEX.test(track.label),
      };
    }
  }, [enabled, videoElement]);

  // ── Load MediaPipe FaceLandmarker when enabled ──
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setModelReady(false);

    getFaceLandmarker()
      .then((instance) => {
        if (cancelled) return;
        landmarkerRef.current = instance;
        setModelReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Failed to load MediaPipe FaceLandmarker:', err);
        failChallenge(
          'camera_error',
          'Không thể khởi tạo mô hình nhận diện khuôn mặt. Kiểm tra kết nối mạng và thử lại.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, failChallenge, runNonce]);

  // ── Main real-time landmark tracking loop ──
  useEffect(() => {
    if (!enabled || !videoElement || !canvasElement || !modelReady || !landmarkerRef.current) {
      return;
    }

    if (!scratchCanvasRef.current && typeof document !== 'undefined') {
      scratchCanvasRef.current = document.createElement('canvas');
    }

    let cancelled = false;
    let rafId = 0;

    // Reset session state for a fresh run
    const firstDir = pickRandomDirection();
    directionRef.current = firstDir;
    scoredDirectionRef.current = oppositeDirection(firstDir);
    setDirection(firstDir);
    framesRef.current = [];
    challengeStartRef.current = 0;
    lastTimestampRef.current = 0;
    smoothedYawRef.current = 0;
    baselineYawRef.current = 0;
    finalizingRef.current = false;
    lastVideoTimeRef.current = videoElement.currentTime;
    lastVideoAdvanceAtRef.current = performance.now();
    lastBrightnessCheckRef.current = 0;
    lightingOkRef.current = true;
    setLightingOk(true);
    setError(null);
    setErrorCategory(null);
    setProgress(0.05);
    setTurnProgress(0);
    setStage('preparing');

    let lastDetectTs = 0;

    const tick = () => {
      if (cancelled) return;
      const currentPhase = phaseRef.current;
      if (currentPhase === 'submitting' || currentPhase === 'completed' || currentPhase === 'failed') {
        return;
      }

      const now = performance.now();

      // Detect frozen / stalled camera stream
      if (videoElement.readyState >= 2 && videoElement.videoWidth > 0) {
        if (videoElement.currentTime !== lastVideoTimeRef.current) {
          lastVideoTimeRef.current = videoElement.currentTime;
          lastVideoAdvanceAtRef.current = now;
        } else if (now - lastVideoAdvanceAtRef.current > CAMERA_STALL_TIMEOUT_MS) {
          failChallenge(
            'camera_error',
            'Hình ảnh camera bị đứng hình. Vui lòng khởi động lại camera và thử lại.',
          );
          return;
        }
      } else {
        rafId = requestAnimationFrame(tick);
        return;
      }

      // Check global 90s cap once challenge has begun
      if (challengeStartRef.current > 0 && now - challengeStartRef.current > maxTotalDurationMs) {
        failChallenge(
          'action_error',
          'Phiên kiểm tra người thật vượt quá thời gian cho phép. Vui lòng thử lại.',
        );
        return;
      }

      // Check per-stage timeout (10–15s per action stage)
      if (currentPhase !== 'preparing' && now - stepEnteredAtRef.current > stepTimeoutMs) {
        const stepTimeoutMessages: Record<LivenessPhase, string> = {
          preparing: 'Không thể chuẩn bị camera.',
          center_align: 'Chưa nhận diện được khuôn mặt chính diện trong khung. Vui lòng thử lại.',
          turn1: `Bạn chưa quay đầu đủ góc sang ${directionRef.current === 'left' ? 'trái' : 'phải'}. Vui lòng thử lại.`,
          return1: 'Bạn chưa quay mặt trở lại chính diện. Vui lòng thử lại.',
          turn2: `Bạn chưa quay đầu đủ góc sang ${directionRef.current === 'left' ? 'trái' : 'phải'}. Vui lòng thử lại.`,
          return2: 'Bạn chưa quay mặt về chính diện để hoàn tất. Vui lòng thử lại.',
          submitting: '',
          completed: '',
          failed: '',
        };
        failChallenge('action_error', stepTimeoutMessages[currentPhase] || 'Thao tác quá thời gian. Vui lòng thử lại.');
        return;
      }

      // Throttle landmark inference to ~15-20 fps (every ~55ms) for smooth WebView performance
      if (now - lastDetectTs < 55) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      lastDetectTs = now;

      // Sample lighting periodically (~500ms)
      let lightHint: string | null = null;
      if (scratchCanvasRef.current && now - lastBrightnessCheckRef.current > 500) {
        lastBrightnessCheckRef.current = now;
        const brightness = computeVideoCenterBrightness(videoElement, scratchCanvasRef.current);
        const ok = brightness >= MIN_LIGHTING_BRIGHTNESS && brightness <= MAX_LIGHTING_BRIGHTNESS;
        lightingOkRef.current = ok;
        setLightingOk(ok);
        if (brightness < MIN_LIGHTING_BRIGHTNESS) {
          lightHint = 'Ánh sáng quá tối — hãy di chuyển đến nơi đủ sáng';
        } else if (brightness > MAX_LIGHTING_BRIGHTNESS) {
          lightHint = 'Ánh sáng quá chói — hãy tránh nguồn sáng chiếu trực tiếp';
        }
      }

      // Run MediaPipe FaceLandmarker on raw unmirrored video frame
      let landmarks = null;
      try {
        const result = landmarkerRef.current!.detectForVideo(videoElement, now);
        landmarks = result.faceLandmarks?.[0] ?? null;
      } catch {
        // Ignore single-frame inference hiccup
        rafId = requestAnimationFrame(tick);
        return;
      }

      const metrics = evaluateFaceFrameMetrics(landmarks);
      setFaceDetected(metrics.faceDetected);
      setFaceInOval(metrics.inOval);

      if (metrics.faceDetected) {
        // Exponential moving average to smooth micro-jitter
        smoothedYawRef.current = smoothedYawRef.current * 0.55 + metrics.yaw * 0.45;
        setCurrentYaw(Number(smoothedYawRef.current.toFixed(1)));
      }

      const yaw = smoothedYawRef.current;

      // ── Stage 1: Preparing (model ready + lighting + initial face detected) ──
      if (currentPhase === 'preparing') {
        if (!lightingOkRef.current) {
          setGuidanceHint(lightHint || 'Điều chỉnh ánh sáng phù hợp trước khi bắt đầu');
        } else if (!metrics.faceDetected || !metrics.inOval) {
          setGuidanceHint(metrics.alignmentHint);
        } else {
          setGuidanceHint(null);
          setProgress(1 / 7);
          setStage('center_align');
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      // Temporary face loss in active stages: pause hold timer & prompt user (don't immediately fail)
      if (!metrics.faceDetected || !metrics.inOval) {
        holdSinceRef.current = null;
        setTurnProgress(0);
        setGuidanceHint(metrics.alignmentHint || 'Đưa khuôn mặt vào giữa khung oval để tiếp tục');
        rafId = requestAnimationFrame(tick);
        return;
      }

      // ── Stage 2: Center alignment (look straight ahead & hold steady) ──
      if (currentPhase === 'center_align') {
        if (!lightingOkRef.current) {
          holdSinceRef.current = null;
          setGuidanceHint(lightHint || 'Cần ánh sáng rõ hơn trên khuôn mặt');
        } else if (Math.abs(yaw) > INITIAL_FRONTAL_TOLERANCE_DEG) {
          holdSinceRef.current = null;
          setGuidanceHint('Hãy giữ đầu thẳng chính diện nhìn vào camera');
        } else {
          setGuidanceHint('Giữ yên mặt chính diện...');
          if (holdSinceRef.current === null) holdSinceRef.current = now;
          const held = now - holdSinceRef.current;
          setProgress(1 / 7 + (Math.min(1, held / CENTER_ALIGN_HOLD_MS) * 1) / 7);

          if (held >= CENTER_ALIGN_HOLD_MS) {
            baselineYawRef.current = yaw;
            challengeStartRef.current = now;
            lastTimestampRef.current = now - 1;
            const ok = pushFrame('turn1_start', videoElement, canvasElement);
            if (!ok) {
              failChallenge('camera_error', 'Không thể chụp khung hình nền từ camera.');
              return;
            }
            setGuidanceHint(null);
            setProgress(2 / 7);
            setStage('turn1');
          }
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      // ── Stage 3 (Turn 1) & Stage 5 (Turn 2) ──
      if (currentPhase === 'turn1' || currentPhase === 'turn2') {
        const dir = directionRef.current;
        const turnEval = evaluateHeadTurnProgress(yaw, baselineYawRef.current, dir);
        setTurnProgress(turnEval.turnRatio);

        if (turnEval.wrongDirection) {
          holdSinceRef.current = null;
          setGuidanceHint(
            dir === 'left'
              ? 'Bạn đang quay nhầm hướng — hãy quay sang TRÁI'
              : 'Bạn đang quay nhầm hướng — hãy quay sang PHẢI',
          );
        } else if (!turnEval.reachedTarget) {
          holdSinceRef.current = null;
          setGuidanceHint(
            turnEval.directionalDelta > 5
              ? `Quay thêm một chút sang ${dir === 'left' ? 'trái' : 'phải'}...`
              : null,
          );
        } else {
          setGuidanceHint('Tốt lắm, giữ nguyên 1 giây...');
          if (holdSinceRef.current === null) holdSinceRef.current = now;
          if (now - holdSinceRef.current >= TURN_PEAK_HOLD_MS) {
            const framePhase: AnalysisFramePhase =
              currentPhase === 'turn1' ? 'turn1_peak' : 'turn_peak';
            const ok = pushFrame(framePhase, videoElement, canvasElement);
            if (!ok) {
              failChallenge('camera_error', 'Không thể chụp khung hình quay đầu.');
              return;
            }
            setTurnProgress(0);
            setGuidanceHint(null);
            if (currentPhase === 'turn1') {
              setProgress(3 / 7);
              setStage('return1');
            } else {
              setProgress(5 / 7);
              setStage('return2');
            }
          }
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      // ── Stage 4 (Return 1) & Stage 6 (Return 2) ──
      if (currentPhase === 'return1' || currentPhase === 'return2') {
        const centered = isWithinFrontalTolerance(yaw, baselineYawRef.current);
        if (!centered) {
          holdSinceRef.current = null;
          setGuidanceHint('Hãy quay mặt trở lại nhìn thẳng vào camera');
        } else {
          if (holdSinceRef.current === null) holdSinceRef.current = now;
          const held = now - holdSinceRef.current;

          if (currentPhase === 'return1') {
            setGuidanceHint('Giữ thẳng chính diện...');
            if (held >= RETURN_HOLD_MS) {
              const ok1 = pushFrame('turn1_return', videoElement, canvasElement);
              // Refresh frontal baseline for the scored second turn
              baselineYawRef.current = yaw;
              const ok2 = pushFrame('turn_start', videoElement, canvasElement);
              if (!ok1 || !ok2) {
                failChallenge('camera_error', 'Không thể ghi nhận khung hình chính diện.');
                return;
              }
              directionRef.current = scoredDirectionRef.current;
              setDirection(scoredDirectionRef.current);
              setGuidanceHint(null);
              setProgress(4 / 7);
              setStage('turn2');
            }
          } else {
            // Stage 6: Ensure total challenge duration >= 8.2s for HeadTurnVerifier temporal_plausibility
            const elapsed = now - challengeStartRef.current;
            const remainingMinMs = MIN_TOTAL_CHALLENGE_MS - elapsed;
            if (held < RETURN_HOLD_MS || remainingMinMs > 0) {
              setGuidanceHint('Giữ thẳng chính diện để hoàn tất...');
            } else {
              const ok = pushFrame('turn_return', videoElement, canvasElement);
              if (!ok) {
                failChallenge('camera_error', 'Không thể ghi nhận khung hình kết thúc.');
                return;
              }
              setProgress(6 / 7);
              finalizeAndSubmit(videoElement, canvasElement);
              return;
            }
          }
        }
        rafId = requestAnimationFrame(tick);
        return;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [
    enabled,
    videoElement,
    canvasElement,
    modelReady,
    stepTimeoutMs,
    maxTotalDurationMs,
    runNonce,
    pushFrame,
    finalizeAndSubmit,
    failChallenge,
    setStage,
  ]);

  // ── Retry ──
  const retry = useCallback(() => {
    framesRef.current = [];
    challengeStartRef.current = 0;
    lastTimestampRef.current = 0;
    holdSinceRef.current = null;
    finalizingRef.current = false;
    setError(null);
    setErrorCategory(null);
    setGuidanceHint(null);
    setProgress(0);
    setTurnProgress(0);
    setStage('preparing');
    setRunNonce((n) => n + 1);
  }, [setStage]);

  return {
    phase,
    stageNumber: getStageNumber(phase),
    direction,
    instruction: getInstructionForPhase(phase, direction),
    guidanceHint,
    progress,
    turnProgress,
    faceDetected,
    faceInOval,
    lightingOk,
    currentYaw,
    modelReady,
    error,
    errorCategory,
    retry,
  };
}
