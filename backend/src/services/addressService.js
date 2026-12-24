const { Op } = require('sequelize');
const { sequelize, User, SavedAddress } = require('../models');
const {
  ADDRESS_LABEL_DISPLAY,
  MAX_SAVED_ADDRESSES_PER_USER,
} = require('../constants/addressConstants');
const { isValidUuid } = require('../validators/productValidator');
const {
  validateCreateAddressPayload,
  validateUpdateAddressPayload,
  validateCustomLabel,
  validateExpectedVersion,
} = require('../validators/addressValidator');
const { AppError } = require('../utils/appError');
const { isSessionVersionValid } = require('../utils/jwt');

const SHIPPING_FIELDS = Object.freeze([
  'recipientName',
  'phone',
  'flat',
  'building',
  'line2',
  'pin',
  'city',
  'state',
  'country',
]);

function serializeSavedAddress(record) {
  const plain = typeof record.get === 'function' ? record.get({ plain: true }) : record;
  const customLabel =
    plain.labelType === 'OTHER' &&
    typeof plain.customLabel === 'string' &&
    plain.customLabel.trim().length > 0
      ? plain.customLabel.trim()
      : null;

  return {
    id: plain.id,
    labelType: plain.labelType,
    customLabel,
    displayLabel: customLabel || ADDRESS_LABEL_DISPLAY[plain.labelType] || 'Other',
    isDefault: Boolean(plain.isDefault),
    version: Number(plain.version || 1),
    shippingAddress: {
      recipientName: plain.recipientName,
      phone: String(plain.phone),
      flat: plain.flat,
      building: plain.building,
      line2: plain.line2 || '',
      pin: String(plain.pin),
      city: plain.city,
      state: plain.state,
      country: plain.country || 'India',
    },
    createdAt: plain.createdAt,
    updatedAt: plain.updatedAt,
  };
}

