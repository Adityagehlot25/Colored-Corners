import { APPROVED_CATEGORIES } from '../../utils/sellerInventory';
import { MAX_DESC_LENGTH, MAX_NAME_LENGTH } from '../../utils/productEditor';

export default function ProductBasicInfoSection({
  name,
  category,
  desc,
  isDisabled = false,
  fieldErrors,
  onChangeName,
  onChangeCategory,
  onChangeDesc,
}) {
  const descLength = typeof desc === 'string' ? desc.length : 0;

  return (
    <section
      aria-labelledby="section-basic-info-title"
      className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 space-y-4 shadow-2xs"
    >
      <div className="border-b border-[#E8E1D3] pb-3">
        <h2 id="section-basic-info-title" className="font-instrument text-2xl sm:text-3xl text-[#3A332B]">
          1. Product Information
        </h2>
        <p className="font-inter text-xs text-[#5C5140]/80 mt-0.5">
          Core listing identity and storefront category.
        </p>
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <label htmlFor="product-name-input" className="font-inter text-xs font-semibold text-[#3A332B]">
            Product Name <span className="text-[#9A3424]" aria-hidden="true">*</span>
          </label>
          <span className="font-inter text-[11px] text-[#5C5140]/70">
            {name.length}/{MAX_NAME_LENGTH}
          </span>
        </div>
        <input
          id="product-name-input"
          type="text"
          required
          disabled={isDisabled}
          maxLength={MAX_NAME_LENGTH}
          value={name}
          onChange={(e) => onChangeName(e.target.value)}
          placeholder="e.g., Hand-Glazed Terracotta Bowl"
          aria-invalid={Boolean(fieldErrors?.name)}
          aria-describedby={fieldErrors?.name ? 'product-name-error' : undefined}
          className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] placeholder:text-[#5C5140]/45 focus:outline-none disabled:bg-[#FAF4E8] disabled:opacity-75 ${
            fieldErrors?.name ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
          }`}
        />
        {fieldErrors?.name && (
          <p id="product-name-error" className="font-inter text-xs text-[#9A3424] mt-1">
            {fieldErrors.name}
          </p>
        )}
      </div>

      <div>
        <label htmlFor="product-category-select" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
          Category <span className="text-[#9A3424]" aria-hidden="true">*</span>
        </label>
        <select
          id="product-category-select"
          required
          disabled={isDisabled}
          value={category}
          onChange={(e) => onChangeCategory(e.target.value)}
          aria-invalid={Boolean(fieldErrors?.category)}
          aria-describedby={fieldErrors?.category ? 'product-category-error' : undefined}
          className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] focus:outline-none cursor-pointer disabled:bg-[#FAF4E8] disabled:cursor-not-allowed disabled:opacity-75 ${
            fieldErrors?.category ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
          }`}
        >
          <option value="" disabled>
            Select an approved category...
          </option>
          {APPROVED_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        {fieldErrors?.category && (
          <p id="product-category-error" className="font-inter text-xs text-[#9A3424] mt-1">
            {fieldErrors.category}
          </p>
        )}
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <label htmlFor="product-desc-input" className="font-inter text-xs font-semibold text-[#3A332B]">
            Description <span className="font-normal text-[#5C5140]/70">(Optional)</span>
          </label>
          <span className="font-inter text-[11px] text-[#5C5140]/70">
            {descLength}/{MAX_DESC_LENGTH}
          </span>
        </div>
        <textarea
          id="product-desc-input"
          rows={4}
          disabled={isDisabled}
          maxLength={MAX_DESC_LENGTH}
          value={desc}
          onChange={(e) => onChangeDesc(e.target.value)}
          placeholder="Describe craftsmanship, finish, usage, and story in plain text..."
          aria-invalid={Boolean(fieldErrors?.desc)}
          aria-describedby={fieldErrors?.desc ? 'product-desc-error' : undefined}
          className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] placeholder:text-[#5C5140]/45 focus:outline-none resize-y disabled:bg-[#FAF4E8] disabled:opacity-75 ${
            fieldErrors?.desc ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
          }`}
        />
        {fieldErrors?.desc && (
          <p id="product-desc-error" className="font-inter text-xs text-[#9A3424] mt-1">
            {fieldErrors.desc}
          </p>
        )}
      </div>
    </section>
  );
}
