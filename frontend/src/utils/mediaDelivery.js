const IMAGE_DELIVERY_PROFILES = Object.freeze({
  INVENTORY_THUMBNAIL: 'c_limit,w_200,f_auto,q_auto',
  CATALOGUE_CARD: 'c_limit,w_600,f_auto,q_auto',
  GALLERY_THUMBNAIL: 'c_limit,w_300,f_auto,q_auto',
  MAIN_PRODUCT: 'c_limit,w_1200,f_auto,q_auto',
  ZOOM: 'c_limit,w_2000,f_auto,q_auto',
});

const MANAGED_NAMESPACE_SEGMENT = '/coloured-corners/';

export function isTrustedManagedCloudinaryUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://')) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
      return false;
    }
    const match = parsed.pathname.match(/^\/([^/]+)\/image\/upload\/(.+)$/);
    if (!match) return false;

    return `/${match[2]}`.includes(MANAGED_NAMESPACE_SEGMENT);
  } catch {
    return false;
  }
}

export function buildOptimizedImageUrl(rawUrl, profileName = 'MAIN_PRODUCT') {
  if (typeof rawUrl !== 'string') return rawUrl;
  const trimmed = rawUrl.trim();
  if (!isTrustedManagedCloudinaryUrl(trimmed)) {
    return rawUrl;
  }

  const transformation = IMAGE_DELIVERY_PROFILES[profileName];
  if (!transformation && profileName !== 'ORIGINAL') {
    return rawUrl;
  }

  const parsed = new URL(trimmed);
  const match = parsed.pathname.match(/^\/([^/]+)\/image\/upload\/(.+)$/);
  if (!match) return rawUrl;

  const cloudName = match[1];
  const segments = match[2].split('/').filter(Boolean);
  const first = segments[0] || '';
  const tail =
    /^(?:[a-z]{1,4}_[^/,]+)(?:,[a-z]{1,4}_[^/,]+)*$/i.test(first) && !/^v\d+$/.test(first)
      ? segments.slice(1).join('/')
      : segments.join('/');

  parsed.pathname =
    profileName === 'ORIGINAL'
      ? `/${cloudName}/image/upload/${tail}`
      : `/${cloudName}/image/upload/${transformation}/${tail}`;

  return parsed.toString();
}
