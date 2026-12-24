const ADDRESS_LABEL_TYPES = Object.freeze(['HOME', 'WORK', 'OTHER']);

const ADDRESS_LABEL_DISPLAY = Object.freeze({
  HOME: 'Home',
  WORK: 'Work',
  OTHER: 'Other',
});

const MAX_SAVED_ADDRESSES_PER_USER = 10;
const MAX_CUSTOM_LABEL_LENGTH = 40;

const PRIVATE_NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  Expires: '0',
  Vary: 'Authorization',
});

module.exports = {
  ADDRESS_LABEL_TYPES,
  ADDRESS_LABEL_DISPLAY,
  MAX_SAVED_ADDRESSES_PER_USER,
  MAX_CUSTOM_LABEL_LENGTH,
  PRIVATE_NO_STORE_HEADERS,
};
