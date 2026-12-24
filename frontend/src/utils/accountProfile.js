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
