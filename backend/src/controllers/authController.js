const crypto = require('crypto');
const oauthService = require('../services/oauthService');
const {
  generateToken,
  isSessionVersionValid,
  isDatabaseUnavailableError,
  isValidNonNegativeSafeInt,
} = require('../utils/jwt');
const { sequelize, User } = require('../models');
const cartService = require('../services/cartService');
const sendEmail = require('../utils/sendEmail');
const {
  hasUsablePasswordHash,
  validateProfileNamePatch,
  validateChangePasswordPayload,
  validateResetPasswordPayload,
  isValidResetTokenFormat,
} = require('../validators/accountValidator');
const {
  MAX_PASSWORD_UTF8_BYTES,
  validateNewPasswordPolicy,
} = require('../validators/passwordPolicy');

const DEFAULT_EMAIL_TIMEOUT_MS = 8000;
const GENERIC_RESET_MESSAGE =
  'If an eligible account with that email exists, a password reset link has been sent.';
const PRIVATE_NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  Expires: '0',
  Vary: 'Authorization',
});

function normalizeOptionalProfileText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function serializeAuthenticatedUser(user) {
  return {
    id: user.id,
    firstName: normalizeOptionalProfileText(user.firstName),
    lastName: normalizeOptionalProfileText(user.lastName),
    email: user.email,
    role: user.role,
    emailStatus: user.emailStatus,
    isApprovedSeller: Boolean(user.isApprovedSeller),
    canChangePassword: hasUsablePasswordHash(user),
  };
}

