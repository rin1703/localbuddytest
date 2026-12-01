import React, { useRef } from 'react';

export interface DualDocumentUploadProps {
  documentType: string;
  onDocumentTypeChange: (type: string) => void;
  allowedDocumentTypes: ('passport' | 'drivers_license' | 'national_id')[];
  requiresBack: boolean;
  frontFile: File | null;
  frontPreviewUrl: string | null;
  frontError: string | null;
  backFile: File | null;
  backPreviewUrl: string | null;
  backError: string | null;
  onSelectFront: (file: File) => void;
  onRemoveFront: () => void;
  onSelectBack: (file: File) => void;
  onRemoveBack: () => void;
  onOpenCamera?: (side: 'front' | 'back') => void;
  cameraSupported?: boolean;
  onSubmit: () => void;
  isSubmitting: boolean;
  submittingLabel?: string;
  generalError?: string | null;
  /** Compact layout for mobile screens */
  compact?: boolean;
}

interface SideSlotProps {
  side: 'front' | 'back';
  title: string;
  subtitle: string;
  file: File | null;
  previewUrl: string | null;
  error: string | null;
  disabled: boolean;
  cameraSupported: boolean;
  onSelectFile: (file: File) => void;
  onRemove: () => void;
  onOpenCamera?: () => void;
}

