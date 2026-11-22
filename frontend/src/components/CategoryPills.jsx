/**
 * CategoryPills.jsx
 *
 * A reusable category pill bar component matching the Figma design specifications.
 *
 * Dimensions & Specs:
 * - Outer pill button:
 *     height: 52px
 *     gap: 16px (between thumbnail and label)
 *     border-radius: 6px
 *     border: 1px solid #5C504033
 *     padding: 6px top, 16px right, 6px bottom, 6px left (when thumbnail present) / 16px left (without thumbnail)
 *     selected background: #5C5140 (var(--Primary---Brown))
 *     selected text: #FFF9EE (var(--Primary---BG))
 *     unselected background: #DBD0BC
 *     unselected text: #222222
 * - Thumbnail image:
 *     width: 40px, height: 40px
 *     border-radius: 6px
 *     border: 1px solid #FFF9EE (var(--Primary---BG))
 *     object-cover
 * - Typography:
 *     font-family: 'Inter Display', 'Inter', system-ui, sans-serif
 *     font-weight: 400 (regular)
 *     font-size: 20px
 *     line-height: 16px
 *     letter-spacing: -4% (-0.04em)
 */

/**
 * CategoryPill - Standalone individual category pill button.
 *
 * @param {Object} props
 * @param {Object} [props.category] - Category object: { value, label, image }
 * @param {string} [props.value] - Category identifier / value
 * @param {string} [props.label] - Category display text
 * @param {string} [props.image] - Thumbnail image URL
 * @param {boolean} [props.isSelected] - Explicit selected state
 * @param {string} [props.selectedCategory] - Currently active category to compare against
 * @param {Function} [props.onSelect] - Callback when category is selected: (value) => void
 * @param {Function} [props.onClick] - Optional standard click handler
 * @param {boolean} [props.allowDeselect=false] - If true, clicking an active pill triggers onSelect('All')
 * @param {string} [props.className=''] - Additional CSS classes
 */
export function CategoryPill({
  category,
  value,
  label,
  image,
  isSelected: isSelectedProp,
  selectedCategory,
  onSelect,
  onClick,
  allowDeselect = false,
  className = '',
}) {
  const itemValue = category?.value ?? value ?? (typeof category === 'string' ? category : label);
  const itemLabel = category?.label ?? label ?? (typeof category === 'string' ? category : value);
  const itemImage = category?.image ?? image;

  const isSelected = typeof isSelectedProp === 'boolean'
    ? isSelectedProp
    : selectedCategory !== undefined
      ? selectedCategory === itemValue
      : false;

  const handleClick = (e) => {
    onClick?.(e);
    if (!onSelect) return;
    if (isSelected && allowDeselect) {
      onSelect('All');
    } else {
      onSelect(itemValue);
    }
  };

  return (
    <button
      type="button"
      aria-pressed={isSelected}
      onClick={handleClick}
      className={`group relative inline-flex items-center h-[52px] rounded-[6px] border border-[#5C504033] gap-4 py-[6px] pr-4 cursor-pointer select-none transition-all duration-200 ease-in-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 ${
        itemImage ? 'pl-[6px]' : 'pl-4'
      } ${
        isSelected
          ? 'bg-[#5C5140] text-[#FFF9EE] hover:bg-[#524839]'
          : 'bg-[#DBD0BC] text-[#222222] hover:bg-[#cabaa3]'
      } ${className}`}
    >
      {itemImage && (
        <img
          src={itemImage}
          alt={itemLabel || ''}
          className="w-[40px] h-[40px] rounded-[6px] border border-[#FFF9EE] object-cover shrink-0 pointer-events-none"
          loading="lazy"
        />
      )}
      <span
        className="text-[20px] leading-[16px] font-normal tracking-[-0.04em] whitespace-nowrap transition-colors"
        style={{ fontFamily: "'Inter Display', 'Inter', system-ui, sans-serif" }}
      >
        {itemLabel}
      </span>
    </button>
  );
}

/**
 * CategoryPills - Reusable multi-pill category bar.
 *
 * @param {Object} props
 * @param {Array<Object|string>} props.categories - List of categories: [{ value, label, image }]
 * @param {string} [props.selectedCategory] - Selected category value
 * @param {Function} [props.onSelect] - Callback when category is selected: (value) => void
 * @param {boolean} [props.allowDeselect=false] - When true, clicking already-selected pill calls onSelect('All')
 * @param {string} [props.gap='gap-[10px]'] - Spacing gap between pills
 * @param {string} [props.className=''] - Additional CSS classes for row container
 */
export default function CategoryPills({
  categories = [],
  selectedCategory = '',
  onSelect,
  allowDeselect = false,
  gap = 'gap-[10px]',
  className = '',
}) {
  return (
    <nav
      aria-label="Categories"
      className={`flex flex-wrap items-center justify-center ${gap} ${className}`}
    >
      {categories.map((cat, index) => {
        const item = typeof cat === 'string'
          ? { value: cat, label: cat }
          : cat;
        const key = item.value || item.label || index;
        const isSelected = selectedCategory === item.value || (item.value === undefined && selectedCategory === item.label);

        return (
          <CategoryPill
            key={key}
            category={item}
            isSelected={isSelected}
            onSelect={onSelect}
            allowDeselect={allowDeselect}
          />
        );
      })}
    </nav>
  );
}
