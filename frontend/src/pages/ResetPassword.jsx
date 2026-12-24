import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import PasswordField from '../components/common/PasswordField';
import { PASSWORD_POLICY_SUMMARY, validateNewPassword } from '../utils/passwordPolicy';
import { classifyAccountApiError, fetchAuthenticatedUser } from '../utils/accountApi';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
} from '../utils/sessionManager';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function ResetPassword() {
  const { token } = useParams();
  const navigate = useNavigate();

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const redirectTimerRef = useRef(null);
  const isMountedRef = useRef(true);
  const newPasswordInputRef = useRef(null);
  const confirmPasswordInputRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  const handleReset = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    setMessage('');
    setError('');

    const errors = {};
    const policyCheck = validateNewPassword(newPassword);
    if (!policyCheck.ok) {
      errors.newPassword = policyCheck.message;
    }
    if (confirmPassword.length === 0) {
      errors.confirmPassword = 'Please confirm your new password.';
    } else if (confirmPassword !== newPassword) {
      errors.confirmPassword = 'New password and confirmation do not match.';
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      if (errors.newPassword) {
        newPasswordInputRef.current?.focus();
      } else {
        confirmPasswordInputRef.current?.focus();
      }
      return;
    }

    setFieldErrors({});
    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      // Never clear localStorage token unconditionally: reset may be run for a different account or while signed out.
      const res = await axios.post(
        `${backendUrl}/auth/reset-password/${token}`,
        { newPassword },
        { timeout: 15000 }
      );
      if (!isMountedRef.current) return;

      // Safely revalidate any currently signed-in session without revealing the reset account ID.
      // Clear only if confirmed invalid (401) and still matching the captured session token & generation.
      const activeAuthContext = captureAuthRequestContext();
      if (activeAuthContext.token) {
        try {
          await fetchAuthenticatedUser({ token: activeAuthContext.token });
        } catch (revalidateErr) {
          const classified = classifyAccountApiError(revalidateErr);
          if (
            classified.kind === 'unauthenticated' &&
            isAuthContextCurrent(activeAuthContext)
          ) {
            handleProtectedUnauthorized({
              requestToken: activeAuthContext.token,
              requestGeneration: activeAuthContext.generation,
              message: SESSION_EXPIRED_MESSAGE,
            });
          }
        }
      }

      if (!isMountedRef.current) return;

      setNewPassword('');
      setConfirmPassword('');
      setMessage(res.data?.message || 'Password has been reset successfully! You can now log in.');
      redirectTimerRef.current = setTimeout(() => {
        if (isMountedRef.current) {
          navigate('/signin', {
            state: {
              notice: 'Your password has been reset. Please sign in with your new password.',
            },
          });
        }
      }, 2500);
    } catch (err) {
      if (!isMountedRef.current) return;
      setError(err.response?.data?.message || 'Password reset failed. Please request a new link.');
    } finally {
      submittingRef.current = false;
      if (isMountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  return (
    <div className="relative flex flex-col w-full min-h-screen bg-[#FFF9EE] text-[#5C5140] overflow-x-hidden font-inter">
      {/* Background Dot Grid */}
      <div
        className="absolute top-[80px] left-0 w-full h-[800px] pointer-events-none"
        style={{
          zIndex: 0,
          backgroundImage: 'radial-gradient(rgba(92, 80, 64, 0.15) 1.5px, transparent 1.5px)',
          backgroundSize: '16px 16px',
          maskImage: 'linear-gradient(180deg, black 60%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(180deg, black 60%, transparent 100%)',
        }}
      />

      <div className="relative z-20">
        <Navbar />
      </div>

      <section className="relative z-10 flex flex-col lg:flex-row w-full max-w-[1440px] mx-auto pt-[48px] sm:pt-[64px] pb-[80px] sm:pb-[100px] px-4 sm:px-8 lg:px-[49px] gap-[40px] lg:gap-[64px] justify-center items-center lg:items-start">
        {/* Left Column */}
        <div className="hidden sm:flex w-full max-w-[682px] lg:h-[689px] shrink-0 items-center justify-center">
          <img
            src="/Illustration.svg"
            alt="Reset Password"
            className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm"
          />
        </div>

        {/* Right Column */}
        <div className="flex flex-col w-full max-w-[479px] lg:min-h-[689px] justify-center gap-[32px] shrink-0 min-w-0">
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="font-instrument text-[38px] sm:text-[48px] leading-[110%] text-[#3A332B]">
              Set New Password
            </h1>
            <p className="font-inter text-[#5C5140]/85 text-[14px] sm:text-[15px] leading-[150%] max-w-[420px]">
              Choose a new password for your account. Resetting your password signs out all active
              sessions for that account.
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="w-full p-3.5 rounded-lg bg-[#FCECE9] border border-[#E8BEB7] text-[#9A3424] font-inter text-[14px] text-center"
            >
              {error}
            </div>
          )}

          {message && (
            <div
              role="status"
              aria-live="polite"
              className="w-full p-3.5 rounded-lg bg-[#EEF5EE] border border-[#C6DEC8] text-[#2F5233] font-inter text-[14px] text-center"
            >
              {message}
            </div>
          )}

          <form onSubmit={handleReset} noValidate aria-busy={isSubmitting} className="flex flex-col gap-4">
            <PasswordField
              ref={newPasswordInputRef}
              id="reset-new-password"
              name="newPassword"
              label="New Password"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (fieldErrors.newPassword) {
                  setFieldErrors((prev) => ({ ...prev, newPassword: '' }));
                }
              }}
              autoComplete="new-password"
              placeholder="Create a new passphrase"
              required
              disabled={isSubmitting || Boolean(message)}
              hint={PASSWORD_POLICY_SUMMARY}
              error={fieldErrors.newPassword}
            />

            <PasswordField
              ref={confirmPasswordInputRef}
              id="reset-confirm-password"
              name="confirmNewPassword"
              label="Confirm New Password"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (fieldErrors.confirmPassword) {
                  setFieldErrors((prev) => ({ ...prev, confirmPassword: '' }));
                }
              }}
              autoComplete="new-password"
              placeholder="Re-enter your new password"
              required
              disabled={isSubmitting || Boolean(message)}
              error={fieldErrors.confirmPassword}
            />

            <button
              type="submit"
              disabled={isSubmitting || Boolean(message)}
              className={`w-full h-[51px] mt-2 text-[#FFF9EE] rounded-[10px] font-inter font-medium text-[16px] flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE] ${
                isSubmitting || Boolean(message)
                  ? 'bg-[#8A7D6B] cursor-not-allowed'
                  : 'bg-[#5F5444] hover:bg-[#3A332B] active:scale-[0.98] cursor-pointer'
              }`}
            >
              {isSubmitting ? 'Updating...' : 'Update Password'}
            </button>
          </form>

          <div className="text-center lg:text-left">
            <Link
              to="/signin"
              className="font-inter text-[14px] text-[#5C5140]/80 underline decoration-[#5C5140]/40 underline-offset-4 hover:text-[#3A332B] transition-colors"
            >
              Back to Sign In
            </Link>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