const DocumentSideSlot: React.FC<SideSlotProps> = ({
  side,
  title,
  subtitle,
  file,
  previewUrl,
  error,
  disabled,
  cameraSupported,
  onSelectFile,
  onRemove,
  onOpenCamera,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    // Clear input value so selecting the same file again still triggers onChange
    e.target.value = '';
    if (selected) onSelectFile(selected);
  };

  return (
    <div
      data-testid={`doc-slot-${side}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        border: `1px solid ${error ? 'var(--flag, #dc2626)' : file ? 'var(--accent)' : 'var(--rule)'}`,
        borderRadius: 14,
        background: 'var(--panel)',
        padding: 14,
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{title}</div>
          <div style={{ fontSize: 11, color: 'var(--mid)', marginTop: 2 }}>{subtitle}</div>
        </div>
        <span
          style={{
            fontFamily: 'var(--sans)',
            fontSize: 11,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            borderRadius: 9999,
            padding: '2px 9px',
            background: error ? 'var(--flag-soft, #fef2f2)' : file ? 'var(--accent-soft, #eff6ff)' : 'var(--paper)',
            border: `1px solid ${error ? 'var(--flag, #dc2626)' : file ? 'var(--accent)' : 'var(--rule)'}`,
            color: error ? 'var(--flag, #dc2626)' : file ? 'var(--accent)' : 'var(--mid)',
          }}
        >
          {error ? 'Cần sửa' : file ? 'Đã chọn' : 'Chưa chọn'}
        </span>
      </div>

      <input
        ref={inputRef}
        id={`doc-input-${side}`}
        type="file"
        accept="image/jpeg,image/png"
        onChange={handleInputChange}
        disabled={disabled}
        style={{ display: 'none' }}
      />

      {previewUrl ? (
        <div style={{ position: 'relative', background: 'var(--paper)', border: '1px solid var(--rule)', borderRadius: 10, overflow: 'hidden' }}>
          <img
            src={previewUrl}
            alt={title}
            style={{
              width: '100%',
              height: 120,
              objectFit: 'contain',
              display: 'block',
            }}
          />
        </div>
      ) : (
        <div
          onClick={() => !disabled && inputRef.current?.click()}
          role="button"
          tabIndex={disabled ? -1 : 0}
          onKeyDown={(e) => {
            if (!disabled && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          style={{
            height: 102,
            border: '1.5px dashed var(--rule-strong, var(--rule))',
            borderRadius: 10,
            background: 'var(--paper)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            cursor: disabled ? 'not-allowed' : 'pointer',
            padding: 12,
            textAlign: 'center',
          }}
        >
          <span style={{ fontSize: 22, fontWeight: 400, color: 'var(--accent)', lineHeight: 1 }}>+</span>
          <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>Chọn ảnh từ thiết bị</span>
          <span style={{ fontSize: 11, color: 'var(--mid)' }}>JPG, PNG tối đa 10MB</span>
        </div>
      )}

      {/* Action buttons for this side */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled}
          style={{
            flex: 1,
            minWidth: 92,
            padding: '8px 12px',
            borderRadius: 10,
            border: '1px solid var(--rule-strong, var(--rule))',
            background: 'var(--paper)',
            color: 'var(--ink)',
            fontFamily: 'var(--sans)',
            fontSize: 12,
            fontWeight: 600,
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
          }}
        >
          {file ? 'Thay ảnh' : 'Chọn ảnh'}
        </button>

        {cameraSupported && onOpenCamera && (
          <button
            type="button"
            onClick={onOpenCamera}
            disabled={disabled}
            style={{
              flex: 1,
              minWidth: 92,
              padding: '8px 12px',
              borderRadius: 10,
              border: '1px solid var(--accent)',
              background: 'var(--accent-soft, transparent)',
              color: 'var(--accent-ink, var(--accent))',
              fontFamily: 'var(--sans)',
              fontSize: 12,
              fontWeight: 600,
              cursor: disabled ? 'not-allowed' : 'pointer',
              opacity: disabled ? 0.5 : 1,
            }}
          >
            {file ? 'Chụp lại' : 'Chụp camera'}
          </button>
        )}

        {file && (
          <button
            type="button"
            onClick={onRemove}
            disabled={disabled}
            style={{
              padding: '8px 12px',
              borderRadius: 10,
              border: '1px solid var(--flag, #dc2626)',
              background: 'var(--flag-soft, transparent)',
              color: 'var(--flag, #dc2626)',
              fontFamily: 'var(--sans)',
              fontSize: 12,
              fontWeight: 600,
              cursor: disabled ? 'not-allowed' : 'pointer',
              opacity: disabled ? 0.5 : 1,
            }}
          >
            Xóa
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          style={{
            fontSize: 12,
            lineHeight: 1.45,
            color: 'var(--flag, #dc2626)',
            background: 'var(--flag-soft, #fef2f2)',
            border: '1px solid var(--flag, #dc2626)',
            borderRadius: 10,
            padding: '8px 10px',
            fontFamily: 'var(--sans)',
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
};

export const DualDocumentUpload: React.FC<DualDocumentUploadProps> = ({
  documentType,
  onDocumentTypeChange,
  allowedDocumentTypes,
  requiresBack,
  frontFile,
  frontPreviewUrl,
  frontError,
  backFile,
  backPreviewUrl,
  backError,
  onSelectFront,
  onRemoveFront,
  onSelectBack,
  onRemoveBack,
  onOpenCamera,
  cameraSupported = false,
  onSubmit,
  isSubmitting,
  submittingLabel = 'Đang xác minh giấy tờ...',
  generalError,
  compact = false,
}) => {
  const canSubmit = !isSubmitting && Boolean(frontFile) && (!requiresBack || Boolean(backFile));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? 12 : 16 }}>
      {/* Document type selector */}
      <div>
        <label
          style={{
            display: 'block',
            fontFamily: 'var(--sans)',
            fontSize: 13,
            fontWeight: 600,
            color: 'var(--ink)',
            marginBottom: 6,
          }}
        >
          Loại giấy tờ
        </label>
        <select
          value={documentType}
          onChange={(e) => onDocumentTypeChange(e.target.value)}
          disabled={isSubmitting}
          style={{
            width: '100%',
            padding: '10px 14px',
            borderRadius: 12,
            border: '1px solid var(--rule-strong, var(--rule))',
            background: 'var(--paper)',
            color: 'var(--ink)',
            fontFamily: 'var(--sans)',
            fontSize: 13,
            fontWeight: 500,
            outline: 'none',
          }}
        >
          {allowedDocumentTypes.includes('national_id') && (
            <option value="national_id">CCCD / National ID (2 mặt)</option>
          )}
          {allowedDocumentTypes.includes('passport') && (
            <option value="passport">Hộ chiếu / Passport (1 mặt)</option>
          )}
          {allowedDocumentTypes.includes('drivers_license') && (
            <option value="drivers_license">Bằng lái xe / Driver&apos;s License (2 mặt)</option>
          )}
        </select>
      </div>

      {/* Independent Front & Back slots */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: !compact && requiresBack ? 'repeat(2, minmax(0, 1fr))' : '1fr',
          gap: 12,
        }}
      >
        <DocumentSideSlot
          side="front"
          title={requiresBack ? 'Mặt trước giấy tờ' : 'Ảnh giấy tờ'}
          subtitle={requiresBack ? 'Ảnh rõ đủ 4 góc, không bị chói lóa' : 'Chụp trang thông tin rõ nét'}
          file={frontFile}
          previewUrl={frontPreviewUrl}
          error={frontError}
          disabled={isSubmitting}
          cameraSupported={cameraSupported}
          onSelectFile={onSelectFront}
          onRemove={onRemoveFront}
          onOpenCamera={onOpenCamera ? () => onOpenCamera('front') : undefined}
        />

        {requiresBack && (
          <DocumentSideSlot
            side="back"
            title="Mặt sau giấy tờ"
            subtitle="Rõ mã vạch / MRZ và đặc điểm nhận dạng"
            file={backFile}
            previewUrl={backPreviewUrl}
            error={backError}
            disabled={isSubmitting}
            cameraSupported={cameraSupported}
            onSelectFile={onSelectBack}
            onRemove={onRemoveBack}
            onOpenCamera={onOpenCamera ? () => onOpenCamera('back') : undefined}
          />
        )}
      </div>

      {generalError && (
        <div
          role="alert"
          style={{
            fontSize: 12,
            lineHeight: 1.5,
            color: 'var(--flag, #ef4444)',
            background: 'var(--flag-soft, rgba(239, 68, 68, 0.08))',
            border: '1px solid var(--flag, #ef4444)',
            padding: '9px 12px',
            fontFamily: 'var(--mono)',
          }}
        >
          {generalError}
        </div>
      )}

      {/* Single submit CTA */}
      <button
        type="button"
        onClick={onSubmit}
        disabled={!canSubmit}
        style={{
          width: '100%',
          padding: '13px 20px',
          borderRadius: 12,
          border: 'none',
          background: canSubmit ? 'var(--accent)' : 'var(--rule)',
          color: canSubmit ? '#ffffff' : 'var(--mid)',
          fontFamily: 'var(--sans)',
          fontSize: 14,
          fontWeight: 700,
          letterSpacing: '0.02em',
          cursor: canSubmit ? 'pointer' : 'not-allowed',
          opacity: canSubmit ? 1 : 0.75,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
        }}
      >
        {isSubmitting && (
          <span
            style={{
              width: 15,
              height: 15,
              borderRadius: '50%',
              border: '2px solid currentColor',
              borderTopColor: 'transparent',
              display: 'inline-block',
              animation: 'spin 0.8s linear infinite',
            }}
          />
        )}
        {isSubmitting ? submittingLabel : 'Xác minh giấy tờ'}
      </button>

      {requiresBack && (!frontFile || !backFile) && !isSubmitting && (
        <p style={{ margin: 0, textAlign: 'center', fontSize: 12, color: 'var(--mid)', fontFamily: 'var(--sans)' }}>
          Vui lòng chọn đầy đủ cả mặt trước và mặt sau để kích hoạt nút xác minh.
        </p>
      )}
    </div>
  );
};
