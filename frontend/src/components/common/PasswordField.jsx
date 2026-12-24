import { forwardRef, useState } from 'react';

/**
 * Accessible password input with show/hide toggle styled in Warm Boutique Cream.
 * Never trims input and permits spaces, paste, password managers, and Unicode.
 */
const PasswordField = forwardRef(function PasswordField(
  {
    id,
    name,
    label,
    value,
    onChange,
    autoComplete,
    placeholder,
    required = false,
    disabled = false,
    hint,
    error,
    hideLabel = false,
    className = '',
  },
  ref
) {
  const [visible, setVisible] = useState(false);

  const hintId = hint ? `${id}-hint` : null;
  const errorId = error ? `${id}-error` : null;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={`flex flex-col gap-1.5 min-w-0 ${className}`}>
      <label
        htmlFor={id}
        className={
          hideLabel
            ? 'sr-only'
            : 'font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]'
        }
      >
        {label}
      </label>

      <div
        className={`flex items-stretch h-[51px] w-full rounded-[10px] bg-white border shadow-sm transition-colors focus-within:border-[#5C5140] focus-within:ring-2 focus-within:ring-[#5C5140]/20 ${
          error ? 'border-[#9A3424]' : 'border-[#E8E1D3]'
        } ${disabled ? 'opacity-70' : ''}`}
      >
        <input
          ref={ref}
          id={id}
          name={name || id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={onChange}
          autoComplete={autoComplete}
          placeholder={placeholder}
          required={required}
          disabled={disabled}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          className="flex-1 min-w-0 h-full px-4 bg-transparent outline-none text-[#3A332B] placeholder:text-[#5C5140]/50 font-inter text-[15px] rounded-l-[10px]"
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          aria-controls={id}
          className="shrink-0 px-3.5 rounded-r-[10px] font-inter text-xs font-semibold text-[#5C5140] hover:text-[#3A332B] hover:bg-[#FAF4E8] border-l border-[#E8E1D3] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5C5140] disabled:cursor-not-allowed"
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>

      {hint && (
        <p id={hintId} className="font-inter text-xs text-[#5C5140]/85 leading-relaxed">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="font-inter text-xs text-[#9A3424] leading-relaxed">
          {error}
        </p>
      )}
    </div>
  );
});

export default PasswordField;
