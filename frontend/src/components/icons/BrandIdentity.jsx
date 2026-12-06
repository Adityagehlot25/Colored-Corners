export const BRAND_HOUSE_ASSET = '/brand/coloured-corners-house.png';
export const BRAND_WORDMARK_ASSET = '/brand/coloured-corners-wordmark.png';

// Pure #FFF9EE house + vine silhouette extracted from original Logo.svg (without bottom rectangle),
// aligned 1:1 with coloured-corners-house.png for dark/earthy-brown surfaces such as Footer.
const HOUSE_SILHOUETTE_PATH =
  'M181.309 80.9624C187.925 74.9983 198.174 75.7403 203.862 82.5952L301.969 200.838C304.303 203.651 305.581 207.191 305.581 210.845V380.998C307.065 391.004 298.604 404.219 325.353 404.499H55.8276C61.1014 403.109 61.2366 398.874 62.3228 390.847C62.2636 390.385 62.2361 389.917 62.2407 389.445L64.0952 201.607C64.1318 197.912 65.4735 194.348 67.8823 191.546L84.3608 172.377C86.8044 169.535 88.1479 165.91 88.1479 162.162V133.915C88.1479 125.173 95.2994 118.122 104.04 118.245L119.328 118.46C121.56 118.492 123.617 119.676 124.765 121.59C126.853 125.069 131.597 125.778 134.611 123.061L181.309 80.9624ZM189.691 16.1362C189.385 9.06565 190.092 5.08685 196.575 6.936C197.423 7.17811 198.231 7.56393 199 7.99654L207.446 12.7475C210.845 14.6596 212.145 18.902 210.401 22.3901C207.99 27.2128 211.463 32.887 216.83 33.4077C234.114 35.0848 245.965 40.4994 259.966 53.354C265.593 58.5197 273.874 59.3423 280.693 55.9008C292.464 49.9599 302.13 49.5285 316.024 56.9106C319.465 58.7391 320.89 63.4385 319.185 66.9428C316.318 72.8364 318.338 80.4655 321.097 86.4106C321.967 88.2847 322.4 90.448 322.449 93.0434C322.539 97.8614 318.806 101.745 314.183 103.105L311.198 103.983C307.362 105.111 304.298 108.009 302.958 111.776L302.38 113.403C299.841 120.544 291.096 123.162 285.049 118.593C279.776 114.609 272.197 116.237 266.844 120.115C262.788 123.053 257.535 125.076 251.713 122.919C240.764 118.864 242.007 98.4424 251.574 81.7319C254.971 75.7976 255.173 68.0601 250.316 63.2465C243.38 56.3725 237.235 51.6242 231.016 48.3979C224.009 44.7627 215.097 59.3573 213.515 67.0913C213.515 67.0913 211.198 79.0186 206.66 77.3755C190.707 71.5995 185.568 66.1328 184.127 62.4497C183.044 59.678 183.286 56.1633 181.91 53.5249C179.86 49.5959 175.098 47.9513 171.06 49.7768L163.057 53.394C154.282 57.3609 157.789 69.4112 159.339 78.9155C159.931 82.5454 157.269 84.3056 153.808 85.5493C148.095 87.602 143.059 87.9961 137.234 87.0551C129.215 85.7598 120.862 88.9392 117.542 96.353L110.801 111.408C109.473 114.374 106.45 117.126 103.206 117.322C99.1623 117.565 97.077 113.608 96.9731 109.559C96.7242 99.8477 99.0296 92.4651 105.982 84.1626C111.973 77.0083 112.399 65.8204 110.711 56.643C109.041 47.5609 111.252 37.2997 120.456 30.7358C122.319 29.4066 124.62 28.6461 126.875 29.0424C128.966 29.4101 130.562 30.3304 131.767 31.8667C138.836 40.8762 147.129 50.495 157.589 45.8335L176.194 37.5424C178.824 36.3703 181.08 34.4957 182.714 32.1255L186.933 26.0092C188.926 23.1194 189.843 19.6433 189.691 16.1362Z';

