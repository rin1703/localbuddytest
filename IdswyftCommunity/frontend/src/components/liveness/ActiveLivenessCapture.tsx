import { useRef, useEffect, useState, useCallback } from 'react';
import {
  useActiveLiveness,
  type LivenessMetadata,
  type LivenessErrorCategory,
} from '../../hooks/useActiveLiveness';

interface ActiveLivenessCaptureProps {
  onComplete: (blob: Blob, metadata: LivenessMetadata) => void;
  onCancel: () => void;
  /** Kept optional for backward compatibility; never triggered automatically when Active Liveness is required */
  onFallback?: () => void;
  /** When true, shows a processing overlay while backend verifies liveness */
  isProcessing?: boolean;
  /** Backend rejection / submission error displayed without falling back to static photo */
  serverError?: string | null;
  /** Clear server error when user clicks Retry */
  onClearServerError?: () => void;
}

function mapCameraError(err: unknown): string {
  if (err instanceof Error) {
    switch (err.name) {
      case 'NotAllowedError':
        return 'Chưa được cấp quyền truy cập camera. Vui lòng cho phép quyền camera trong trình duyệt/ứng dụng và thử lại.';
      case 'NotFoundError':
        return 'Không tìm thấy camera trước trên thiết bị này. Active Liveness yêu cầu camera hoạt động.';
      case 'NotReadableError':
        return 'Camera đang được sử dụng bởi ứng dụng khác. Hãy đóng ứng dụng đó và thử lại.';
      case 'OverconstrainedError':
        return 'Camera không đáp ứng cấu hình yêu cầu (cần camera trước).';
      default:
        return `Không thể mở camera (${err.name}): ${err.message}`;
    }
  }
  return 'Không thể mở camera do lỗi không xác định.';
}

const STREAM_READY_TIMEOUT_MS = 10000;

const FRAME_STYLE: React.CSSProperties = {
  position: 'relative',
  width: '100%',
  maxWidth: 440,
  margin: '0 auto',
  background: 'var(--paper)',
  border: '1px solid var(--rule)',
  borderRadius: 16,
  overflow: 'hidden',
  fontFamily: 'var(--sans)',
  color: 'var(--ink)',
};

const STAGE_LABELS = [
  'Chuẩn bị',
  'Nhìn thẳng',
  'Quay lần 1',
  'Về giữa',
  'Quay lần 2',
  'Hoàn tất',
  'Xác minh',
];

