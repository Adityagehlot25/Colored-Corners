import {
  formatAddressLabel,
  formatFullAddressLines,
  getVisibleCheckoutAddresses,
} from '../../utils/addressHelpers';

const INITIAL_VISIBLE_SAVED_COUNT = 3;

function RadioDot({ selected }) {
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
        selected ? 'border-[#5C5140] bg-white' : 'border-[#B8AA95] bg-white'
      }`}
    >
      {selected && <span className="h-2.5 w-2.5 rounded-full bg-[#5C5140]" />}
    </span>
  );
}

function AddressDetailsBlock({ shippingAddress }) {
  if (!shippingAddress || typeof shippingAddress !== 'object') return null;
  const lines = formatFullAddressLines(shippingAddress);
  return (
    <div className="font-inter text-sm text-[#3A332B] space-y-0.5 min-w-0 [overflow-wrap:anywhere]">
      <p className="font-semibold">{shippingAddress.recipientName}</p>
      <p className="text-[#5C5140]">{lines.streetLine}</p>
      {lines.line2 && <p className="text-[#5C5140]">{lines.line2}</p>}
      <p className="text-[#5C5140]">{lines.localityLine}</p>
      <p className="text-[#5C5140]">{shippingAddress.country || 'India'}</p>
      <p className="text-xs text-[#3A332B] pt-0.5">
        Phone: <span className="font-medium">+91 {shippingAddress.phone}</span>
      </p>
    </div>
  );
}

export default function CheckoutAddressSelector({
  savedAddresses = [],
  selectedSource = 'none',
  selectedAddress = null,
  confirmedOneTimeAddress = null,
  conflictedAddressId = null,
  showAllSaved = false,
  onToggleShowAll,
  onSelectSaved,
  onSelectOneTime,
  onEditSaved,
  onEditOneTime,
  onAddNew,
  disabled = false,
}) {
  const hasMultipleSaved = savedAddresses.length > 1;
  const {
    visibleSaved: visibleSavedAddresses,
    hiddenCount,
    showToggle,
    isExpanded,
  } = getVisibleCheckoutAddresses({
    savedAddresses,
    selectedSource,
    selectedAddressId: selectedAddress?.id ?? null,
    showAllSaved,
    maxCollapsed: INITIAL_VISIBLE_SAVED_COUNT,
  });
  const showDeliveringHereTag = hasMultipleSaved || Boolean(confirmedOneTimeAddress);

  return (
    <div data-testid="checkout-address-selector" className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-[#5C5140]">
          Deliver to
        </p>
        {hasMultipleSaved && (
          <p className="text-xs text-[#5C5140]/85">
            {savedAddresses.length} saved addresses — select one for this order
          </p>
        )}
      </div>

      <fieldset disabled={disabled} className="space-y-3 min-w-0">
        <legend className="sr-only">Choose a delivery address for this order</legend>

        {/* Optional confirmed one-time address card (remains selectable alongside saved addresses) */}
        {confirmedOneTimeAddress && (
          <div
            data-testid={
              selectedSource === 'one_time' ? 'checkout-deliver-to-summary' : 'checkout-onetime-card'
            }
            className={`flex items-start gap-3 rounded-xl border p-4 transition-colors min-w-0 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-[#5C5140] has-[input:focus-visible]:ring-offset-2 ${
              selectedSource === 'one_time'
                ? 'border-[#5C5140] bg-[#FAF4E8]/75 shadow-2xs'
                : 'border-[#E8E1D3] bg-white hover:border-[#DBD0BC] hover:bg-[#FAF4E8]/35'
            } ${disabled ? 'opacity-65' : ''}`}
          >
            <label
              htmlFor="checkout-radio-one-time"
              className="flex flex-1 items-start gap-3 min-w-0 cursor-pointer"
            >
              <input
                id="checkout-radio-one-time"
                type="radio"
                name="checkout-delivery-address"
                checked={selectedSource === 'one_time'}
                onChange={() => onSelectOneTime?.()}
                className="sr-only"
              />
              <RadioDot selected={selectedSource === 'one_time'} />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#DBD0BC] bg-white text-[#5C5140] text-xs font-semibold">
                    One-time address (not saved)
                  </span>
                  {selectedSource === 'one_time' && (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#C6DEC8] bg-[#EEF5EE] text-[#2F5233] text-xs font-medium">
                      Delivering here
                    </span>
                  )}
                </div>
                <AddressDetailsBlock shippingAddress={confirmedOneTimeAddress} />
              </div>
            </label>

            <button
              type="button"
              disabled={disabled}
              onClick={() => onEditOneTime?.()}
              className="shrink-0 px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
            >
              Edit
            </button>
          </div>
        )}

        {/* Saved address radio cards (default first, up to 3 when collapsed) */}
        {visibleSavedAddresses.map((entry) => {
          const isSelected = selectedSource === 'saved' && selectedAddress?.id === entry.id;
          const isConflicted = Boolean(isSelected && conflictedAddressId && entry.id === conflictedAddressId);
          const label = formatAddressLabel(entry);
          const radioId = `checkout-radio-addr-${entry.id}`;

          return (
            <div
              key={entry.id}
              data-testid={
                isSelected && !isConflicted
                  ? 'checkout-deliver-to-summary'
                  : 'checkout-saved-address-option'
              }
              className={`flex items-start gap-3 rounded-xl border p-4 transition-colors min-w-0 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-[#5C5140] has-[input:focus-visible]:ring-offset-2 ${
                isConflicted
                  ? 'border-[#9A3424]/50 bg-[#FDF5F3]/60'
                  : isSelected
                    ? 'border-[#5C5140] bg-[#FAF4E8]/75 shadow-2xs'
                    : 'border-[#E8E1D3] bg-white hover:border-[#DBD0BC] hover:bg-[#FAF4E8]/35'
              } ${disabled ? 'opacity-65' : ''}`}
            >
              <label
                htmlFor={radioId}
                className="flex flex-1 items-start gap-3 min-w-0 cursor-pointer"
              >
                <input
                  id={radioId}
                  type="radio"
                  name="checkout-delivery-address"
                  checked={isSelected}
                  onChange={() => onSelectSaved?.(entry)}
                  className="sr-only"
                />
                <RadioDot selected={isSelected} />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#DBD0BC] bg-white text-[#3A332B] text-xs font-semibold [overflow-wrap:anywhere]">
                      {label}
                    </span>
                    {entry.isDefault && (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#C6DEC8] bg-[#EEF5EE] text-[#2F5233] text-xs font-medium">
                        Default
                      </span>
                    )}
                    {isConflicted ? (
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#E8BEB7] bg-[#FCECE9] text-[#9A3424] text-xs font-medium">
                        Updated — review above
                      </span>
                    ) : (
                      isSelected &&
                      showDeliveringHereTag && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#5C5140]/30 bg-white text-[#3A332B] text-xs font-medium">
                          Delivering here
                        </span>
                      )
                    )}
                  </div>
                  <AddressDetailsBlock shippingAddress={entry.shippingAddress} />
                </div>
              </label>

              <button
                type="button"
                disabled={disabled}
                onClick={() => onEditSaved?.(entry)}
                aria-label={`Edit ${label} address for ${entry.shippingAddress?.recipientName || 'recipient'}`}
                className="shrink-0 px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
              >
                Edit
              </button>
            </div>
          );
        })}
      </fieldset>

      {showToggle && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onToggleShowAll?.()}
          aria-expanded={isExpanded}
          className="text-xs font-medium text-[#5C5140] underline underline-offset-4 hover:text-[#3A332B] transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
        >
          {isExpanded
            ? 'Show fewer saved addresses'
            : `Show all saved addresses (${hiddenCount} more)`}
        </button>
      )}

      {hasMultipleSaved && (
        <p className="text-[11px] text-[#5C5140]/80">
          Choosing another saved address applies to this order only and will not change your
          account default.
        </p>
      )}

      <div className="pt-3 border-t border-[#E8E1D3]">
        <button
          type="button"
          data-testid="checkout-add-new-address-button"
          disabled={disabled}
          onClick={() => onAddNew?.()}
          className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-1 px-4 py-3.5 rounded-xl border border-dashed border-[#B8AA95] bg-[#FAF4E8]/35 text-left hover:border-[#5C5140] hover:bg-[#FAF4E8]/80 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
        >
          <span className="font-inter text-sm font-semibold text-[#3A332B]">
            + Add a new address
          </span>
          <span className="font-inter text-xs text-[#5C5140]">
            Send a gift or deliver somewhere else — saving is optional
          </span>
        </button>
      </div>
    </div>
  );
}
