import { useState } from 'react';
import { buildOptimizedImageUrl } from '../../utils/mediaDelivery';

export default function ProductCardPreview({
  name,
  category,
  coverPreviewUrl,
  priceText,
  availableStock,
  allDisabled,
}) {
  const [failedUrl, setFailedUrl] = useState(null);

  const displayName = typeof name === 'string' && name.trim() ? name.trim() : 'Untitled Product';
  const resolvedUrl =
    typeof coverPreviewUrl === 'string' && coverPreviewUrl.trim()
      ? buildOptimizedImageUrl(coverPreviewUrl.trim(), 'CATALOGUE_CARD')
      : '';
  const showPlaceholder = !resolvedUrl || failedUrl === resolvedUrl;
  const isOutOfStock = availableStock <= 0;

  return (
    <div className="rounded-2xl border border-[#E8E1D3] bg-[#FFF9EE] p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <span className="font-inter text-xs font-semibold uppercase tracking-wider text-[#3A332B]">
          Live Storefront Card Preview
        </span>
        <span className="px-2 py-0.5 rounded-full bg-[#EFE6D6] border border-[#DBD0BC] font-inter text-[10px] font-semibold uppercase tracking-wider text-[#5C5140]">
          Preview Only
        </span>
      </div>

      <div
        aria-label="Live product card preview"
        className="w-full max-w-[300px] mx-auto flex flex-col gap-3.5 select-none"
      >
        {/* Boutique Square Image Frame matching ProductCard proportions */}
        <div className="relative w-full aspect-square max-h-[300px] rounded-[12px] border border-[#DBD0BC] bg-[#E1E1D7] p-2 overflow-hidden flex items-center justify-center">
          {showPlaceholder ? (
            <div className="flex flex-col items-center justify-center text-[#5C5140]/60 text-center px-4">
              <svg
                width="32"
                height="32"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
              <span className="font-inter text-xs mt-2">Cover image preview</span>
            </div>
          ) : (
            <img
              src={resolvedUrl}
              alt={`${displayName} preview`}
              onError={() => setFailedUrl(resolvedUrl)}
              className={`w-full h-full object-cover rounded-[8px] ${
                isOutOfStock ? 'opacity-75 grayscale-[25%]' : ''
              }`}
            />
          )}

          {isOutOfStock && (
            <span className="absolute top-3 right-3 bg-[#5C5140] text-[#FFF9EE] text-[10px] font-inter font-semibold tracking-wider uppercase px-2 py-1 rounded-[6px] shadow-xs">
              {allDisabled ? 'Disabled' : 'Out of Stock'}
            </span>
          )}
        </div>

        {/* Details & Non-Interactive Preview CTA */}
        <div className="space-y-1.5">
          {category && (
            <p className="font-inter text-[11px] font-medium uppercase tracking-wider text-[#5C5140]/80">
              {category}
            </p>
          )}
          <h3 className="font-inter font-semibold text-lg leading-snug tracking-[-0.02em] text-[#222222] truncate">
            {displayName}
          </h3>
          <div className="flex items-center justify-between gap-2">
            <span className="font-inter font-semibold text-lg text-[#222222]">
              {priceText && priceText !== '—' ? priceText : '₹—'}
            </span>
            <span
              className={`font-inter text-xs font-medium ${
                availableStock > 0 ? 'text-[#2F5233]' : 'text-[#9A3424]'
              }`}
            >
              {availableStock > 0 ? `${availableStock} available` : '0 available'}
            </span>
          </div>
        </div>

        <button
          type="button"
          disabled
          aria-disabled="true"
          className="w-full h-[44px] rounded-[12px] bg-[#DBD0BC]/80 text-[#222222]/65 font-inter text-sm font-normal cursor-not-allowed"
        >
          {isOutOfStock ? 'Out of Stock (Preview)' : 'Add to Cart (Preview)'}
        </button>
      </div>
    </div>
  );
}
