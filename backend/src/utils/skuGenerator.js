const crypto = require('crypto');
const {
  CATEGORY_SKU_PREFIX,
  PARENT_SKU_PREFIX,
  MAX_SKU_LENGTH,
} = require('../constants/productConstants');

const SKU_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomSkuCode(length) {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += SKU_ALPHABET[crypto.randomInt(0, SKU_ALPHABET.length)];
  }
  return out;
}

function getCategoryPrefix(category) {
  return CATEGORY_SKU_PREFIX[category] || 'CC';
}

function generateParentReferenceSku(category) {
  const prefix = getCategoryPrefix(category);
  return `${PARENT_SKU_PREFIX}${prefix}-${randomSkuCode(8)}`;
}

function generateBaseVariantCode(category) {
  const prefix = getCategoryPrefix(category);
  return `${prefix}-${randomSkuCode(6)}`;
}

function extractBaseCodeFromParentSku(parentSku, category) {
  if (typeof parentSku === 'string' && parentSku.startsWith(PARENT_SKU_PREFIX)) {
    const stripped = parentSku.slice(PARENT_SKU_PREFIX.length);
    const parts = stripped.split('-');
    if (parts.length >= 2 && parts[0] && parts[1]) {
      return `${parts[0]}-${parts[1].slice(0, 6)}`;
    }
  }
  return generateBaseVariantCode(category);
}

function abbreviateAttributeValue(value) {
  const cleaned = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toUpperCase();
  if (!cleaned) return 'VAL';
  return cleaned.slice(0, 3);
}

function generateVariantSku({ baseCode, attributes = {}, usedSkus = new Set() }) {
  const sortedKeys = Object.keys(attributes).sort();
  let candidate = baseCode;

  if (sortedKeys.length > 0) {
    const attrSegments = sortedKeys.map((k) => abbreviateAttributeValue(attributes[k]));
    candidate = `${baseCode}-${attrSegments.join('-')}`;
  }

  if (candidate.length > MAX_SKU_LENGTH) {
    candidate = candidate.slice(0, MAX_SKU_LENGTH);
  }

  if (!usedSkus.has(candidate)) {
    usedSkus.add(candidate);
    return candidate;
  }

  // Disambiguate colliding attribute abbreviations within the same product/batch
  let counter = 2;
  while (counter < 1000) {
    const suffix = `-${counter}`;
    const trimmedBase = candidate.slice(0, MAX_SKU_LENGTH - suffix.length);
    const nextCandidate = `${trimmedBase}${suffix}`;
    if (!usedSkus.has(nextCandidate)) {
      usedSkus.add(nextCandidate);
      return nextCandidate;
    }
    counter += 1;
  }

  const fallback = `${baseCode}-${randomSkuCode(4)}`.slice(0, MAX_SKU_LENGTH);
  usedSkus.add(fallback);
  return fallback;
}

module.exports = {
  generateParentReferenceSku,
  generateBaseVariantCode,
  extractBaseCodeFromParentSku,
  abbreviateAttributeValue,
  generateVariantSku,
};
