import { INDIAN_STATES_AND_UTS } from '../../utils/cartHelpers';
import {
  ADDRESS_LABEL_OPTIONS,
  MAX_CUSTOM_LABEL_LENGTH,
} from '../../utils/addressHelpers';

const MAJOR_INDIAN_CITIES = [
  'Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Ahmedabad', 'Chennai', 'Kolkata', 'Surat', 'Pune',
  'Jaipur', 'Lucknow', 'Kanpur', 'Nagpur', 'Indore', 'Thane', 'Bhopal', 'Visakhapatnam',
];

function fieldClassName(hasError) {
  return `w-full p-3 bg-[#FFF9EE] border rounded-lg text-sm text-[#3A332B] placeholder:text-[#5C5140]/50 focus:outline-none focus:ring-2 focus:ring-[#5C5140]/20 disabled:opacity-60 disabled:cursor-not-allowed transition-colors ${
    hasError
      ? 'border-[#9A3424] focus:border-[#9A3424]'
      : 'border-[#DBD0BC] focus:border-[#5C5140]'
  }`;
}

export default function DeliveryAddressForm({
  idPrefix = 'delivery-address',
  value,
  errors = {},
  touched = {},
  onChange,
  disabled = false,
  showLabelFields = false,
  labelType = 'HOME',
  customLabel = '',
  onLabelTypeChange,
  onCustomLabelChange,
  firstInputRef,
  topSlot = null,
  middleSlot = null,
  bottomSlot = null,
  errorBanner = null,
}) {
  const showError = (field) => Boolean(touched[field] && errors[field]);
  const datalistId = `${idPrefix}-indian-cities`;

  return (
    <div className="flex flex-col gap-4 min-w-0">
      {topSlot}

      {errorBanner && (
        <div
          role="alert"
          className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] px-4 py-3 font-inter text-sm text-[#9A3424]"
        >
          {errorBanner}
        </div>
      )}

      {showLabelFields && (
        <fieldset disabled={disabled} className="min-w-0 space-y-2.5 pb-3 border-b border-[#E8E1D3]">
          <legend className="block text-xs font-medium text-[#5C5140] mb-1.5">
            Address Label *
          </legend>
          <div className="flex flex-wrap gap-2">
            {ADDRESS_LABEL_OPTIONS.map((option) => {
              const selected = labelType === option.value;
              const optionId = `${idPrefix}-label-${option.value.toLowerCase()}`;
              return (
                <label
                  key={option.value}
                  htmlFor={optionId}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border text-sm font-medium cursor-pointer transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#5C5140] has-[:focus-visible]:ring-offset-1 ${
                    selected
                      ? 'bg-[#5C5140] border-[#5C5140] text-[#FFF9EE]'
                      : 'bg-[#FAF4E8] border-[#DBD0BC] text-[#3A332B] hover:bg-[#EFE5D3]'
                  } ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
                >
                  <input
                    id={optionId}
                    type="radio"
                    name={`${idPrefix}-label-type`}
                    value={option.value}
                    checked={selected}
                    onChange={() => onLabelTypeChange?.(option.value)}
                    className="sr-only"
                  />
                  <span>{option.label}</span>
                </label>
              );
            })}
          </div>
          {showError('labelType') && (
            <p role="alert" className="text-xs text-[#9A3424]">
              {errors.labelType}
            </p>
          )}

          {labelType === 'OTHER' && (
            <div className="pt-1">
              <label
                htmlFor={`${idPrefix}-custom-label`}
                className="block text-xs font-medium text-[#5C5140] mb-1.5"
              >
                Custom Label (Optional)
              </label>
              <input
                id={`${idPrefix}-custom-label`}
                name="customLabel"
                type="text"
                maxLength={MAX_CUSTOM_LABEL_LENGTH}
                disabled={disabled}
                placeholder="e.g. Parents' Flat, Studio"
                value={customLabel}
                onChange={(e) => onCustomLabelChange?.(e.target.value)}
                aria-invalid={showError('customLabel') ? 'true' : undefined}
                aria-describedby={
                  showError('customLabel')
                    ? `${idPrefix}-custom-label-error`
                    : `${idPrefix}-custom-label-hint`
                }
                className={fieldClassName(showError('customLabel'))}
              />
              {showError('customLabel') ? (
                <p
                  id={`${idPrefix}-custom-label-error`}
                  role="alert"
                  className="text-xs text-[#9A3424] mt-1"
                >
                  {errors.customLabel}
                </p>
              ) : (
                <p
                  id={`${idPrefix}-custom-label-hint`}
                  className="text-[11px] text-[#5C5140]/75 mt-1"
                >
                  Up to {MAX_CUSTOM_LABEL_LENGTH} characters. Leave blank to display as Other.
                </p>
              )}
            </div>
          )}
        </fieldset>
      )}

      <div>
        <label
          htmlFor={`${idPrefix}-recipientName`}
          className="block text-xs font-medium text-[#5C5140] mb-1.5"
        >
          Recipient Full Name *
        </label>
        <input
          ref={firstInputRef}
          id={`${idPrefix}-recipientName`}
          required
          name="recipientName"
          type="text"
          autoComplete="name"
          disabled={disabled}
          placeholder="Full name for delivery"
          value={value.recipientName}
          onChange={(e) => onChange('recipientName', e.target.value)}
          aria-invalid={showError('recipientName') ? 'true' : undefined}
          aria-describedby={
            showError('recipientName') ? `${idPrefix}-recipientName-error` : undefined
          }
          className={fieldClassName(showError('recipientName'))}
        />
        {showError('recipientName') && (
          <p
            id={`${idPrefix}-recipientName-error`}
            role="alert"
            className="text-xs text-[#9A3424] mt-1"
          >
            {errors.recipientName}
          </p>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-4">
        <div className="w-full sm:w-1/3 min-w-0">
          <label
            htmlFor={`${idPrefix}-flat`}
            className="block text-xs font-medium text-[#5C5140] mb-1.5"
          >
            Flat / Floor No. *
          </label>
          <input
            id={`${idPrefix}-flat`}
            required
            name="flat"
            type="text"
            disabled={disabled}
            placeholder="e.g. 12A"
            value={value.flat}
            onChange={(e) => onChange('flat', e.target.value)}
            aria-invalid={showError('flat') ? 'true' : undefined}
            aria-describedby={showError('flat') ? `${idPrefix}-flat-error` : undefined}
            className={fieldClassName(showError('flat'))}
          />
          {showError('flat') && (
            <p id={`${idPrefix}-flat-error`} role="alert" className="text-xs text-[#9A3424] mt-1">
              {errors.flat}
            </p>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <label
            htmlFor={`${idPrefix}-building`}
            className="block text-xs font-medium text-[#5C5140] mb-1.5"
          >
            Building / Street Name *
          </label>
          <input
            id={`${idPrefix}-building`}
            required
            name="building"
            type="text"
            disabled={disabled}
            placeholder="Building, Society, or Street"
            value={value.building}
            onChange={(e) => onChange('building', e.target.value)}
            aria-invalid={showError('building') ? 'true' : undefined}
            aria-describedby={showError('building') ? `${idPrefix}-building-error` : undefined}
            className={fieldClassName(showError('building'))}
          />
          {showError('building') && (
            <p
              id={`${idPrefix}-building-error`}
              role="alert"
              className="text-xs text-[#9A3424] mt-1"
            >
              {errors.building}
            </p>
          )}
        </div>
      </div>

      <div>
        <label
          htmlFor={`${idPrefix}-line2`}
          className="block text-xs font-medium text-[#5C5140] mb-1.5"
        >
          Landmark / Area (Optional)
        </label>
        <input
          id={`${idPrefix}-line2`}
          name="line2"
          type="text"
          disabled={disabled}
          placeholder="Additional address details"
          value={value.line2}
          onChange={(e) => onChange('line2', e.target.value)}
          aria-invalid={showError('line2') ? 'true' : undefined}
          aria-describedby={showError('line2') ? `${idPrefix}-line2-error` : undefined}
          className={fieldClassName(showError('line2'))}
        />
        {showError('line2') && (
          <p id={`${idPrefix}-line2-error`} role="alert" className="text-xs text-[#9A3424] mt-1">
            {errors.line2}
          </p>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-4">
        <div className="w-full sm:w-36 shrink-0">
          <label
            htmlFor={`${idPrefix}-pin`}
            className="block text-xs font-medium text-[#5C5140] mb-1.5"
          >
            6-Digit PIN Code *
          </label>
          <input
            id={`${idPrefix}-pin`}
            required
            name="pin"
            type="text"
            maxLength={6}
            inputMode="numeric"
            disabled={disabled}
            placeholder="400001"
            value={value.pin}
            onChange={(e) => onChange('pin', e.target.value.replace(/\D/g, '').slice(0, 6))}
            aria-invalid={showError('pin') ? 'true' : undefined}
            aria-describedby={showError('pin') ? `${idPrefix}-pin-error` : undefined}
            className={fieldClassName(showError('pin'))}
          />
          {showError('pin') && (
            <p id={`${idPrefix}-pin-error`} role="alert" className="text-xs text-[#9A3424] mt-1">
              {errors.pin}
            </p>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <label
            htmlFor={`${idPrefix}-city`}
            className="block text-xs font-medium text-[#5C5140] mb-1.5"
          >
            City *
          </label>
          <input
            id={`${idPrefix}-city`}
            required
            name="city"
            type="text"
            list={datalistId}
            disabled={disabled}
            placeholder="City"
            value={value.city}
            onChange={(e) => onChange('city', e.target.value)}
            aria-invalid={showError('city') ? 'true' : undefined}
            aria-describedby={showError('city') ? `${idPrefix}-city-error` : undefined}
            className={fieldClassName(showError('city'))}
          />
          <datalist id={datalistId}>
            {MAJOR_INDIAN_CITIES.map((city) => (
              <option key={city} value={city} />
            ))}
          </datalist>
          {showError('city') && (
            <p id={`${idPrefix}-city-error`} role="alert" className="text-xs text-[#9A3424] mt-1">
              {errors.city}
            </p>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <label
            htmlFor={`${idPrefix}-state`}
            className="block text-xs font-medium text-[#5C5140] mb-1.5"
          >
            State / UT *
          </label>
          <select
            id={`${idPrefix}-state`}
            name="state"
            disabled={disabled}
            value={value.state}
            onChange={(e) => onChange('state', e.target.value)}
            aria-invalid={showError('state') ? 'true' : undefined}
            aria-describedby={showError('state') ? `${idPrefix}-state-error` : undefined}
            className={`${fieldClassName(showError('state'))} cursor-pointer`}
          >
            <option value="">Select State</option>
            {INDIAN_STATES_AND_UTS.map((state) => (
              <option key={state} value={state}>
                {state}
              </option>
            ))}
          </select>
          {showError('state') && (
            <p id={`${idPrefix}-state-error`} role="alert" className="text-xs text-[#9A3424] mt-1">
              {errors.state}
            </p>
          )}
        </div>
      </div>

      <div className="border-t border-[#E8E1D3] pt-4 mt-1">
        <label
          htmlFor={`${idPrefix}-phone`}
          className="block text-xs font-medium text-[#5C5140] mb-1.5"
        >
          Delivery Mobile Number *
        </label>
        <div className="flex gap-3">
          <span
            aria-hidden="true"
            className="px-3.5 py-3 bg-[#FAF4E8] border border-[#DBD0BC] rounded-lg text-sm text-[#5C5140] select-none shrink-0"
          >
            +91
          </span>
          <input
            id={`${idPrefix}-phone`}
            required
            name="phone"
            type="tel"
            maxLength={10}
            inputMode="numeric"
            autoComplete="tel-national"
            disabled={disabled}
            placeholder="10-digit mobile number"
            value={value.phone}
            onChange={(e) => onChange('phone', e.target.value.replace(/\D/g, '').slice(0, 10))}
            aria-invalid={showError('phone') ? 'true' : undefined}
            aria-describedby={showError('phone') ? `${idPrefix}-phone-error` : `${idPrefix}-phone-hint`}
            className={`flex-1 min-w-0 ${fieldClassName(showError('phone'))}`}
          />
        </div>
        {showError('phone') ? (
          <p id={`${idPrefix}-phone-error`} role="alert" className="text-xs text-[#9A3424] mt-1">
            {errors.phone}
          </p>
        ) : (
          <p id={`${idPrefix}-phone-hint`} className="text-[11px] text-[#5C5140]/75 mt-1.5">
            Recipient and delivery phone can differ from your account details and are never used for
            sign-in or OTP.
          </p>
        )}
        <p className="text-[11px] text-[#5C5140]/75 mt-1">
          Shipping country: India. Entering a valid PIN code checks format only and does not
          guarantee delivery coverage.
        </p>
      </div>

      {middleSlot}
      {bottomSlot}
    </div>
  );
}