/**
 * Reusable Coloured Corners brand lockup consuming the shared canonical artwork.
 *
 * @param {object} props
 * @param {'horizontal' | 'compact' | 'stacked' | 'icon-only'} [props.variant='horizontal']
 * @param {'default' | 'on-dark'} [props.tone='default']
 * @param {import('react').ReactNode} [props.subtitle]
 * @param {string} [props.label='Coloured Corners']
 * @param {boolean} [props.decorative=false]
 * @param {string} [props.className]
 * @param {string} [props.iconClassName]
 * @param {string} [props.wordmarkClassName]
 * @param {string} [props.wordmarkWrapperClassName]
 * @param {string} [props.textBlockClassName]
 */
export default function BrandIdentity({
  variant = 'horizontal',
  tone = 'default',
  subtitle = null,
  label = 'Coloured Corners',
  decorative = false,
  className = '',
  iconClassName = '',
  wordmarkClassName = '',
  wordmarkWrapperClassName = '',
  textBlockClassName = '',
}) {
  const isIconOnly = variant === 'icon-only';
  const isStacked = variant === 'stacked';
  const isCompact = variant === 'compact';

  const defaultLayoutClass = isIconOnly
    ? 'inline-flex items-center justify-center'
    : isStacked
      ? 'flex flex-col items-center'
      : isCompact
        ? 'inline-flex items-center gap-2 sm:gap-3 min-w-0'
        : 'inline-flex items-center gap-3 min-w-0';

  const defaultIconClass = isStacked
    ? 'w-[220px] xl:w-[252px]'
    : isCompact
      ? 'w-[34px] h-[38px] sm:w-[39px] sm:h-[43px]'
      : 'w-[39px] h-[43px]';

  const defaultWordmarkClass = isStacked
    ? 'w-[205px] xl:w-[230px] h-auto'
    : 'w-[172px] h-auto';

  const houseAlt = decorative ? '' : isIconOnly ? label : '';
  const houseAriaHidden = decorative || !isIconOnly ? true : undefined;
  const wordmarkAlt = decorative ? '' : label;
  const wordmarkAriaHidden = decorative ? true : undefined;

  const renderHouse = () => {
    const resolvedIconClass = `${iconClassName || defaultIconClass} shrink-0`;

    if (tone === 'on-dark') {
      return (
        <span className={`relative inline-block ${resolvedIconClass}`}>
          <svg
            viewBox="0 0 381 414"
            aria-hidden="true"
            className="block w-full h-auto pointer-events-none select-none"
          >
            <path d={HOUSE_SILHOUETTE_PATH} fill="#FFF9EE" />
          </svg>
          <img
            src={BRAND_HOUSE_ASSET}
            alt={houseAlt}
            aria-hidden={houseAriaHidden}
            width={635}
            height={687}
            className="absolute inset-0 w-full h-full object-contain pointer-events-none select-none"
          />
        </span>
      );
    }

    return (
      <img
        src={BRAND_HOUSE_ASSET}
        alt={houseAlt}
        aria-hidden={houseAriaHidden}
        width={635}
        height={687}
        className={`${resolvedIconClass} object-contain select-none`}
      />
    );
  };

  if (isIconOnly) {
    return (
      <span className={`${defaultLayoutClass} ${className}`.trim()}>
        {renderHouse()}
      </span>
    );
  }

  const wordmarkImg = (
    <img
      src={BRAND_WORDMARK_ASSET}
      alt={wordmarkAlt}
      aria-hidden={wordmarkAriaHidden}
      width={580}
      height={58}
      className={`${wordmarkClassName || defaultWordmarkClass} object-contain shrink-0 select-none`}
    />
  );

  const defaultWordmarkWrapper =
    tone === 'on-dark'
      ? 'inline-flex items-center justify-center rounded-[10px] bg-[#FFF9EE] px-3.5 py-2 shadow-xs border border-[#E8E1D3]/50'
      : 'inline-flex items-center';

  return (
    <span className={`${defaultLayoutClass} ${className}`.trim()}>
      {renderHouse()}
      <span className={`min-w-0 ${subtitle ? 'flex flex-col items-start' : 'inline-flex items-center'} ${textBlockClassName}`.trim()}>
        <span className={`${wordmarkWrapperClassName || defaultWordmarkWrapper}`.trim()}>
          {wordmarkImg}
        </span>
        {subtitle}
      </span>
    </span>
  );
}
