const { IMAGE_DELIVERY_PROFILES } = require('../constants/mediaConstants');

const MANAGED_NAMESPACE_SEGMENT = '/coloured-corners/';

function isTrustedManagedCloudinaryUrl(rawUrl, { cloudName = null } = {}) {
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

    const urlCloudName = match[1];
    const restPath = match[2];

    if (cloudName && urlCloudName !== cloudName) {
      return false;
    }

    return `/${restPath}`.includes(MANAGED_NAMESPACE_SEGMENT);
  } catch {
    return false;
  }
}

function stripKnownTransformations(uploadTail) {
  const segments = uploadTail.split('/').filter(Boolean);
  if (segments.length === 0) return uploadTail;

  const first = segments[0];
  // Strip single-step transformation segments such as c_limit,w_600,f_auto,q_auto
  if (/^(?:[a-z]{1,4}_[^/,]+)(?:,[a-z]{1,4}_[^/,]+)*$/i.test(first) && !/^v\d+$/.test(first)) {
    return segments.slice(1).join('/');
  }
  return segments.join('/');
}

function buildOptimizedImageUrl(rawUrl, profileName = 'MAIN_PRODUCT', options = {}) {
  if (typeof rawUrl !== 'string') return rawUrl;
  const trimmed = rawUrl.trim();
  if (!isTrustedManagedCloudinaryUrl(trimmed, options)) {
    return rawUrl;
  }

  const parsed = new URL(trimmed);
  const match = parsed.pathname.match(/^\/([^/]+)\/image\/upload\/(.+)$/);
  if (!match) return rawUrl;

  const urlCloudName = match[1];
  const canonicalTail = stripKnownTransformations(match[2]);

  if (profileName === 'ORIGINAL') {
    parsed.pathname = `/${urlCloudName}/image/upload/${canonicalTail}`;
    return parsed.toString();
  }

  const profile =
    IMAGE_DELIVERY_PROFILES[profileName] ||
    Object.values(IMAGE_DELIVERY_PROFILES).find((p) => p.key === profileName);

  if (!profile) {
    return rawUrl;
  }

  parsed.pathname = `/${urlCloudName}/image/upload/${profile.transformation}/${canonicalTail}`;
  return parsed.toString();
}

function buildDeliveryProfileUrls(secureUrl, options = {}) {
  if (!secureUrl) return null;
  return {
    original: buildOptimizedImageUrl(secureUrl, 'ORIGINAL', options),
    inventoryThumbnail: buildOptimizedImageUrl(secureUrl, 'INVENTORY_THUMBNAIL', options),
    catalogueCard: buildOptimizedImageUrl(secureUrl, 'CATALOGUE_CARD', options),
    galleryThumbnail: buildOptimizedImageUrl(secureUrl, 'GALLERY_THUMBNAIL', options),
    main: buildOptimizedImageUrl(secureUrl, 'MAIN_PRODUCT', options),
    zoom: buildOptimizedImageUrl(secureUrl, 'ZOOM', options),
  };
}

function serializeProductImage(record) {
  if (!record) return null;
  const plain = typeof record.get === 'function' ? record.get({ plain: true }) : record;

  return {
    id: plain.id,
    productId: plain.productId || null,
    secureUrl: plain.secureUrl || null,
    deliveryUrls: plain.secureUrl ? buildDeliveryProfileUrls(plain.secureUrl) : null,
    format: plain.format || null,
    width: plain.width ?? null,
    height: plain.height ?? null,
    bytes: plain.bytes ?? null,
    state: plain.state,
    sortOrder: plain.sortOrder ?? null,
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  };
}

module.exports = {
  isTrustedManagedCloudinaryUrl,
  buildOptimizedImageUrl,
  buildDeliveryProfileUrls,
  serializeProductImage,
};
