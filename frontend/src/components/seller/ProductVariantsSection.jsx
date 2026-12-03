import { useState } from 'react';
import { formatVariantLabel } from '../../utils/sellerInventory';
import {
  EDITOR_MODES,
  MAX_ATTRIBUTE_VALUE_LENGTH,
  MAX_VARIANTS_PER_PRODUCT,
  applyBulkPriceToSelected,
  applyBulkStockToSelected,
  computeEditorVariantSummary,
  generateConfigurableMatrix,
  validateOptionLabel,
} from '../../utils/productEditor';

export default function ProductVariantsSection({
  isEditMode,
  mode,
  simple,
  colors,
  sizes,
  configurableRows,
  removedVariantCount = 0,
  confirmVariantRemovals = false,
  persistedVariants = [],
  fieldErrors = {},
  variantErrors = {},
  isDisabled = false,
  onSwitchMode,
  onChangeSimple,
  onChangeConfigurable,
  onToggleConfirmRemovals,
}) {
  const [colorInput, setColorInput] = useState('');
  const [sizeInput, setSizeInput] = useState('');
  const [optionError, setOptionError] = useState('');

  const [bulkPrice, setBulkPrice] = useState('');
  const [bulkStock, setBulkStock] = useState('');
  const [bulkFeedback, setBulkFeedback] = useState({ type: '', message: '' });

  const summary = computeEditorVariantSummary({ mode, simple, configurableRows });

  const rebuildMatrix = (nextColors, nextSizes) => {
    const res = generateConfigurableMatrix({
      colors: nextColors,
      sizes: nextSizes,
      existingRows: configurableRows,
      persistedVariants,
    });
    if (!res.ok) {
      setOptionError(res.error);
      return false;
    }
    setOptionError('');
    onChangeConfigurable({
      colors: nextColors,
      sizes: nextSizes,
      rows: res.rows,
    });
    return true;
  };

  const handleAddOption = (axis) => {
    const raw = axis === 'color' ? colorInput : sizeInput;
    const check = validateOptionLabel(raw);
    if (!check.ok) {
      setOptionError(check.message);
      return;
    }

    const currentList = axis === 'color' ? colors : sizes;
    if (currentList.some((item) => item.toLowerCase() === check.value.toLowerCase())) {
      setOptionError(`"${check.value}" is already added under ${axis === 'color' ? 'Colours' : 'Sizes'}.`);
      return;
    }

    const nextColors = axis === 'color' ? [...colors, check.value] : colors;
    const nextSizes = axis === 'size' ? [...sizes, check.value] : sizes;

    if (rebuildMatrix(nextColors, nextSizes)) {
      if (axis === 'color') setColorInput('');
      else setSizeInput('');
    }
  };

  const handleRemoveOption = (axis, labelToRemove) => {
    const nextColors = axis === 'color' ? colors.filter((c) => c !== labelToRemove) : colors;
    const nextSizes = axis === 'size' ? sizes.filter((s) => s !== labelToRemove) : sizes;
    rebuildMatrix(nextColors, nextSizes);
  };

  const updateRow = (localKey, patch) => {
    onChangeConfigurable({
      colors,
      sizes,
      rows: configurableRows.map((row) =>
        row.localKey === localKey ? { ...row, ...patch } : row
      ),
    });
  };

  const includedRows = configurableRows.filter((r) => r.included);
  const allIncludedSelected =
    includedRows.length > 0 && includedRows.every((r) => r.selectedForBulk);

  const handleToggleSelectAllBulk = () => {
    const nextSelected = !allIncludedSelected;
    onChangeConfigurable({
      colors,
      sizes,
      rows: configurableRows.map((row) =>
        row.included ? { ...row, selectedForBulk: nextSelected } : { ...row, selectedForBulk: false }
      ),
    });
  };

  const handleApplyBulkPrice = () => {
    const res = applyBulkPriceToSelected(configurableRows, bulkPrice);
    if (!res.ok) {
      setBulkFeedback({ type: 'error', message: res.message });
      return;
    }
    onChangeConfigurable({ colors, sizes, rows: res.rows });
    setBulkFeedback({
      type: 'success',
      message: `Applied ₹${bulkPrice.trim()} to ${res.updatedCount} selected variant${res.updatedCount === 1 ? '' : 's'}.`,
    });
  };

  const handleApplyBulkStock = () => {
    const res = applyBulkStockToSelected(configurableRows, bulkStock);
    if (!res.ok) {
      setBulkFeedback({ type: 'error', message: res.message });
      return;
    }
    onChangeConfigurable({ colors, sizes, rows: res.rows });
    setBulkFeedback({
      type: 'success',
      message: `Applied stock ${bulkStock.trim()} to ${res.updatedCount} selected variant${res.updatedCount === 1 ? '' : 's'}.`,
    });
  };

  return (
    <section
      aria-labelledby="section-variants-title"
      className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 space-y-5 shadow-2xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#E8E1D3] pb-3">
        <div>
          <h2 id="section-variants-title" className="font-instrument text-2xl sm:text-3xl text-[#3A332B]">
            3. Pricing, Inventory & Variants
          </h2>
          <p className="font-inter text-xs text-[#5C5140]/80 mt-0.5">
            Selling price only (₹). Choose a single simple listing or generate colour/size combinations.
          </p>
        </div>

        {/* Mode Toggle */}
        <div
          role="group"
          aria-label="Product inventory structure"
          className="inline-flex rounded-[10px] border border-[#DBD0BC] bg-[#FAF4E8] p-1"
        >
          <button
            type="button"
            disabled={isDisabled}
            onClick={() => onSwitchMode(EDITOR_MODES.SIMPLE)}
            aria-pressed={mode === EDITOR_MODES.SIMPLE}
            className={`px-3 py-1.5 rounded-lg font-inter text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              mode === EDITOR_MODES.SIMPLE
                ? 'bg-[#5C5140] text-[#FFF9EE]'
                : 'text-[#3A332B] hover:bg-[#DBD0BC]/50'
            }`}
          >
            Simple Product
          </button>
          <button
            type="button"
            disabled={isDisabled}
            onClick={() => onSwitchMode(EDITOR_MODES.CONFIGURABLE)}
            aria-pressed={mode === EDITOR_MODES.CONFIGURABLE}
            className={`px-3 py-1.5 rounded-lg font-inter text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              mode === EDITOR_MODES.CONFIGURABLE
                ? 'bg-[#5C5140] text-[#FFF9EE]'
                : 'text-[#3A332B] hover:bg-[#DBD0BC]/50'
            }`}
          >
            With Variants
          </button>
        </div>
      </div>

      {/* Mode content */}
      {mode === EDITOR_MODES.SIMPLE ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#FAF4E8] border border-[#E8E1D3] rounded-xl px-3.5 py-2.5">
            <p className="font-inter text-xs text-[#5C5140]/85">
              Creates and manages a single default configuration with no colour or size selection required.
            </p>
            <div className="flex items-center gap-2">
              <span className="font-inter text-xs font-medium text-[#3A332B]">
                Listing Availability:
              </span>
              <button
                type="button"
                disabled={isDisabled}
                onClick={() =>
                  onChangeSimple({
                    ...simple,
                    isActive: simple.isActive === false,
                  })
                }
                aria-pressed={simple.isActive !== false}
                className={`px-3 py-1 rounded-full border font-inter text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  simple.isActive !== false
                    ? 'bg-[#E8EFE3] text-[#2F5233] border-[#C2D4B8]'
                    : 'bg-[#FCECE9] text-[#9A3424] border-[#E8BEB7]'
                }`}
              >
                {simple.isActive !== false ? 'Enabled' : 'Disabled'}
              </button>
            </div>
          </div>

          {simple.isActive === false && (
            <p className="font-inter text-xs text-[#7D4E1D] bg-[#FAF4E8] border border-[#E8E1D3] rounded-xl px-3.5 py-2">
              This simple variant is disabled — it contributes 0 available stock and remains hidden from active public listings while preserving its price, stock, and SKU.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label htmlFor="simple-price-input" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                Selling Price (₹) <span className="text-[#9A3424]" aria-hidden="true">*</span>
              </label>
              <input
                id="simple-price-input"
                type="text"
                inputMode="decimal"
                disabled={isDisabled}
                value={simple.price}
                onChange={(e) => onChangeSimple({ ...simple, price: e.target.value })}
                placeholder="e.g., 899.00"
                aria-invalid={Boolean(fieldErrors.simplePrice)}
                className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] focus:outline-none disabled:bg-[#FAF4E8] ${
                  fieldErrors.simplePrice ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                }`}
              />
              {fieldErrors.simplePrice && (
                <p className="font-inter text-xs text-[#9A3424] mt-1">{fieldErrors.simplePrice}</p>
              )}
            </div>

            <div>
              <label htmlFor="simple-stock-input" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                Available Stock <span className="text-[#9A3424]" aria-hidden="true">*</span>
              </label>
              <input
                id="simple-stock-input"
                type="text"
                inputMode="numeric"
                disabled={isDisabled}
                value={simple.stock}
                onChange={(e) => onChangeSimple({ ...simple, stock: e.target.value })}
                placeholder="e.g., 20"
                aria-invalid={Boolean(fieldErrors.simpleStock)}
                className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] focus:outline-none disabled:bg-[#FAF4E8] ${
                  fieldErrors.simpleStock ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                }`}
              />
              {fieldErrors.simpleStock && (
                <p className="font-inter text-xs text-[#9A3424] mt-1">{fieldErrors.simpleStock}</p>
              )}
            </div>

            <div>
              <label htmlFor="simple-sku-input" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                {simple.id ? 'Variant SKU' : 'Custom SKU (Optional)'}
              </label>
              <input
                id="simple-sku-input"
                type="text"
                maxLength={64}
                disabled={isDisabled}
                value={simple.skuInput}
                onChange={(e) => onChangeSimple({ ...simple, skuInput: e.target.value })}
                placeholder={simple.id ? 'Existing SKU' : 'Auto-generated if blank'}
                aria-invalid={Boolean(fieldErrors.simpleSku)}
                className={`w-full px-3.5 py-2.5 rounded-[10px] bg-white border font-mono text-sm text-[#3A332B] focus:outline-none disabled:bg-[#FAF4E8] ${
                  fieldErrors.simpleSku ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                }`}
              />
              {fieldErrors.simpleSku ? (
                <p className="font-inter text-xs text-[#9A3424] mt-1">{fieldErrors.simpleSku}</p>
              ) : (
                <p className="font-inter text-[11px] text-[#5C5140]/70 mt-1">
                  {simple.id
                    ? 'Leave unchanged to keep current SKU.'
                    : 'Server generates a unique SKU automatically if left blank.'}
                </p>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Option Builders */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Colour Options */}
            <div className="rounded-xl border border-[#E8E1D3] bg-[#FFF9EE]/60 p-4 space-y-2.5">
              <label htmlFor="variant-color-input" className="block font-inter text-xs font-semibold text-[#3A332B]">
                Colours (Optional)
              </label>
              <div className="flex gap-2">
                <input
                  id="variant-color-input"
                  type="text"
                  maxLength={MAX_ATTRIBUTE_VALUE_LENGTH}
                  disabled={isDisabled}
                  value={colorInput}
                  onChange={(e) => setColorInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddOption('color');
                    }
                  }}
                  placeholder="e.g., Sage Green"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-white border border-[#DBD0BC] font-inter text-sm text-[#3A332B] focus:outline-none focus:border-[#5C5140] disabled:bg-[#FAF4E8]"
                />
                <button
                  type="button"
                  disabled={isDisabled}
                  onClick={() => handleAddOption('color')}
                  className="px-3 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] font-inter text-xs font-medium hover:bg-[#3A332B] transition-colors cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Add
                </button>
              </div>
              {colors.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {colors.map((c) => (
                    <span
                      key={c}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#EFE6D6] border border-[#DBD0BC] font-inter text-xs text-[#3A332B]"
                    >
                      {c}
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={() => handleRemoveOption('color', c)}
                        aria-label={`Remove colour ${c}`}
                        className="text-[#5C5140] hover:text-[#9A3424] cursor-pointer font-bold leading-none disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Size Options */}
            <div className="rounded-xl border border-[#E8E1D3] bg-[#FFF9EE]/60 p-4 space-y-2.5">
              <label htmlFor="variant-size-input" className="block font-inter text-xs font-semibold text-[#3A332B]">
                Sizes (Optional)
              </label>
              <div className="flex gap-2">
                <input
                  id="variant-size-input"
                  type="text"
                  maxLength={MAX_ATTRIBUTE_VALUE_LENGTH}
                  disabled={isDisabled}
                  value={sizeInput}
                  onChange={(e) => setSizeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddOption('size');
                    }
                  }}
                  placeholder="e.g., Queen, 500 ml"
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-white border border-[#DBD0BC] font-inter text-sm text-[#3A332B] focus:outline-none focus:border-[#5C5140] disabled:bg-[#FAF4E8]"
                />
                <button
                  type="button"
                  disabled={isDisabled}
                  onClick={() => handleAddOption('size')}
                  className="px-3 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] font-inter text-xs font-medium hover:bg-[#3A332B] transition-colors cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Add
                </button>
              </div>
              {sizes.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {sizes.map((s) => (
                    <span
                      key={s}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#EFE6D6] border border-[#DBD0BC] font-inter text-xs text-[#3A332B]"
                    >
                      {s}
                      <button
                        type="button"
                        disabled={isDisabled}
                        onClick={() => handleRemoveOption('size', s)}
                        aria-label={`Remove size ${s}`}
                        className="text-[#5C5140] hover:text-[#9A3424] cursor-pointer font-bold leading-none disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {optionError && (
            <div role="alert" className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] p-3 font-inter text-xs text-[#9A3424]">
              {optionError}
            </div>
          )}

          {fieldErrors.variants && (
            <div role="alert" className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] p-3 font-inter text-xs text-[#9A3424]">
              {fieldErrors.variants}
            </div>
          )}

          {/* Derived Variant Summary Strip */}
          {configurableRows.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 rounded-xl bg-[#FAF4E8] border border-[#E8E1D3] font-inter text-xs text-[#3A332B]">
              <span>
                <strong>{summary.includedCount}</strong> included ({configurableRows.length - summary.includedCount} excluded)
              </span>
              <span>
                <strong>{summary.enabledCount}</strong> enabled
                {summary.disabledCount > 0 && ` · ${summary.disabledCount} disabled`}
              </span>
              <span>
                Available Stock:{' '}
                <strong className={summary.totalAvailableStock > 0 ? 'text-[#2F5233]' : 'text-[#9A3424]'}>
                  {summary.totalAvailableStock}
                </strong>
              </span>
              <span>
                Price: <strong>{summary.priceRangeText}</strong>
              </span>
              {summary.allDisabled && (
                <span className="px-2 py-0.5 rounded-full bg-[#FCECE9] text-[#9A3424] font-semibold">
                  All included variants are disabled
                </span>
              )}
            </div>
          )}

          {/* Bulk Editing Toolbar */}
          {includedRows.length > 0 && (
            <div className="rounded-xl border border-[#E8E1D3] bg-[#FFF9EE]/70 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-inter text-xs font-semibold text-[#3A332B] cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={isDisabled}
                    checked={allIncludedSelected}
                    onChange={handleToggleSelectAllBulk}
                    className="w-4 h-4 accent-[#5C5140] disabled:opacity-40"
                  />
                  Select all included variants for bulk edit
                </label>
                <span className="font-inter text-[11px] text-[#5C5140]/75">
                  Bulk updates modify price or stock on checked rows only (SKUs are never overwritten).
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="flex gap-2 flex-1">
                  <input
                    type="text"
                    inputMode="decimal"
                    disabled={isDisabled}
                    value={bulkPrice}
                    onChange={(e) => setBulkPrice(e.target.value)}
                    placeholder="Bulk price (₹)"
                    aria-label="Bulk price in rupees"
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-white border border-[#DBD0BC] font-inter text-xs text-[#3A332B] focus:outline-none focus:border-[#5C5140] disabled:bg-[#FAF4E8]"
                  />
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={handleApplyBulkPrice}
                    className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white font-inter text-xs font-medium text-[#3A332B] hover:bg-[#FAF4E8] cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Apply Price
                  </button>
                </div>

                <div className="flex gap-2 flex-1">
                  <input
                    type="text"
                    inputMode="numeric"
                    disabled={isDisabled}
                    value={bulkStock}
                    onChange={(e) => setBulkStock(e.target.value)}
                    placeholder="Bulk stock"
                    aria-label="Bulk stock quantity"
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-white border border-[#DBD0BC] font-inter text-xs text-[#3A332B] focus:outline-none focus:border-[#5C5140] disabled:bg-[#FAF4E8]"
                  />
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={handleApplyBulkStock}
                    className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white font-inter text-xs font-medium text-[#3A332B] hover:bg-[#FAF4E8] cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Apply Stock
                  </button>
                </div>
              </div>

              {bulkFeedback.message && (
                <p
                  className={`font-inter text-xs ${
                    bulkFeedback.type === 'error' ? 'text-[#9A3424]' : 'text-[#2F5233]'
                  }`}
                >
                  {bulkFeedback.message}
                </p>
              )}
            </div>
          )}

          {/* Combination Matrix Table / Mobile Cards */}
          {configurableRows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#DBD0BC] p-6 text-center font-inter text-xs text-[#5C5140]/80">
              Add at least one colour or size option above to automatically generate variant combinations (up to {MAX_VARIANTS_PER_PRODUCT}).
            </div>
          ) : (
            <div className="rounded-xl border border-[#E8E1D3] overflow-hidden">
              <div className="hidden lg:grid lg:grid-cols-[0.45fr_1.4fr_0.9fr_0.8fr_1.2fr_0.8fr_0.8fr] gap-2.5 px-4 py-2.5 bg-[#FAF4E8] border-b border-[#E8E1D3] font-inter text-[11px] font-semibold uppercase tracking-wider text-[#5C5140]">
                <span>Bulk</span>
                <span>Combination</span>
                <span>Price (₹)</span>
                <span>Stock</span>
                <span>SKU</span>
                <span>Enabled</span>
                <span className="text-right">Include</span>
              </div>

              <div className="divide-y divide-[#E8E1D3]">
                {configurableRows.map((row) => {
                  const rowErr = variantErrors[row.localKey] || {};
                  const label = formatVariantLabel(row);

                  return (
                    <div
                      key={row.localKey}
                      className={`p-3.5 lg:px-4 lg:py-3 flex flex-col gap-3 lg:grid lg:grid-cols-[0.45fr_1.4fr_0.9fr_0.8fr_1.2fr_0.8fr_0.8fr] lg:items-start lg:gap-2.5 ${
                        row.included ? 'bg-white' : 'bg-[#FAF6EE]/80 opacity-75'
                      }`}
                    >
                      {/* Bulk Selection Checkbox (separate from Inclusion!) */}
                      <div className="flex items-center justify-between lg:pt-2">
                        <label className="inline-flex items-center gap-2 font-inter text-xs text-[#5C5140] cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={isDisabled || !row.included}
                            checked={row.included && row.selectedForBulk}
                            onChange={(e) =>
                              updateRow(row.localKey, { selectedForBulk: e.target.checked })
                            }
                            aria-label={`Select ${label} for bulk edit`}
                            className="w-4 h-4 accent-[#5C5140] disabled:opacity-40"
                          />
                          <span className="lg:hidden">Select for bulk edit</span>
                        </label>
                      </div>

                      {/* Combination Label + Saved/New Status */}
                      <div className="min-w-0 lg:pt-1">
                        <p className="font-inter text-sm font-semibold text-[#3A332B] break-words">
                          {label}
                        </p>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {row.id ? (
                            <span className="px-1.5 py-0.5 rounded bg-[#E8EFE3] text-[#2F5233] font-inter text-[10px] font-medium">
                              Saved
                            </span>
                          ) : !row.included && row.isPreviouslyExcluded ? (
                            <span className="px-1.5 py-0.5 rounded bg-[#FAF4E8] border border-[#DBD0BC] text-[#5C5140] font-inter text-[10px] font-medium">
                              Previously excluded
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-[#EFE6D6] text-[#5C5140] font-inter text-[10px] font-medium">
                              New
                            </span>
                          )}
                          {!row.included && !row.isPreviouslyExcluded && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FCECE9] text-[#9A3424] font-inter text-[10px] font-medium">
                              Excluded
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Price */}
                      <div>
                        <label className="block lg:hidden font-inter text-[11px] font-semibold text-[#3A332B] mb-1">
                          Selling Price (₹)
                        </label>
                        <input
                          type="text"
                          inputMode="decimal"
                          disabled={isDisabled || !row.included}
                          value={row.price}
                          onChange={(e) => updateRow(row.localKey, { price: e.target.value })}
                          placeholder="0.00"
                          aria-label={`${label} price`}
                          className={`w-full px-2.5 py-1.5 rounded-lg border font-inter text-xs text-[#3A332B] bg-white focus:outline-none disabled:bg-[#FAF4E8] ${
                            rowErr.price ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                          }`}
                        />
                        {rowErr.price && (
                          <p className="font-inter text-[11px] text-[#9A3424] mt-1">{rowErr.price}</p>
                        )}
                      </div>

                      {/* Stock */}
                      <div>
                        <label className="block lg:hidden font-inter text-[11px] font-semibold text-[#3A332B] mb-1">
                          Stock
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          disabled={isDisabled || !row.included}
                          value={row.stock}
                          onChange={(e) => updateRow(row.localKey, { stock: e.target.value })}
                          placeholder="0"
                          aria-label={`${label} stock`}
                          className={`w-full px-2.5 py-1.5 rounded-lg border font-inter text-xs text-[#3A332B] bg-white focus:outline-none disabled:bg-[#FAF4E8] ${
                            rowErr.stock ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                          }`}
                        />
                        {rowErr.stock && (
                          <p className="font-inter text-[11px] text-[#9A3424] mt-1">{rowErr.stock}</p>
                        )}
                      </div>

                      {/* SKU */}
                      <div>
                        <label className="block lg:hidden font-inter text-[11px] font-semibold text-[#3A332B] mb-1">
                          SKU
                        </label>
                        <input
                          type="text"
                          maxLength={64}
                          disabled={isDisabled || !row.included}
                          value={row.skuInput}
                          onChange={(e) => updateRow(row.localKey, { skuInput: e.target.value })}
                          placeholder={row.id ? 'Existing SKU' : 'Auto SKU'}
                          aria-label={`${label} SKU`}
                          className={`w-full px-2.5 py-1.5 rounded-lg border font-mono text-xs text-[#3A332B] bg-white focus:outline-none disabled:bg-[#FAF4E8] ${
                            rowErr.sku ? 'border-[#9A3424]' : 'border-[#DBD0BC] focus:border-[#5C5140]'
                          }`}
                        />
                        {rowErr.sku && (
                          <p className="font-inter text-[11px] text-[#9A3424] mt-1">{rowErr.sku}</p>
                        )}
                      </div>

                      {/* Enabled / Disabled Switch */}
                      <div className="flex items-center justify-between lg:pt-1.5">
                        <span className="lg:hidden font-inter text-xs text-[#5C5140]">Variant State</span>
                        <button
                          type="button"
                          disabled={isDisabled || !row.included}
                          onClick={() => updateRow(row.localKey, { isActive: !row.isActive })}
                          aria-pressed={row.isActive !== false}
                          className={`px-2.5 py-1 rounded-full border font-inter text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            row.isActive !== false
                              ? 'bg-[#E8EFE3] text-[#2F5233] border-[#C2D4B8]'
                              : 'bg-[#EFE6D6] text-[#5C5140] border-[#DBD0BC]'
                          }`}
                        >
                          {row.isActive !== false ? 'Enabled' : 'Disabled'}
                        </button>
                      </div>

                      {/* Include / Exclude Combination Toggle */}
                      <div className="flex items-center justify-between lg:justify-end lg:pt-1.5">
                        <span className="lg:hidden font-inter text-xs text-[#5C5140]">Combination</span>
                        <button
                          type="button"
                          disabled={isDisabled}
                          onClick={() =>
                            updateRow(row.localKey, {
                              included: !row.included,
                              selectedForBulk: row.included ? false : row.selectedForBulk,
                            })
                          }
                          className={`px-2.5 py-1 rounded-lg border font-inter text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                            row.included
                              ? 'border-[#DBD0BC] bg-white text-[#5C5140] hover:bg-[#FCECE9] hover:text-[#9A3424]'
                              : 'border-[#5C5140] bg-[#5C5140] text-[#FFF9EE]'
                          }`}
                        >
                          {row.included ? 'Exclude' : 'Include'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Explicit Confirmation for Saved Variant Removals on Edit */}
      {isEditMode && removedVariantCount > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9]/75 p-4 space-y-2.5"
        >
          <p className="font-inter text-xs font-semibold text-[#9A3424]">
            Pending Variant Removals ({removedVariantCount})
          </p>
          <p className="font-inter text-xs text-[#5C5140] leading-relaxed">
            Saving will permanently remove {removedVariantCount} previously saved variant
            {removedVariantCount === 1 ? '' : 's'} and {removedVariantCount === 1 ? 'its' : 'their'} SKU
            {removedVariantCount === 1 ? '' : 's'} from this product.
          </p>
          <label className="inline-flex items-center gap-2 font-inter text-xs font-medium text-[#3A332B] cursor-pointer">
            <input
              type="checkbox"
              disabled={isDisabled}
              checked={confirmVariantRemovals}
              onChange={(e) => onToggleConfirmRemovals(e.target.checked)}
              className="w-4 h-4 accent-[#9A3424] disabled:opacity-50"
            />
            I confirm permanent removal of {removedVariantCount} saved variant
            {removedVariantCount === 1 ? '' : 's'} on Save Changes
          </label>
          {fieldErrors.confirmVariantRemovals && (
            <p className="font-inter text-xs text-[#9A3424] font-medium">
              {fieldErrors.confirmVariantRemovals}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
