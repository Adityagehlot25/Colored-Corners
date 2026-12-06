import { BRAND_WORDMARK_ASSET } from './BrandIdentity';

export default function CompanyNameText({ className = 'w-[172px] h-auto', alt = 'Coloured Corners' }) {
  return (
    <img
      src={BRAND_WORDMARK_ASSET}
      alt={alt}
      aria-hidden={alt === '' ? true : undefined}
      width={580}
      height={58}
      className={`${className} object-contain select-none`}
    />
  );
}
