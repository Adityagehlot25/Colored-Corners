export const MAX_PROFILE_NAME_LENGTH = 255;

function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

function normalizeOptionalText(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

export function extractProfileNames(user) {
  const firstName = normalizeOptionalText(user?.firstName);
  const lastName = normalizeOptionalText(user?.lastName);
  return {
    firstName: firstName || null,
    lastName: lastName || null,
  };
}

export function validateProfileNameField(rawValue, fieldLabel) {
  if (rawValue === null || rawValue === undefined) {
    return { ok: true, value: null };
  }
  if (typeof rawValue !== 'string') {
    return { ok: false, message: `${fieldLabel} must be text.` };
  }
  if (hasControlCharacters(rawValue)) {
    return { ok: false, message: `${fieldLabel} contains invalid control characters.` };
  }
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (Array.from(trimmed).length > MAX_PROFILE_NAME_LENGTH) {
    return {
      ok: false,
      message: `${fieldLabel} cannot exceed ${MAX_PROFILE_NAME_LENGTH} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

export function buildProfileNamePatch({ originalUser, firstNameInput, lastNameInput }) {
  const firstCheck = validateProfileNameField(firstNameInput, 'First name');
  const lastCheck = validateProfileNameField(lastNameInput, 'Last name');

  const errors = {};
  if (!firstCheck.ok) errors.firstName = firstCheck.message;
  if (!lastCheck.ok) errors.lastName = lastCheck.message;

  if (Object.keys(errors).length > 0) {
    return { ok: false, changed: false, payload: {}, errors };
  }

  const original = extractProfileNames(originalUser);
  const payload = {};
  if (firstCheck.value !== original.firstName) {
    payload.firstName = firstCheck.value;
  }
  if (lastCheck.value !== original.lastName) {
    payload.lastName = lastCheck.value;
  }

  return {
    ok: true,
    changed: Object.keys(payload).length > 0,
    payload,
    errors: {},
  };
}

export function buildCustomerDisplayName(user) {
  const { firstName, lastName } = extractProfileNames(user);
  if (firstName && lastName) {
    return `${firstName} ${lastName}`;
  }
  if (firstName) {
    return firstName;
  }
  if (lastName) {
    return lastName;
  }
  const email = normalizeOptionalText(user?.email);
  return email || 'Account Holder';
}

export function getCustomerInitials(user) {
  const { firstName, lastName } = extractProfileNames(user);
  if (firstName && lastName) {
    return `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase();
  }
  if (firstName) {
    return firstName.charAt(0).toUpperCase();
  }
  if (lastName) {
    return lastName.charAt(0).toUpperCase();
  }
  const email = normalizeOptionalText(user?.email);
  if (email) {
    return email.charAt(0).toUpperCase();
  }
  return 'A';
}

export function formatEmailStatusPresentation(emailStatus) {
  if (emailStatus === 'VERIFIED') {
    return {
      label: 'Verified',
      tone: 'verified',
      description: 'Your email address is verified.',
    };
  }
  if (emailStatus === 'UNVERIFIED') {
    return {
      label: 'Unverified',
      tone: 'unverified',
      description: 'Email verification is pending.',
    };
  }
  return {
    label: 'Status Unavailable',
    tone: 'neutral',
    description: '',
  };
}

export function formatAccountRoleLabel(role, isApprovedSeller) {
  if (role === 'ADMIN') {
    return 'Administrator';
  }
  if (role === 'SELLER') {
    return isApprovedSeller === true ? 'Approved Seller' : 'Seller (Approval Pending)';
  }
  if (role === 'CUSTOMER') {
    return 'Customer';
  }
  return 'Customer';
}

/**
 * Mirrors backend `requireInternalSeller` authorization policy:
 * requires VERIFIED email status and either ADMIN role or SELLER with isApprovedSeller === true.
 * Backend remains authoritative on all protected endpoints.
 */
export function canAccessSellerHub(user) {
  if (!user || typeof user !== 'object') {
    return false;
  }
  if (user.emailStatus !== 'VERIFIED') {
    return false;
  }
  if (user.role === 'ADMIN') {
    return true;
  }
  return user.role === 'SELLER' && user.isApprovedSeller === true;
}

export function shouldApplyAccountResponse({
  requestSeq,
  latestSeq,
  requestEpoch,
  currentEpoch,
  requestToken,
  currentToken,
  isMounted = true,
}) {
  if (!isMounted) return false;
  if (requestEpoch !== currentEpoch) return false;
  if (requestSeq !== latestSeq) return false;
  if (!requestToken || !currentToken || requestToken !== currentToken) return false;
  return true;
}
