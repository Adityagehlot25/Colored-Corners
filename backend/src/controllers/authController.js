const oauthService = require('../services/oauthService');
const { generateToken } = require('../utils/jwt');
const { User } = require('../models');
const cartService = require('../services/cartService');
const crypto = require('crypto');
const sendEmail = require('../utils/sendEmail');

const DEFAULT_EMAIL_TIMEOUT_MS = 8000;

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

exports.googleCallback = async (req, res) => {
  try {
    const { code } = req.query;

    if (!code) {
      return res.status(400).send('Authorization code missing from IdP.');
    }

    const user = await oauthService.handleGoogleCallback(code);
    const internalToken = generateToken(user);

    // --- THE FIX: We MUST redirect back to the React frontend, NOT send JSON! ---
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    res.redirect(`${frontendUrl}/oauth-success?token=${internalToken}`);

  } catch (error) {
    console.error('OAuth Error:', error);
    // If it fails, bounce them back to sign in
    const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
    res.redirect(`${frontendUrl}/signin?error=oauth_failed`);
  }
};

exports.register = async (req, res) => {
  try {
    const { email, password, firstName, lastName, role } = req.body;

    if (!email || typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ message: 'A valid email address is required.' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters long.' });
    }

    // Internal-only seller policy: public registration only creates CUSTOMER accounts.
    if (role !== undefined && role !== null && role !== 'CUSTOMER') {
      return res.status(403).json({
        message: 'Self-assignment of privileged roles is not permitted. Public registration only creates customer accounts.',
      });
    }

    const normalizedEmail = email.toLowerCase().trim();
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
        message: message,
      });
      verificationEmailSent = true;
      if (process.env.NODE_ENV !== 'production') {
        console.log(`\n📧 Verification Link prepared for ${user.email}\n`);
      }
    } catch (err) {
      console.error('Verification email delivery failed:', err?.code || err?.message || 'Unknown error');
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
    console.error('Registration Error:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password, guestId } = req.body; // <-- NEW: Catch the guestId from the frontend

    const user = await User.findOne({ where: { email: email.toLowerCase().trim() } });
    if (!user) return res.status(401).json({ message: 'Invalid email or password.' });

    if (user.authProvider !== 'local' && !user.passwordHash) {
      return res.status(400).json({ message: `Please login using your ${user.authProvider} account.` });
    }

    if (user.emailStatus !== 'VERIFIED') {
      return res.status(403).json({ message: 'Please verify your email address before logging in.' });
    }

    const isValid = await user.isValidPassword(password);
    if (!isValid) return res.status(401).json({ message: 'Invalid email or password.' });
    
    // ==========================================
    // 🚧 DROP THE BAN GATE RIGHT HERE
    // ==========================================
    if (user.isSuspended) {
      return res.status(403).json({ 
        message: 'Your account has been suspended by an Administrator. Contact support.' 
      });
    }
    // ==

    // --- TRANSACTIONAL CART MERGE LOGIC (PHASE 4B) ---
    let cartMerge = { merged: false, expired: false, adjustments: [] };
    if (guestId && cartService.isValidGuestId(guestId)) {
      cartMerge = await cartService.mergeGuestCart({ userId: user.id, guestId });
    }
    // --------------------------------------

    const token = generateToken(user);

    res.status(200).json({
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
    console.error('Login Error:', error);
    res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.verifyEmail = async (req, res) => {
  try {
    const { token } = req.params;
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    const user = await User.findOne({ 
      where: { verificationToken: hashedToken } 
    });

    if (!user || user.verificationTokenExpires < Date.now()) {
      return res.status(400).json({ message: 'Token is invalid or has expired.' });
    }

    user.emailStatus = 'VERIFIED';
    user.verificationToken = null;
    user.verificationTokenExpires = null;
    await user.save();

    res.status(200).json({ message: 'Email verified successfully! You can now log in.' });
  } catch (error) {
    console.error('Verification Error:', error);
    res.status(500).json({ message: 'Internal server error.' });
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
    if (user.emailStatus === 'VERIFIED') return res.status(400).json({ message: 'This account is already verified. Please log in.' });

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
        message: message,
      });
    } catch (err) {
      console.error('Resend verification email failed:', err?.code || err?.message || 'Unknown error');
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
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) return res.status(400).json({ message: 'Please provide an email address.' });

    const user = await User.findOne({ where: { email: email.toLowerCase().trim() } });

    if (!user) return res.status(200).json({ message: 'If an account with that email exists, a reset link has been sent.' });

    const rawToken = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    user.resetPasswordToken = hashedToken;
    user.resetPasswordExpires = Date.now() + 1 * 60 * 60 * 1000; 
    await user.save();

    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password/${rawToken}`;
    const message = `You are receiving this email because you requested a password reset.\n\nClick below to set a new password:\n${resetUrl}`;

    try {
      await sendEmail({
        email: user.email,
        subject: 'Password Reset Request - Coloured Corners',
        message: message,
      });
    } catch (err) {
      user.resetPasswordToken = null;
      user.resetPasswordExpires = null;
      await user.save();
      return res.status(500).json({ message: 'Failed to send the password reset email.' });
    }

    res.status(200).json({ message: 'If an account with that email exists, a reset link has been sent.' });
  } catch (error) {
    res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.resetPassword = async (req, res) => {
  try {
    const { token } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters long.' });

    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

    const user = await User.findOne({ where: { resetPasswordToken: hashedToken } });

    if (!user || user.resetPasswordExpires < Date.now()) {
      return res.status(400).json({ message: 'Password reset token is invalid or has expired.' });
    }

    user.passwordHash = newPassword;
    user.resetPasswordToken = null;
    user.resetPasswordExpires = null;
    await user.save();

    res.status(200).json({ message: 'Password has been reset successfully! You can now log in.' });
  } catch (error) {
    res.status(500).json({ message: 'Internal server error.' });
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
    console.error('Update Role Error:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.getMe = async (req, res) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Not authorized to access this route. Please log in.' });
    }

    res.set({
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
      Expires: '0',
      Vary: 'Authorization',
    });

    return res.status(200).json({
      user: serializeAuthenticatedUser(req.user),
    });
  } catch (error) {
    console.error('Get Current User Error:', error);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};

exports.serializeAuthenticatedUser = serializeAuthenticatedUser;