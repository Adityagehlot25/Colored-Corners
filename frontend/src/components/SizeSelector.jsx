/**
 * SizeSelector.jsx
 *
 * Reusable size chip selector component matching boutique design system.
 *
 * Specs:
 * - Layout: flex justify-center items-center gap-[10px] px-[16px] py-[12px] rounded-[12px] cursor-pointer transition-all
 * - Active: border border-[#5C5140] bg-[rgba(219,208,188,0.40)]
 * - Unselected: border border-[#22222240] bg-transparent hover:border-[#5C5140]
 * - Text: font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[#222222]
 */

export default function SizeSelector({
  sizes,
  selectedSize,
  onSelectSize,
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

        return (
          <button
            key={val || idx}
            type="button"
            role="radio"
            aria-checked={isSelected}
            onClick={() => onSelectSize && onSelectSize(val)}
            className={`flex justify-center items-center gap-[10px] px-[16px] py-[12px] rounded-[12px] cursor-pointer transition-all select-none ${
              isSelected
                ? 'border border-[#5C5140] bg-[rgba(219,208,188,0.40)]'
                : 'border border-[#22222240] bg-transparent hover:border-[#5C5140]'
            }`}
          >
            <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[#222222]">
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