function getEmailSendTimeoutMs() {
  const parsed = Number(process.env.EMAIL_SEND_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_EMAIL_TIMEOUT_MS;
}

async function sendEmailWithTimeout(options) {
  const timeoutMs = getEmailSendTimeoutMs();
  let timeoutId;
  try {
    await Promise.race([
      sendEmail(options),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          const timeoutError = new Error('Email delivery timed out.');
          timeoutError.code = 'ETIMEDOUT';
          reject(timeoutError);
        }, timeoutMs);
        if (typeof timeoutId.unref === 'function') {
          timeoutId.unref();
        }
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function safeRollback(transaction) {
  if (transaction && !transaction.finished) {
    try {
      await transaction.rollback();
    } catch {
      // Ignore rollback errors after failed transactions
    }
  }
}

exports.googleCallback = async (req, res) => {
  try {
    const { code } = req.query;

    if (!code) {
      return res.status(400).send('Authorization code missing from IdP.');
    }

    const user = await oauthService.handleGoogleCallback(code);
    const internalToken = generateToken(user);

    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    return res.redirect(`${frontendUrl}/oauth-success?token=${internalToken}`);
  } catch (error) {
    console.error('OAuth Error:', error?.name || 'Error');
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    return res.redirect(`${frontendUrl}/signin?error=oauth_failed`);
  }
};

exports.register = async (req, res) => {
  try {
    const { email, password, firstName, lastName, role } = req.body || {};

    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: 'A valid email address is required.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const passwordCheck = validateNewPasswordPolicy(password, { email: normalizedEmail });
    if (!passwordCheck.ok) {
      return res.status(400).json({
        message: passwordCheck.message,
        code: passwordCheck.code,
      });
    }

    // Internal-only seller policy: public registration only creates CUSTOMER accounts.
    if (role !== undefined && role !== null && role !== 'CUSTOMER') {
      return res.status(403).json({
        message:
          'Self-assignment of privileged roles is not permitted. Public registration only creates customer accounts.',
      });
    }

    const existingUser = await User.findOne({ where: { email: normalizedEmail } });
    if (existingUser) {
      return res.status(409).json({ message: 'Email is already registered.' });
    }

    // 1. Generate a random verification token
    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    // 2. Create the user strictly as CUSTOMER with isApprovedSeller: false
    const user = await User.create({
      email: normalizedEmail,
      passwordHash: password,
      firstName: typeof firstName === 'string' ? firstName.trim() : null,
      lastName: typeof lastName === 'string' ? lastName.trim() : null,
      role: 'CUSTOMER',
      isApprovedSeller: false,
      authProvider: 'local',
      emailStatus: 'UNVERIFIED',
      verificationToken: hashedToken,
      verificationTokenExpires: Date.now() + 24 * 60 * 60 * 1000,
    });

    // 3. Attempt Verification Email Delivery (bounded timeout; never blocks account persistence)
    const verificationUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/verify/${rawToken}`;
    const message = `Welcome to Coloured Corners! \n\nPlease verify your email by clicking this link: \n${verificationUrl}`;

    let verificationEmailSent = false;
    try {
      await sendEmailWithTimeout({
        email: user.email,
        subject: 'Verify your Coloured Corners Account',
        message,
      });
      verificationEmailSent = true;
      if (process.env.NODE_ENV !== 'production') {
        console.log('Verification email prepared and handed off to mail transport.');
      }
    } catch (err) {
      console.error('Verification email delivery failed:', err?.code || err?.name || 'UnknownError');
    }

    return res.status(201).json({
      message: verificationEmailSent
        ? 'Registration successful! Please check your email to verify your account before logging in.'
        : 'Account created successfully, but we could not send your verification email right now. Please try resending it.',
      verificationEmailSent,
      token: generateToken(user),
    });
  } catch (error) {
    if (error && error.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ message: 'Email is already registered.' });
    }
    console.error('Registration Error:', error?.name || 'Error');
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password, guestId } = req.body || {};

    if (
      !email ||
      typeof email !== 'string' ||
      !email.trim() ||
      typeof password !== 'string' ||
      password.length === 0
    ) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const user = await User.findOne({ where: { email: email.toLowerCase().trim() } });
    if (!user) return res.status(401).json({ message: 'Invalid email or password.' });

    if (user.authProvider !== 'local' && !hasUsablePasswordHash(user)) {
      return res.status(400).json({ message: `Please login using your ${user.authProvider} account.` });
    }

    if (user.emailStatus !== 'VERIFIED') {
      return res.status(403).json({ message: 'Please verify your email address before logging in.' });
    }

    // Never enforce the new minimum length on login; guard only against bcrypt >72-byte truncation
    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const isValid = await user.isValidPassword(password);
    if (!isValid) return res.status(401).json({ message: 'Invalid email or password.' });

    if (user.isSuspended) {
      return res.status(403).json({
        message: 'Your account has been suspended by an Administrator. Contact support.',
      });
    }

    let cartMerge = { merged: false, expired: false, adjustments: [] };
    if (guestId && cartService.isValidGuestId(guestId)) {
      cartMerge = await cartService.mergeGuestCart({ userId: user.id, guestId });
    }

    const token = generateToken(user);

    return res.status(200).json({
      message: 'Login successful',
      token,
      cartMerge,
      user: {
        id: user.id,
        firstName: user.firstName,
        role: user.role,
        isApprovedSeller: Boolean(user.isApprovedSeller),
      },
    });
  } catch (error) {
    console.error('Login Error:', error?.name || 'Error');
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.params;
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    const user = await User.findOne({
      where: { verificationToken: hashedToken },
    });

    if (!user || user.verificationTokenExpires < Date.now()) {
      return res.status(400).json({ message: 'Token is invalid or has expired.' });
    }

    user.emailStatus = 'VERIFIED';
    user.verificationToken = null;
    user.verificationTokenExpires = null;
    await user.save();

    return res.status(200).json({ message: 'Email verified successfully! You can now log in.' });
  } catch (error) {
    console.error('Verification Error:', error?.name || 'Error');
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.resendVerification = async (req, res) => {
  try {
    const { email } = req.body || {};

    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: 'Email is required to resend verification.' });
    }

    const user = await User.findOne({ where: { email: email.toLowerCase().trim() } });

    if (!user) return res.status(404).json({ message: 'User not found.' });
    if (user.emailStatus === 'VERIFIED') {
      return res.status(400).json({ message: 'This account is already verified. Please log in.' });
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    user.verificationToken = hashedToken;
    user.verificationTokenExpires = Date.now() + 24 * 60 * 60 * 1000;
    await user.save();

    const verificationUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/verify/${rawToken}`;
    const message = `Welcome to Coloured Corners! \n\nPlease verify your email by clicking this link: \n${verificationUrl}`;

    try {
      await sendEmailWithTimeout({
        email: user.email,
        subject: 'Verify your Coloured Corners Account (Resend)',
        message,
      });
    } catch (err) {
      console.error('Resend verification email failed:', err?.code || err?.name || 'UnknownError');
      return res.status(500).json({
        message: 'We could not send the verification email right now. Please try again later.',
        verificationEmailSent: false,
      });
    }

    return res.status(200).json({
      message: 'Verification email resent successfully! Check your inbox.',
      verificationEmailSent: true,
    });
  } catch (error) {
    console.error('Resend Verification Error:', error?.name || 'Error');
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body || {};

    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: 'Please provide an email address.' });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

    // Issue reset token in a short locked transaction; keep email delivery outside DB locks
    let targetUserId = null;
    let targetUserEmail = null;
    const transaction = await sequelize.transaction();
    try {
      const user = await User.findOne({
        where: { email: normalizedEmail },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!user || !hasUsablePasswordHash(user)) {
        await transaction.rollback();
        return res.status(200).json({ message: GENERIC_RESET_MESSAGE });
      }

      user.resetPasswordToken = hashedToken;
      user.resetPasswordExpires = expiresAt;
      await user.save({ transaction });
      targetUserId = user.id;
      targetUserEmail = user.email;
      await transaction.commit();
    } catch (txError) {
      await safeRollback(transaction);
      throw txError;
    }

    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password/${rawToken}`;
    const message = `You are receiving this email because you requested a password reset.\n\nClick below to set a new password:\n${resetUrl}`;

    try {
      await sendEmailWithTimeout({
        email: targetUserEmail,
        subject: 'Password Reset Request - Coloured Corners',
        message,
      });
    } catch (err) {
      console.error('Password reset email delivery failed:', err?.code || err?.name || 'UnknownError');
      // Conditional cleanup prevents delayed failures from clearing a newer concurrent reset token
      try {
        await User.update(
          { resetPasswordToken: null, resetPasswordExpires: null },
          {
            where: {
              id: targetUserId,
              resetPasswordToken: hashedToken,
            },
          }
        );
      } catch (cleanupErr) {
        console.error('Password reset cleanup failed:', cleanupErr?.name || 'Error');
      }
      return res.status(200).json({ message: GENERIC_RESET_MESSAGE });
    }

    return res.status(200).json({ message: GENERIC_RESET_MESSAGE });
  } catch (error) {
    console.error('Forgot Password Error:', error?.name || 'Error');
    return res.status(isDatabaseUnavailableError(error) ? 503 : 500).json({
      message: isDatabaseUnavailableError(error)
        ? 'Service is temporarily unavailable. Please try again.'
        : 'Internal server error.',
    });
  }
};

exports.resetPassword = async (req, res) => {
  const { token } = req.params;
  if (!isValidResetTokenFormat(token)) {
    return res.status(400).json({ message: 'Password reset token is invalid or has expired.' });
  }

  const bodyCheck = validateResetPasswordPayload(req.body);
  if (!bodyCheck.ok) {
    return res.status(400).json({ message: bodyCheck.message });
  }

  const { newPassword } = bodyCheck.value;
  const preliminaryPolicyCheck = validateNewPasswordPolicy(newPassword);
  if (!preliminaryPolicyCheck.ok) {
    return res.status(400).json({
      message: preliminaryPolicyCheck.message,
      code: preliminaryPolicyCheck.code,
    });
  }

  const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
  let transaction;
  try {
    transaction = await sequelize.transaction();
    const user = await User.findOne({
      where: { resetPasswordToken: hashedToken },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (
      !user ||
      !user.resetPasswordExpires ||
      new Date(user.resetPasswordExpires).getTime() <= Date.now()
    ) {
      await safeRollback(transaction);
      return res.status(400).json({ message: 'Password reset token is invalid or has expired.' });
    }

    // Google-only accounts cannot create a password via reset, even with a previously issued link
    if (!hasUsablePasswordHash(user)) {
      await safeRollback(transaction);
      return res.status(400).json({ message: 'Password reset token is invalid or has expired.' });
    }

    const emailPolicyCheck = validateNewPasswordPolicy(newPassword, { email: user.email });
    if (!emailPolicyCheck.ok) {
      await safeRollback(transaction);
      return res.status(400).json({
        message: emailPolicyCheck.message,
        code: emailPolicyCheck.code,
      });
    }

    if (!isValidNonNegativeSafeInt(user.sessionVersion)) {
      await safeRollback(transaction);
      console.error('Reset Password Session State Error: invalid user sessionVersion.');
      return res.status(500).json({ message: 'Internal server error.' });
    }

    user.passwordHash = newPassword; // Hashed once via User beforeUpdate hook
    user.resetPasswordToken = null;
    user.resetPasswordExpires = null;
    user.sessionVersion = user.sessionVersion + 1;
    await user.save({ transaction });
    await transaction.commit();

    res.set(PRIVATE_NO_STORE_HEADERS);
    return res.status(200).json({
      message: 'Password has been reset successfully! You can now log in.',
    });
  } catch (error) {
    await safeRollback(transaction);
    const unavailable = isDatabaseUnavailableError(error);
    console.error('Reset Password Error:', error?.name || 'Error');
    return res.status(unavailable ? 503 : 500).json({
      message: unavailable
        ? 'Password reset is temporarily unavailable. Please try again.'
        : 'Internal server error.',
    });
  }
};

exports.changePassword = async (req, res) => {
  if (!req.user || !req.auth) {
    return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
  }

  const bodyCheck = validateChangePasswordPayload(req.body);
  if (!bodyCheck.ok) {
    return res.status(400).json({ message: bodyCheck.message });
  }

  if (!hasUsablePasswordHash(req.user)) {
    return res.status(403).json({
      message: 'Password change is not available for Google-only accounts. Please continue signing in with Google.',
      code: 'PASSWORD_CHANGE_NOT_AVAILABLE',
    });
  }

  const { currentPassword, newPassword } = bodyCheck.value;
  const policyCheck = validateNewPasswordPolicy(newPassword, { email: req.user.email });
  if (!policyCheck.ok) {
    return res.status(400).json({
      message: policyCheck.message,
      code: policyCheck.code,
    });
  }

  let transaction;
  try {
    transaction = await sequelize.transaction();
    const user = await User.findByPk(req.user.id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!user) {
      await safeRollback(transaction);
      return res.status(401).json({ message: 'The user belonging to this token no longer exists.' });
    }

    const versionCheck = isSessionVersionValid(
      req.auth.tokenSessionVersion,
      user.sessionVersion
    );
    if (versionCheck.invalidDbState) {
      await safeRollback(transaction);
      console.error('Change Password Session State Error: invalid user sessionVersion.');
      return res.status(500).json({ message: 'Internal server error.' });
    }
    if (!versionCheck.valid || user.sessionVersion !== req.auth.sessionVersion) {
      await safeRollback(transaction);
      return res.status(401).json({ message: 'Your session is no longer valid. Please sign in again.' });
    }

    if (user.isSuspended) {
      await safeRollback(transaction);
      return res.status(403).json({
        message: 'Your account has been suspended by an Administrator.',
      });
    }

    if (!hasUsablePasswordHash(user)) {
      await safeRollback(transaction);
      return res.status(403).json({
        message: 'Password change is not available for Google-only accounts. Please continue signing in with Google.',
        code: 'PASSWORD_CHANGE_NOT_AVAILABLE',
      });
    }

    if (Buffer.byteLength(currentPassword, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      await safeRollback(transaction);
      return res.status(400).json({
        message: 'Current password is incorrect.',
        code: 'INVALID_CURRENT_PASSWORD',
      });
    }

    const currentPasswordValid = await user.isValidPassword(currentPassword);
    if (!currentPasswordValid) {
      await safeRollback(transaction);
      return res.status(400).json({
        message: 'Current password is incorrect.',
        code: 'INVALID_CURRENT_PASSWORD',
      });
    }

    if (newPassword === currentPassword) {
      await safeRollback(transaction);
      return res.status(400).json({
        message: 'New password must be different from your current password.',
        code: 'PASSWORD_UNCHANGED',
      });
    }

    user.passwordHash = newPassword; // Hashed once via User beforeUpdate hook
    user.resetPasswordToken = null;
    user.resetPasswordExpires = null;
    user.sessionVersion = user.sessionVersion + 1;
    await user.save({ transaction });
    await transaction.commit();

    res.set(PRIVATE_NO_STORE_HEADERS);
    return res.status(200).json({
      message: 'Password updated successfully. Please sign in again with your new password.',
    });
  } catch (error) {
    await safeRollback(transaction);
    const unavailable = isDatabaseUnavailableError(error);
    console.error('Change Password Error:', error?.name || 'Error');
    return res.status(unavailable ? 503 : 500).json({
      message: unavailable
        ? 'Password change is temporarily unavailable. Please try again.'
        : 'Internal server error.',
    });
  }
};

exports.updateRole = async (req, res) => {
  try {
    const { role } = req.body || {};

    const user = await User.findByPk(req.user.id);
    if (!user) return res.status(404).json({ message: 'User not found.' });

    // Never permit privilege escalation or admin role mutation through self-service endpoint
    if (role !== 'CUSTOMER' || user.role === 'ADMIN') {
      return res.status(403).json({
        message: 'Self-service role elevation is disabled. Internal seller access must be provisioned by an administrator.',
      });
    }

    if (user.role !== 'CUSTOMER' || user.isApprovedSeller) {
      user.role = 'CUSTOMER';
      user.isApprovedSeller = false;
      user.sellerApprovedAt = null;
      user.sellerApprovedBy = null;
      await user.save();
    }

    return res.status(200).json({ message: 'Role confirmed as CUSTOMER.', role: user.role });
  } catch (error) {
    console.error('Update Role Error:', error?.name || 'Error');
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.getMe = async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
    }

    res.set(PRIVATE_NO_STORE_HEADERS);

    return res.status(200).json({
      user: serializeAuthenticatedUser(req.user),
    });
  } catch (error) {
    console.error('Get Current User Error:', error?.name || 'Error');
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.updateMe = async (req, res) => {
  if (!req.user || !req.auth) {
    return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
  }

  const validation = validateProfileNamePatch(req.body);
  if (!validation.ok) {
    return res.status(400).json({ message: validation.message });
  }

  const updates = validation.value;
  const fieldsToUpdate = Object.keys(updates);

  let transaction;
  try {
    transaction = await sequelize.transaction();
    const user = await User.findByPk(req.user.id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!user) {
      await safeRollback(transaction);
      return res.status(401).json({ message: 'The user belonging to this token no longer exists.' });
    }

    const versionCheck = isSessionVersionValid(
      req.auth.tokenSessionVersion,
      user.sessionVersion
    );
    if (versionCheck.invalidDbState) {
      await safeRollback(transaction);
      console.error('Update Profile Session State Error: invalid user sessionVersion.');
      return res.status(500).json({ message: 'Internal server error.' });
    }
    if (!versionCheck.valid || user.sessionVersion !== req.auth.sessionVersion) {
      await safeRollback(transaction);
      return res.status(401).json({ message: 'Your session is no longer valid. Please sign in again.' });
    }

    if (user.isSuspended) {
      await safeRollback(transaction);
      return res.status(403).json({
        message: 'Your account has been suspended by an Administrator.',
      });
    }

    await user.update(updates, {
      fields: fieldsToUpdate,
      transaction,
    });
    await transaction.commit();

    res.set(PRIVATE_NO_STORE_HEADERS);
    return res.status(200).json({
      user: serializeAuthenticatedUser(user),
    });
  } catch (error) {
    await safeRollback(transaction);
    const unavailable = isDatabaseUnavailableError(error);
    console.error('Update Profile Error:', error?.name || 'Error');
    return res.status(unavailable ? 503 : 500).json({
      message: unavailable
        ? 'Account updates are temporarily unavailable. Please try again.'
        : 'Internal server error.',
    });
  }
};

exports.serializeAuthenticatedUser = serializeAuthenticatedUser;
