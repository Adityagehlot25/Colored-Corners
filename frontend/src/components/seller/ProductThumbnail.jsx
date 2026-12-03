import { useState } from 'react';
import { buildOptimizedImageUrl } from '../../utils/mediaDelivery';

const SIZE_CLASSES = {
  sm: 'w-12 h-12 rounded-lg',
  md: 'w-14 h-14 rounded-[10px]',
  lg: 'w-16 h-16 rounded-xl',
};

export default function ProductThumbnail({ coverUrl, productName = 'Product', size = 'md' }) {
  const [failedSrc, setFailedSrc] = useState(null);
  const optimizedSrc = coverUrl ? buildOptimizedImageUrl(coverUrl, 'INVENTORY_THUMBNAIL') : '';
  const showPlaceholder = !optimizedSrc || failedSrc === optimizedSrc;
  const sizeClass = SIZE_CLASSES[size] || SIZE_CLASSES.md;

  if (showPlaceholder) {
    return (
      <div
        className={`${sizeClass} shrink-0 border border-[#DBD0BC] bg-[#E1E1D7] flex items-center justify-center text-[#5C5140]/60`}
        role="img"
        aria-label={`${productName} placeholder image`}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      </div>
    );
  }

  return (
    <div className={`${sizeClass} shrink-0 overflow-hidden border border-[#DBD0BC] bg-[#E1E1D7]`}>
      <img
        src={optimizedSrc}
        alt={productName}
        loading="lazy"
        onError={() => setFailedSrc(optimizedSrc)}
        className="w-full h-full object-cover"
      />
    </div>
  );
}
