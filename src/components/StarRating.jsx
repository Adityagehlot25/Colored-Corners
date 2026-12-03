import { useState, useId } from 'react';

/**
 * StarRating Component
 * Supports both display mode (full, fractional/half, empty stars with #F0B550 and #CBCBCB)
 * and interactive mode (hover preview, click selection 1-5, keyboard accessible).
 */
export default function StarRating({
  rating = 0,
  max = 5,
  size = 18,
  interactive = false,
  onRatingChange,
  className = '',
}) {
  const [hoverRating, setHoverRating] = useState(null);
  const gradientIdPrefix = useId().replace(/:/g, '');

  const displayRating = interactive && hoverRating !== null ? hoverRating : Number(rating) || 0;

  const handleStarClick = (starValue) => {
    if (interactive && onRatingChange) {
      onRatingChange(starValue);
    }
  };

  const handleKeyDown = (e, starValue) => {
    if (!interactive) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleStarClick(starValue);
    }
  };

  return (
    <div
      className={`inline-flex items-center gap-[4px] select-none ${className}`}
      role={interactive ? 'radiogroup' : 'img'}
      aria-label={
        interactive
          ? 'Select star rating'
          : `${Number(rating || 0).toFixed(1)} out of ${max} stars`
      }
      onMouseLeave={() => interactive && setHoverRating(null)}
    >
      {Array.from({ length: max }, (_, index) => {
        const starNumber = index + 1;
        const diff = displayRating - index;
        const fillPercent = Math.max(0, Math.min(100, Math.round(diff * 100)));
        const gradId = `${gradientIdPrefix}-star-${index}`;

        const starSvg = (
          <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            className="transition-colors duration-150"
            xmlns="http://www.w3.org/2000/svg"
          >
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset={`${fillPercent}%`} stopColor="#F0B550" />
                <stop offset={`${fillPercent}%`} stopColor="#CBCBCB" />
              </linearGradient>
            </defs>
            <path
              d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z"
              fill={fillPercent === 100 ? '#F0B550' : fillPercent === 0 ? '#CBCBCB' : `url(#${gradId})`}
            />
          </svg>
        );

        if (interactive) {
          const isSelected = Math.round(displayRating) === starNumber;
          return (
            <button
              key={index}
              type="button"
              role="radio"
              aria-checked={isSelected}
              aria-label={`${starNumber} star${starNumber > 1 ? 's' : ''}`}
              tabIndex={0}
              onClick={() => handleStarClick(starNumber)}
              onMouseEnter={() => setHoverRating(starNumber)}
              onKeyDown={(e) => handleKeyDown(e, starNumber)}
              className="p-0.5 bg-transparent border-none cursor-pointer hover:scale-115 active:scale-95 transition-transform duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] rounded"
            >
              {starSvg}
            </button>
          );
        }

        return (
          <span key={index} className="inline-flex items-center">
            {starSvg}
          </span>
        );
      })}
    </div>
  );
}

export { StarRating };
