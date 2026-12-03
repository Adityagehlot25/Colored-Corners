import { DETAIL_FACET_FIELDS, MAX_FACET_VALUE_LENGTH } from '../../utils/productEditor';

export default function ProductAdditionalDetailsSection({
  details,
  isDisabled = false,
  fieldErrors,
  preservedUnknownFacetKeys = [],
  onChangeDetail,
}) {
  return (
    <section
      aria-labelledby="section-additional-details-title"
      className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 space-y-4 shadow-2xs"
    >
      <div className="border-b border-[#E8E1D3] pb-3">
        <h2 id="section-additional-details-title" className="font-instrument text-2xl sm:text-3xl text-[#3A332B]">
          4. Additional Details
        </h2>
        <p className="font-inter text-xs text-[#5C5140]/80 mt-0.5">
          Optional craftsmanship specifications saved to product details. Leave blank or clear to remove.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {DETAIL_FACET_FIELDS.map((field) => {
          const val = details?.[field.key] ?? '';
          const errorMsg = fieldErrors?.[`facet_${field.key}`];

          return (
            <div key={field.key}>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor={`facet-input-${field.key}`}
                  className="font-inter text-xs font-semibold text-[#3A332B]"
                >
                  {field.label}
                </label>
                <span className="font-inter text-[11px] text-[#5C5140]/70">
                  {val.length}/{MAX_FACET_VALUE_LENGTH}
                </span>
              </div>
              <input
                id={`facet-input-${field.key}`}
                type="text"
                disabled={isDisabled}
                maxLength={MAX_FACET_VALUE_LENGTH}
                value={val}
                onChange={(e) => onChangeDetail(field.key, e.target.value)}
                placeholder={field.placeholder}
                aria-invalid={Boolean(errorMsg)}
                aria-describedby={errorMsg ? `facet-error-${field.key}` : undefined}
                className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] placeholder:text-[#5C5140]/45 focus:outline-none disabled:bg-[#FAF4E8] disabled:opacity-75 ${
                  errorMsg ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                }`}
              />
              {errorMsg && (
                <p id={`facet-error-${field.key}`} className="font-inter text-xs text-[#9A3424] mt-1">
                  {errorMsg}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {preservedUnknownFacetKeys.length > 0 && (
        <p className="font-inter text-[11px] text-[#5C5140]/75 bg-[#FAF4E8] border border-[#E8E1D3] rounded-lg px-3 py-2">
          Existing custom metadata keys ({preservedUnknownFacetKeys.join(', ')}) are preserved automatically when saving.
        </p>
      )}
    </section>
  );
}
