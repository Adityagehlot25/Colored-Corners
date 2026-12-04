/**
 * SizeSelector.jsx
 *
 * Reusable size chip selector component matching boutique design system.
 */

export default function SizeSelector({
  sizes,
  selectedSize,
  onSelectSize,
  getOptionMeta,
  className = '',
}) {
  if (!sizes || !Array.isArray(sizes) || sizes.length === 0) {
    return null;
  }

  return (
    <div
      className={`flex flex-wrap gap-[12px] ${className}`}
      role="radiogroup"
      aria-label="Select size"
    >
      {sizes.map((sizeOption, idx) => {
        const val = typeof sizeOption === 'object' && sizeOption !== null
          ? (sizeOption.value || sizeOption.id || sizeOption.label)
          : sizeOption;
        const label = typeof sizeOption === 'object' && sizeOption !== null
          ? (sizeOption.label || sizeOption.value)
          : sizeOption;
        const isSelected = selectedSize === val || selectedSize === label;
        const meta = getOptionMeta ? getOptionMeta(val) : null;
        const isUnavailableCombo = meta ? meta.existsWithOtherSelection === false : false;
        const isSoldOut = meta ? !isUnavailableCombo && meta.inStockWithOtherSelection === false : false;

        return (
          <button
            key={val || idx}
            type="button"
            role="radio"
            aria-checked={isSelected}
            aria-label={
              isUnavailableCombo
                ? `${label} (not available for selected color)`
                : isSoldOut
                  ? `${label} (sold out)`
                  : label
            }
            onClick={() => onSelectSize && onSelectSize(val)}
            className={`flex justify-center items-center gap-[8px] px-[16px] py-[12px] rounded-[12px] cursor-pointer transition-all select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-1 ${
              isSelected
                ? 'border-2 border-[#5C5140] bg-[rgba(219,208,188,0.45)]'
                : isUnavailableCombo
                  ? 'border border-dashed border-[#22222230] bg-transparent opacity-60 hover:border-[#5C5140]'
                  : 'border border-[#22222240] bg-transparent hover:border-[#5C5140]'
            }`}
          >
            <span
              className={`font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[#222222] ${
                isSoldOut ? 'line-through opacity-75' : ''
              }`}
            >
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
