const IMAGE_STATES = Object.freeze({
  UPLOADING: 'UPLOADING',
  READY: 'READY',
  ATTACHED: 'ATTACHED',
  DELETE_PENDING: 'DELETE_PENDING',
  DELETED: 'DELETED',
});

const IMAGE_MODES = Object.freeze({
  LEGACY: 'LEGACY',
  MANAGED: 'MANAGED',
});

const ALLOWED_IMAGE_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const ALLOWED_IMAGE_FORMATS = Object.freeze(['jpeg', 'png', 'webp']);

const CLOUDINARY_ALLOWED_FORMATS = Object.freeze(['jpg', 'jpeg', 'png', 'webp']);

const MAX_UPLOAD_FILE_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_DECODED_PIXELS = 24_000_000; // 24 megapixels
const MAX_INPUT_EDGE_PX = 10_000;
const MAX_RETAINED_EDGE_PX = 2400;
const UPLOAD_FORM_FIELD_NAME = 'image';

const ABANDONED_IMAGE_TTL_HOURS = 24;
const STALE_UPLOADING_TTL_MINUTES = 60;
const UNCERTAIN_RECONCILE_GRACE_MINUTES = 5;
const MAX_DELETE_ATTEMPTS = 5;

const MAX_UNATTACHED_IMAGES_PER_SELLER = 30;
const DAILY_UPLOAD_COUNT_LIMIT = 100;
const DAILY_UPLOAD_BYTE_BUDGET = 100 * 1024 * 1024; // 100 MiB / 24h
const MAX_CONCURRENT_UPLOADS = 2;
const MAX_UPLOAD_QUEUE = 4;
const UPLOAD_QUEUE_TIMEOUT_MS = 10_000;

const CLOUDINARY_UPLOAD_TIMEOUT_MS = 15_000;
const CLOUDINARY_DESTROY_TIMEOUT_MS = 10_000;
const CLOUDINARY_LOOKUP_TIMEOUT_MS = 8_000;

const MEDIA_QUOTA_ADVISORY_LOCK_KEY = 63918275;

const IMAGE_DELIVERY_PROFILES = Object.freeze({
  INVENTORY_THUMBNAIL: Object.freeze({
    key: 'inventoryThumbnail',
    width: 200,
    transformation: 'c_limit,w_200,f_auto,q_auto',
  }),
  CATALOGUE_CARD: Object.freeze({
    key: 'catalogueCard',
    width: 600,
    transformation: 'c_limit,w_600,f_auto,q_auto',
  }),
  GALLERY_THUMBNAIL: Object.freeze({
    key: 'galleryThumbnail',
    width: 300,
    transformation: 'c_limit,w_300,f_auto,q_auto',
  }),
  MAIN_PRODUCT: Object.freeze({
    key: 'main',
    width: 1200,
    transformation: 'c_limit,w_1200,f_auto,q_auto',
  }),
  ZOOM: Object.freeze({
    key: 'zoom',
    width: 2000,
    transformation: 'c_limit,w_2000,f_auto,q_auto',
  }),
});

module.exports = {
  IMAGE_STATES,
  IMAGE_MODES,
  ALLOWED_IMAGE_MIME_TYPES,
  ALLOWED_IMAGE_FORMATS,
  CLOUDINARY_ALLOWED_FORMATS,
  MAX_UPLOAD_FILE_BYTES,
  MAX_DECODED_PIXELS,
  MAX_INPUT_EDGE_PX,
  MAX_RETAINED_EDGE_PX,
  UPLOAD_FORM_FIELD_NAME,
  ABANDONED_IMAGE_TTL_HOURS,
  STALE_UPLOADING_TTL_MINUTES,
  UNCERTAIN_RECONCILE_GRACE_MINUTES,
  MAX_DELETE_ATTEMPTS,
  MAX_UNATTACHED_IMAGES_PER_SELLER,
  DAILY_UPLOAD_COUNT_LIMIT,
  DAILY_UPLOAD_BYTE_BUDGET,
  MAX_CONCURRENT_UPLOADS,
  MAX_UPLOAD_QUEUE,
  UPLOAD_QUEUE_TIMEOUT_MS,
  CLOUDINARY_UPLOAD_TIMEOUT_MS,
  CLOUDINARY_DESTROY_TIMEOUT_MS,
  CLOUDINARY_LOOKUP_TIMEOUT_MS,
  MEDIA_QUOTA_ADVISORY_LOCK_KEY,
  IMAGE_DELIVERY_PROFILES,
};
