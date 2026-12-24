import React, { useEffect, useState } from 'react';
import { fetchResidentPhotoBlobUrl } from '../api/census';
import { useSymphony } from '../context/SymphonyContext';

export interface ResidentAvatarProps {
  residentId: string;
  name: string;
  hasPhoto?: boolean;
  photoVersion?: number | string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<ResidentAvatarProps['size']>, string> = {
  xs: 'h-7 w-7 text-[10px]',
  sm: 'h-9 w-9 text-xs',
  md: 'h-11 w-11 text-sm',
  lg: 'h-14 w-14 text-base',
  xl: 'h-16 w-16 text-lg',
};

function extractInitials(name: string): string {
  const cleaned = name.replace(/["'()]/g, '').trim();
  if (!cleaned) return '??';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

export const ResidentAvatar: React.FC<ResidentAvatarProps> = ({
  residentId,
  name,
  hasPhoto = false,
  photoVersion = 0,
  size = 'sm',
  className = '',
}) => {
  const { getApiClientContext } = useSymphony();
  const [photoSrc, setPhotoSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!residentId || !hasPhoto) {
      setPhotoSrc(null);
      return;
    }

    let cancelled = false;
    let objectUrlToRevoke: string | null = null;

    void fetchResidentPhotoBlobUrl(residentId, getApiClientContext()).then((result) => {
      if (cancelled) {
        if (result?.isObjectUrl) URL.revokeObjectURL(result.url);
        return;
      }
      if (result?.url) {
        if (result.isObjectUrl) objectUrlToRevoke = result.url;
        setPhotoSrc(result.url);
      } else {
        setPhotoSrc(null);
      }
    });

    return () => {
      cancelled = true;
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [getApiClientContext, hasPhoto, photoVersion, residentId]);

  const sizeCls = SIZE_CLASSES[size];

  if (photoSrc) {
    return (
      <img
        src={photoSrc}
        alt={name}
        className={`${sizeCls} shrink-0 rounded-full object-cover border border-[var(--border-subtle)] bg-[var(--bg-elevated)] ${className}`}
      />
    );
  }

  return (
    <span
      aria-label={name}
      className={`${sizeCls} shrink-0 inline-flex items-center justify-center rounded-full border border-[var(--border-avatar-circle)] bg-[var(--bg-avatar-circle)] font-semibold tracking-wide text-[var(--text-avatar-badge)] select-none ${className}`}
    >
      {extractInitials(name)}
    </span>
  );
};