export function ActiveLivenessCapture({
  onComplete,
  onCancel,
  isProcessing = false,
  serverError = null,
  onClearServerError,
}: ActiveLivenessCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const readyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [cameraRequested, setCameraRequested] = useState(false);
  const [streamReady, setStreamReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Standard 4:3 camera viewport with a properly proportioned portrait face oval
  // (rx < ry) and instruction panel rendered cleanly below the video (no overlap).
  const videoDims = { w: 480, h: 360 };
  const ovalCx = videoDims.w / 2;
  const ovalCy = videoDims.h * 0.5;
  const ovalRx = 96;
  const ovalRy = 128;

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (readyTimerRef.current) {
      clearTimeout(readyTimerRef.current);
      readyTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => stopStream, [stopStream]);

  // Must remain synchronous inside click handler so iOS Safari / WKWebView preserves user gesture.
  const requestCamera = useCallback(() => {
    stopStream();
    onClearServerError?.();
    setCameraError(null);
    setCameraRequested(true);
    setStreamReady(false);

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Trình duyệt hoặc kết nối hiện tại không hỗ trợ camera (lưu ý: điện thoại cần HTTPS để bật camera).',
      );
      return;
    }

    navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      })
      .then((stream) => {
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          stream.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
          return;
        }
        video.srcObject = stream;

        video.addEventListener(
          'playing',
          () => {
            if (readyTimerRef.current) {
              clearTimeout(readyTimerRef.current);
              readyTimerRef.current = undefined;
            }
            setStreamReady(true);
          },
          { once: true },
        );

        video.play().catch(() => {
          if (readyTimerRef.current) {
            clearTimeout(readyTimerRef.current);
            readyTimerRef.current = undefined;
          }
          setCameraError('Không thể phát hình ảnh từ camera. Vui lòng thử lại.');
        });

        readyTimerRef.current = setTimeout(() => {
          setCameraError('Camera phản hồi quá lâu (hơn 10 giây). Vui lòng thử lại.');
        }, STREAM_READY_TIMEOUT_MS);
      })
      .catch((err: unknown) => {
        console.error('Camera access failed:', err);
        // Never silently fall back to static photo capture when Active Liveness is required.
        setCameraError(mapCameraError(err));
      });
  }, [onClearServerError, stopStream]);

  const handleComplete = useCallback(
    (blob: Blob, metadata: LivenessMetadata) => {
      stopStream();
      setStreamReady(false);
      onComplete(blob, metadata);
    },
    [onComplete, stopStream],
  );

  const {
    phase,
    stageNumber,
    direction,
    instruction,
    guidanceHint,
    progress,
    turnProgress,
    faceDetected,
    faceInOval,
    lightingOk,
    modelReady,
    error,
    errorCategory,
    retry,
  } = useActiveLiveness({
    videoElement: streamReady ? videoRef.current : null,
    canvasElement: canvasRef.current,
    enabled: streamReady && !serverError,
    onComplete: handleComplete,
  });

  const handleRetryAction = useCallback(() => {
    onClearServerError?.();
    if (errorCategory === 'camera_error' || serverError || !streamReady) {
      requestCamera();
    } else {
      retry();
    }
  }, [errorCategory, onClearServerError, requestCamera, retry, serverError, streamReady]);

  // ── Pre-camera intro screen (explicit user gesture for iOS/WebView) ──
  if (!cameraRequested) {
    return (
      <div style={FRAME_STYLE}>
        <style>{LIVENESS_CSS}</style>
        <div className="lv-intro">
          <div className="lv-badge-pill">ACTIVE LIVENESS · 7 BƯỚC</div>
          <h2 className="lv-intro-title">Xác minh người thật bằng camera</h2>
          <p className="lv-intro-body">
            Hệ thống sẽ hướng dẫn bạn nhìn thẳng và quay đầu theo hai hướng để xác nhận bạn là người thật.
            Hãy chọn nơi đủ sáng, không đeo kính râm hoặc khẩu trang.
          </p>
          <button type="button" onClick={requestCamera} className="lv-btn-primary">
            Bắt đầu camera
          </button>
          <button type="button" onClick={onCancel} className="lv-btn-ghost">
            Hủy
          </button>
        </div>
      </div>
    );
  }

  // ── Backend rejection error screen (no silent fallback to static photo) ──
  if (serverError && !isProcessing) {
    return (
      <div style={FRAME_STYLE}>
        <style>{LIVENESS_CSS}</style>
        <div className="lv-intro">
          <div className="lv-badge-pill lv-badge-pill--err">LỖI XÁC MINH MÁY CHỦ</div>
          <h2 className="lv-intro-title lv-intro-title--err">Chưa thể xác minh người thật</h2>
          <p className="lv-intro-body">{serverError}</p>
          <button type="button" onClick={handleRetryAction} className="lv-btn-primary">
            Thử lại Active Liveness
          </button>
          <button type="button" onClick={onCancel} className="lv-btn-ghost">
            Hủy
          </button>
        </div>
      </div>
    );
  }

  // ── Camera error screen ──
  if (cameraError || (phase === 'failed' && errorCategory === 'camera_error')) {
    return (
      <div style={FRAME_STYLE}>
        <style>{LIVENESS_CSS}</style>
        <div className="lv-intro">
          <div className="lv-badge-pill lv-badge-pill--err">LỖI CAMERA</div>
          <h2 className="lv-intro-title lv-intro-title--err">Không thể sử dụng camera</h2>
          <p className="lv-intro-body">{cameraError || error}</p>
          <button type="button" onClick={requestCamera} className="lv-btn-primary">
            Khởi động lại camera
          </button>
          <button type="button" onClick={onCancel} className="lv-btn-ghost">
            Hủy
          </button>
        </div>
      </div>
    );
  }

  const isTurnStage = phase === 'turn1' || phase === 'turn2';
  const isWaitingBackend = isProcessing || phase === 'submitting' || phase === 'completed';

  const borderState =
    phase === 'failed'
      ? 'fail'
      : isWaitingBackend
        ? 'success'
        : faceDetected && faceInOval && lightingOk
          ? 'active'
          : 'idle';

  const ovalStroke =
    borderState === 'fail'
      ? '#ff3b5c'
      : borderState === 'success'
        ? '#00d4b4'
        : borderState === 'active'
          ? '#00ffdf'
          : '#f59e0b';

  const activeErrorCategory: LivenessErrorCategory = serverError
    ? 'backend_error'
    : errorCategory;

  const faceStatusLabel = !streamReady
    ? 'Đang mở camera...'
    : !modelReady
      ? 'Đang tải nhận diện khuôn mặt...'
      : !faceDetected
        ? 'Chưa thấy khuôn mặt'
        : !faceInOval
          ? 'Đưa mặt vào giữa khung'
          : !lightingOk
            ? 'Ánh sáng chưa đạt'
            : 'Đã nhận diện khuôn mặt';

  const faceStatusOk = streamReady && modelReady && faceDetected && faceInOval && lightingOk;

  return (
    <div style={FRAME_STYLE}>
      <style>{LIVENESS_CSS}</style>

      {/* Video + Overlays (clean 4:3 box, no bottom bar overlapping the oval) */}
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: `${videoDims.w}/${videoDims.h}`,
          background: '#0f172a',
          overflow: 'hidden',
        }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            // Mirror preview for natural UX; MediaPipe and captured frames still read raw unmirrored video.
            transform: 'scaleX(-1)',
          }}
        />
        <canvas ref={canvasRef} style={{ display: 'none' }} />

        {/* Portrait face oval guide */}
        <svg
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
            zIndex: 2,
          }}
          viewBox={`0 0 ${videoDims.w} ${videoDims.h}`}
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <mask id="face-oval-mask">
              <rect width={videoDims.w} height={videoDims.h} fill="white" />
              <ellipse
                cx={ovalCx}
                cy={ovalCy}
                rx={ovalRx}
                ry={ovalRy}
                fill="black"
              />
            </mask>
          </defs>
          <rect
            width={videoDims.w}
            height={videoDims.h}
            fill="rgba(15,23,42,0.52)"
            mask="url(#face-oval-mask)"
          />
          <ellipse
            cx={ovalCx}
            cy={ovalCy}
            rx={ovalRx}
            ry={ovalRy}
            fill="none"
            stroke={ovalStroke}
            strokeWidth={3}
            className={`lv-oval lv-oval--${borderState}`}
          />
        </svg>

        {/* Top bar: Cancel + live face status pill */}
        {!isWaitingBackend && (
          <div className="lv-top-bar">
            <button type="button" onClick={onCancel} className="lv-cancel">
              Hủy
            </button>
            <div className={`lv-status-pill ${faceStatusOk ? 'lv-status-pill--ok' : 'lv-status-pill--warn'}`}>
              <span className="lv-status-dot" />
              <span>{faceStatusLabel}</span>
            </div>
          </div>
        )}

        {/* Direction arrow centered vertically alongside the face oval */}
        {isTurnStage && !isWaitingBackend && (
          <div
            style={{
              position: 'absolute',
              top: '50%',
              left: direction === 'left' ? 16 : 'auto',
              right: direction === 'right' ? 16 : 'auto',
              transform: 'translateY(-50%)',
              zIndex: 5,
            }}
          >
            <div className="lv-arrow-pulse">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none">
                <path
                  d={
                    direction === 'right'
                      ? 'M5 12h14m0 0l-6-6m6 6l-6 6'
                      : 'M19 12H5m0 0l6-6m-6 6l6 6'
                  }
                  stroke="#00ffdf"
                  strokeWidth={2.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>
        )}

        {/* Processing overlay while waiting for backend liveness decision */}
        {isWaitingBackend && (
          <div className="lv-processing">
            <div className="lv-processing-spinner" />
            <p className="lv-processing-text">Đang xác minh sinh trắc học...</p>
            <p className="lv-processing-sub">Hệ thống đang kiểm tra chuyển động và đối chiếu khuôn mặt</p>
          </div>
        )}
      </div>

      {/* Bottom instruction & progress panel — placed cleanly below video */}
      {!isWaitingBackend && (
        <div className="lv-bar">
          <div className="lv-stage-row">
            <span className="lv-stage-tag">
              Bước {stageNumber}/7 · {STAGE_LABELS[Math.max(0, Math.min(6, stageNumber - 1))]}
            </span>
          </div>

          <p
            className="lv-bar-text"
            style={{
              color: phase === 'failed' ? '#dc2626' : 'var(--ink)',
            }}
          >
            {instruction}
          </p>

          {guidanceHint && phase !== 'failed' && (
            <p className="lv-bar-hint">{guidanceHint}</p>
          )}

          {/* Live turn-angle progress bar (responds only to real head yaw, no countdown) */}
          {isTurnStage && (
            <div className="lv-turn-track" aria-label="Tiến độ góc quay">
              <div
                className="lv-turn-fill"
                style={{ width: `${Math.round(Math.max(0, Math.min(1, turnProgress)) * 100)}%` }}
              />
            </div>
          )}

          {/* Overall 7-stage progress bar */}
          <div className="lv-progress-track" aria-label="Tiến trình xác minh">
            <div
              className="lv-progress-fill"
              style={{ width: `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%` }}
            />
          </div>

          {error && (
            <p className="lv-bar-error" role="alert">
              {activeErrorCategory === 'action_error' ? 'Thao tác chưa đạt: ' : ''}
              {error}
            </p>
          )}

          {phase === 'failed' && (
            <button type="button" onClick={handleRetryAction} className="lv-btn-retry">
              Thử lại
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Injected CSS ──────────────────────────────────────

const LIVENESS_CSS = `
.lv-intro {
  display: flex; flex-direction: column; align-items: center;
  text-align: center; gap: 10px;
  padding: 28px 20px;
}
.lv-badge-pill {
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  border-radius: 9999px;
  padding: 4px 12px;
  background: var(--accent-soft, #eff6ff);
  border: 1px solid var(--accent);
  color: var(--accent);
}
.lv-badge-pill--err {
  background: var(--flag-soft, #fef2f2);
  border-color: #dc2626;
  color: #dc2626;
}
.lv-intro-title {
  margin: 0;
  font-family: var(--sans);
  font-size: 18px; font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--ink);
}
.lv-intro-title--err { color: #dc2626; }
.lv-intro-body {
  margin: 0;
  max-width: 360px;
  font-family: var(--sans);
  font-size: 13px; line-height: 1.55;
  color: var(--mid);
}
.lv-btn-primary {
  margin-top: 6px;
  padding: 11px 28px;
  border-radius: 12px;
  border: none;
  background: var(--accent);
  color: #ffffff;
  font-family: var(--sans);
  font-size: 14px; font-weight: 700;
  cursor: pointer;
}
.lv-btn-ghost {
  padding: 8px 20px;
  border-radius: 10px;
  border: 1px solid var(--rule);
  background: transparent;
  color: var(--mid);
  font-family: var(--sans);
  font-size: 12px; font-weight: 600;
  cursor: pointer;
}
.lv-top-bar {
  position: absolute; top: 10px; left: 10px; right: 10px; z-index: 10;
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.lv-cancel {
  padding: 5px 12px;
  border-radius: 9999px;
  border: 1px solid rgba(255,255,255,0.25);
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  font-family: var(--sans);
  font-size: 12px; font-weight: 600;
  cursor: pointer;
}
.lv-status-pill {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 11px;
  border-radius: 9999px;
  font-family: var(--sans);
  font-size: 11px; font-weight: 600;
  background: rgba(15, 23, 42, 0.78);
  color: #f8fafc;
  border: 1px solid rgba(255,255,255,0.2);
}
.lv-status-pill--ok { border-color: #10b981; color: #6ee7b7; }
.lv-status-pill--warn { border-color: #f59e0b; color: #fde68a; }
.lv-status-dot {
  width: 6px; height: 6px; border-radius: 50%; background: currentColor;
}
.lv-oval { transition: stroke 0.25s; }
.lv-oval--active { filter: drop-shadow(0 0 12px rgba(0,255,223,0.45)); }
.lv-oval--fail   { filter: drop-shadow(0 0 16px rgba(255,59,92,0.45)); }
.lv-arrow-pulse { animation: lv-arrowPulse 1.1s ease-in-out infinite; }
.lv-bar {
  position: relative;
  padding: 12px 16px 14px;
  background: var(--panel);
  border-top: 1px solid var(--rule);
  display: flex; flex-direction: column; align-items: center; gap: 6px;
  text-align: center;
}
.lv-stage-row {
  display: flex; align-items: center; justify-content: center;
}
.lv-stage-tag {
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 700;
  color: var(--accent);
}
.lv-bar-text {
  margin: 0;
  font-family: var(--sans);
  font-size: 14px; font-weight: 700;
}
.lv-bar-hint {
  margin: 0;
  font-family: var(--sans);
  font-size: 12px; font-weight: 500;
  color: #d97706;
}
.lv-bar-error {
  margin: 0;
  font-family: var(--sans);
  font-size: 12px; color: #dc2626; line-height: 1.45;
}
.lv-turn-track {
  width: 100%; max-width: 240px; height: 6px; border-radius: 9999px;
  background: var(--rule); overflow: hidden;
}
.lv-turn-fill {
  height: 100%; border-radius: 9999px;
  background: #10b981;
  transition: width 0.1s linear;
}
.lv-progress-track {
  width: 100%; height: 4px; border-radius: 9999px;
  background: var(--rule); overflow: hidden;
}
.lv-progress-fill {
  height: 100%; border-radius: 9999px;
  background: var(--accent);
  transition: width 0.25s ease;
}
.lv-btn-retry {
  margin-top: 4px; padding: 9px 24px; border-radius: 10px; border: none;
  background: var(--accent); color: #ffffff;
  font-family: var(--sans);
  font-size: 13px; font-weight: 700;
  cursor: pointer;
}
.lv-processing {
  position: absolute; inset: 0; z-index: 20;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px;
  background: var(--panel);
  padding: 24px; text-align: center;
}
.lv-processing-spinner {
  width: 46px; height: 46px; border-radius: 50%;
  border: 3px solid var(--rule);
  border-top-color: var(--accent);
  animation: lv-spin 0.8s linear infinite;
}
.lv-processing-text {
  margin: 0; font-family: var(--sans); font-size: 16px; font-weight: 600; color: var(--ink);
}
.lv-processing-sub {
  margin: 0; font-family: var(--mono); font-size: 11px; color: var(--mid);
}
@keyframes lv-arrowPulse {
  0%, 100% { opacity: 0.65; transform: scale(1); }
  50%      { opacity: 1; transform: scale(1.14); }
}
@keyframes lv-spin {
  to { transform: rotate(360deg); }
}
`;
