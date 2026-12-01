'use client';

import { useTranslation } from 'react-i18next';

/**
 * Dezenter, schliessbarer Hinweis, wenn die Ortung des Browsers nur ungefähr
 * stimmt (Radius >= 5 km, siehe `coarseLocationKm`). Wird nur bei grober Ortung
 * gerendert. Bewusst klein und ohne Overlay, Position wie der Marker-Drop-Hinweis.
 */
export function CoarseLocationHint({ km, onClose }: { km: number; onClose: () => void }) {
  const { t } = useTranslation();

  return (
    <div
      role="status"
      style={{
        position: 'absolute',
        top: 'max(72px, calc(env(safe-area-inset-top, 0px) + 72px))',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 30,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        maxWidth: 'min(92vw, 460px)',
        background: 'var(--brand-secondary)',
        color: 'var(--brand-deep)',
        padding: '8px 8px 8px 16px',
        borderRadius: 16,
        fontSize: 13,
        fontWeight: 600,
        lineHeight: 1.35,
        boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
      }}
    >
      <span>{t('errors.location_coarse', { km })}</span>
      <button
        type="button"
        onClick={onClose}
        aria-label={t('common.close')}
        style={{
          flexShrink: 0,
          minWidth: 32,
          minHeight: 32,
          border: 0,
          borderRadius: 999,
          background: 'transparent',
          color: 'inherit',
          fontSize: 16,
          fontWeight: 700,
          cursor: 'pointer',
        }}
      >
        ✕
      </button>
    </div>
  );
}