async function listUserAddressesQuery(userId, { transaction } = {}) {
  const rows = await SavedAddress.findAll({
    where: { userId },
    order: [
      ['isDefault', 'DESC'],
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
    transaction,
  });
  return rows.map(serializeSavedAddress);
}

/**
 * Locks the owner `users` row first (serializing all address-book writes per owner,
 * even when the user currently has zero saved addresses) and re-checks account and
 * session-version eligibility inside the transaction.
 */
async function lockEligibleOwner({ userId, tokenSessionVersion, transaction }) {
  const owner = await User.findByPk(userId, {
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!owner) {
    throw new AppError(401, 'The user belonging to this token no longer exists.');
  }

  const versionCheck = isSessionVersionValid(tokenSessionVersion, owner.sessionVersion);
  if (versionCheck.invalidDbState) {
    throw new AppError(500, 'Internal server error.');
  }
  if (!versionCheck.valid) {
    throw new AppError(401, 'Your session is no longer valid. Please sign in again.');
  }

  if (owner.isSuspended) {
    throw new AppError(403, 'Your account has been suspended by an Administrator.');
  }

  return owner;
}

function createNotFoundError() {
  return new AppError(404, 'Saved address not found.');
}

function createStaleAddressError(currentRecord, message) {
  const err = new AppError(409, message);
  err.extra = {
    code: 'ADDRESS_STALE',
    address: serializeSavedAddress(currentRecord),
  };
  return err;
}

async function listAddresses({ userId }) {
  const addresses = await listUserAddressesQuery(userId);
  return {
    addresses,
    maxAddresses: MAX_SAVED_ADDRESSES_PER_USER,
  };
}

async function createAddress({ userId, tokenSessionVersion, rawBody }) {
  const validation = validateCreateAddressPayload(rawBody);
  if (!validation.ok) {
    throw new AppError(validation.status, validation.message);
  }
  const { labelType, customLabel, isDefault, shippingAddress } = validation.value;

  return sequelize.transaction(async (transaction) => {
    await lockEligibleOwner({ userId, tokenSessionVersion, transaction });

    const existing = await SavedAddress.findAll({
      where: { userId },
      attributes: ['id', 'isDefault'],
      order: [['id', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (existing.length >= MAX_SAVED_ADDRESSES_PER_USER) {
      const limitErr = new AppError(
        409,
        `You can save up to ${MAX_SAVED_ADDRESSES_PER_USER} addresses. Delete an existing address to add a new one.`
      );
      limitErr.extra = {
        code: 'ADDRESS_LIMIT_REACHED',
        maxAddresses: MAX_SAVED_ADDRESSES_PER_USER,
      };
      throw limitErr;
    }

    const shouldBeDefault = existing.length === 0 || isDefault === true;
    if (shouldBeDefault && existing.some((row) => row.isDefault)) {
      await SavedAddress.update(
        { isDefault: false },
        {
          where: { userId, isDefault: true },
          transaction,
        }
      );
    }

    const created = await SavedAddress.create(
      {
        userId,
        labelType,
        customLabel: labelType === 'OTHER' ? customLabel : null,
        recipientName: shippingAddress.recipientName,
        phone: shippingAddress.phone,
        flat: shippingAddress.flat,
        building: shippingAddress.building,
        line2: shippingAddress.line2 || '',
        pin: shippingAddress.pin,
        city: shippingAddress.city,
        state: shippingAddress.state,
        country: 'India',
        isDefault: shouldBeDefault,
        version: 1,
      },
      { transaction }
    );

    const addresses = await listUserAddressesQuery(userId, { transaction });
    return {
      address: serializeSavedAddress(created),
      addresses,
      maxAddresses: MAX_SAVED_ADDRESSES_PER_USER,
    };
  });
}

async function updateAddress({ userId, tokenSessionVersion, addressId, rawBody }) {
  if (!isValidUuid(addressId)) {
    throw createNotFoundError();
  }

  const validation = validateUpdateAddressPayload(rawBody);
  if (!validation.ok) {
    throw new AppError(validation.status, validation.message);
  }
  const input = validation.value;

  return sequelize.transaction(async (transaction) => {
    await lockEligibleOwner({ userId, tokenSessionVersion, transaction });

    const address = await SavedAddress.findOne({
      where: { id: addressId, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!address) {
      throw createNotFoundError();
    }

    if (input.expectedVersion !== undefined && address.version !== input.expectedVersion) {
      throw createStaleAddressError(
        address,
        'This saved address was updated in another tab or session. Please review the latest details before saving again.'
      );
    }

    const nextLabelType = input.hasLabelType ? input.labelType : address.labelType;
    let nextCustomLabel = address.customLabel;

    if (input.hasCustomLabel) {
      const check = validateCustomLabel(input.customLabel, nextLabelType);
      if (!check.ok) {
        throw new AppError(check.status, check.message);
      }
      nextCustomLabel = nextLabelType === 'OTHER' ? check.value : null;
    } else if (nextLabelType !== 'OTHER') {
      nextCustomLabel = null;
    }

    let contentChanged =
      nextLabelType !== address.labelType ||
      (nextCustomLabel ?? null) !== (address.customLabel ?? null);

    address.labelType = nextLabelType;
    address.customLabel = nextCustomLabel;

    if (input.hasShippingAddress) {
      for (const field of SHIPPING_FIELDS) {
        const nextVal = field === 'country' ? 'India' : input.shippingAddress[field] ?? '';
        if (String(address[field] ?? '') !== String(nextVal)) {
          contentChanged = true;
          address[field] = nextVal;
        }
      }
    }

    if (contentChanged) {
      address.version = Number(address.version || 1) + 1;
    }

    if (input.hasIsDefault && input.isDefault === true && !address.isDefault) {
      await SavedAddress.update(
        { isDefault: false },
        {
          where: {
            userId,
            isDefault: true,
            id: { [Op.ne]: address.id },
          },
          transaction,
        }
      );
      address.isDefault = true;
    }

    await address.save({ transaction });

    const addresses = await listUserAddressesQuery(userId, { transaction });
    return {
      address: serializeSavedAddress(address),
      addresses,
      maxAddresses: MAX_SAVED_ADDRESSES_PER_USER,
    };
  });
}

async function setDefaultAddress({ userId, tokenSessionVersion, addressId }) {
  if (!isValidUuid(addressId)) {
    throw createNotFoundError();
  }

  return sequelize.transaction(async (transaction) => {
    await lockEligibleOwner({ userId, tokenSessionVersion, transaction });

    const address = await SavedAddress.findOne({
      where: { id: addressId, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!address) {
      throw createNotFoundError();
    }

    if (!address.isDefault) {
      await SavedAddress.update(
        { isDefault: false },
        {
          where: {
            userId,
            isDefault: true,
            id: { [Op.ne]: address.id },
          },
          transaction,
        }
      );
      address.isDefault = true;
      await address.save({ transaction });
    }

    const addresses = await listUserAddressesQuery(userId, { transaction });
    return {
      address: serializeSavedAddress(address),
      addresses,
      maxAddresses: MAX_SAVED_ADDRESSES_PER_USER,
    };
  });
}

async function deleteAddress({ userId, tokenSessionVersion, addressId, expectedVersionRaw }) {
  if (!isValidUuid(addressId)) {
    throw createNotFoundError();
  }

  const versionCheck = validateExpectedVersion(expectedVersionRaw, { allowStringDigits: true });
  if (!versionCheck.ok) {
    throw new AppError(versionCheck.status, versionCheck.message);
  }

  return sequelize.transaction(async (transaction) => {
    await lockEligibleOwner({ userId, tokenSessionVersion, transaction });

    const address = await SavedAddress.findOne({
      where: { id: addressId, userId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!address) {
      throw createNotFoundError();
    }

    if (versionCheck.provided && address.version !== versionCheck.value) {
      throw createStaleAddressError(
        address,
        'This saved address was updated in another tab or session. Please review it before deleting.'
      );
    }

    const wasDefault = Boolean(address.isDefault);
    await address.destroy({ transaction });

    let promotedDefaultId = null;
    if (wasDefault) {
      const replacement = await SavedAddress.findOne({
        where: { userId },
        order: [
          ['createdAt', 'DESC'],
          ['id', 'DESC'],
        ],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (replacement) {
        replacement.isDefault = true;
        await replacement.save({ transaction });
        promotedDefaultId = replacement.id;
      }
    }

    const addresses = await listUserAddressesQuery(userId, { transaction });
    return {
      deletedId: addressId,
      promotedDefaultId,
      addresses,
      maxAddresses: MAX_SAVED_ADDRESSES_PER_USER,
    };
  });
}

module.exports = {
  serializeSavedAddress,
  listAddresses,
  createAddress,
  updateAddress,
  setDefaultAddress,
  deleteAddress,
};
