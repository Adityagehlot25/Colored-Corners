import { BRAND_HOUSE_ASSET } from './BrandIdentity';

export default function BrandLogo({ className = 'w-[39px] h-[43px]', alt = '' }) {
  return (
    <img
      src={BRAND_HOUSE_ASSET}
      alt={alt}
      aria-hidden={alt === '' ? true : undefined}
      width={635}
      height={687}
      className={`${className} object-contain select-none`}
    />
  );
}
