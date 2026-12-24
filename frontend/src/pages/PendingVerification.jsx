import { useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function PendingVerification() {
  const location = useLocation();

  const stateEmail = typeof location.state?.email === 'string' ? location.state.email.trim() : '';
  const storedEmail = sessionStorage.getItem('pendingVerificationEmail') || '';
  const initialEmail = stateEmail || storedEmail;

  const initialEmailSent =
    location.state?.verificationEmailSent !== undefined
      ? location.state.verificationEmailSent
      : sessionStorage.getItem('pendingVerificationEmailSent') === 'false'
        ? false
        : sessionStorage.getItem('pendingVerificationEmailSent') === 'true'
          ? true
          : undefined;

  const fromDuplicateAttempt = Boolean(location.state?.fromDuplicateAttempt);

  const [emailInput, setEmailInput] = useState(initialEmail);
  const [isEditingEmail, setIsEditingEmail] = useState(!initialEmail || fromDuplicateAttempt);
  const [emailSentState, setEmailSentState] = useState(initialEmailSent);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusType, setStatusType] = useState('info');
  const [isResending, setIsResending] = useState(false);

  const resendingRef = useRef(false);

  const handleResend = async (e) => {
    if (e) e.preventDefault();
    if (resendingRef.current) return;

    const targetEmail = emailInput.trim().toLowerCase();
    if (!targetEmail) {
      setStatusType('error');
      setStatusMessage('Please enter your email address to resend the verification link.');
      return;
    }

    resendingRef.current = true;
    setIsResending(true);
    setStatusType('info');
    setStatusMessage('');

    try {
      const res = await axios.post(
        `${backendUrl}/auth/resend-verification`,
        { email: targetEmail },
        { timeout: 15000 }
      );
      sessionStorage.setItem('pendingVerificationEmail', targetEmail);
      sessionStorage.setItem('pendingVerificationEmailSent', 'true');
      setEmailSentState(true);
      setStatusType('success');
      setStatusMessage(
        res.data?.message || 'Verification email resent successfully! Check your inbox.'
      );
    } catch (err) {
      const serverMessage =
        err.response?.data?.message ||
        'We could not send the verification email right now. Please try again later.';
      if (err.response?.status === 400 && /already verified/i.test(serverMessage)) {
        sessionStorage.removeItem('pendingVerificationEmail');
        sessionStorage.removeItem('pendingVerificationEmailSent');
        setStatusType('success');
        setStatusMessage(serverMessage);
      } else {
        setStatusType('error');
        setStatusMessage(serverMessage);
      }
    } finally {
      resendingRef.current = false;
      setIsResending(false);
    }
  };

  return (
    <div className="relative flex flex-col w-full min-h-screen bg-[#FFF9EE] text-[#5C5140] overflow-x-hidden font-sans">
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

      <section className="relative z-10 flex flex-col lg:flex-row w-full max-w-[1440px] mx-auto pt-[64px] pb-[100px] px-[49px] gap-[64px] justify-center items-center lg:items-start">
        <div className="w-full max-w-[682px] h-[689px] shrink-0 flex items-center justify-center">
          <img
            src="/Illustration.svg"
            alt="Verification illustration"
            width={682}
            height={689}
            loading="eager"
            className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm"
          />
        </div>

        <div className="flex flex-col w-full max-w-[479px] h-[689px] justify-center gap-[32px] shrink-0">
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="text-[var(--text-heading-xxl-m)] leading-[var(--text-heading-xxl-m--line-height)] tracking-[var(--text-heading-xxl-m--letter-spacing)] lg:text-[var(--text-heading-xxl-d)] lg:leading-[var(--text-heading-xxl-d--line-height)] lg:tracking-[var(--text-heading-xxl-d--letter-spacing)] text-[#3A332B] font-serif">
              Verify Your Email
            </h1>

            {fromDuplicateAttempt ? (
              <p className="text-[#5C5140]/85 text-[14px] leading-[1.6] max-w-[400px]">
                If this email is registered and still unverified, you can request a fresh verification
                link below. Already verified? Sign in instead.
              </p>
            ) : emailSentState === false ? (
              <div
                role="status"
                className="mt-1 p-3.5 rounded-[10px] bg-amber-50 border border-amber-200 text-[#3A332B] text-[14px] leading-[1.55] max-w-[420px]"
              >
                Your account has been created successfully, but we couldn&apos;t send your verification
                email. Please try resending it. You do not need to register again.
              </div>
            ) : emailInput && !isEditingEmail ? (
              <p className="text-[#5C5140]/80 text-[14px] leading-[1.6] max-w-[380px]">
                We&apos;ve sent a verification link to <strong>{emailInput}</strong>. Please click the
                link to activate your account.
              </p>
            ) : (
              <p className="text-[#5C5140]/80 text-[14px] leading-[1.6] max-w-[380px]">
                Enter the email address you registered with to resend your verification link.
              </p>
            )}
          </div>

          {statusMessage && (
            <div
              role="status"
              className={`w-full p-3 rounded-lg border text-[14px] leading-[1.5] text-center ${
                statusType === 'success'
                  ? 'bg-green-50 border-green-200 text-green-700'
                  : statusType === 'error'
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-white border-[#E8E1D3] text-[#5C5140]'
              }`}
            >
              {statusMessage}
            </div>
          )}

          <form onSubmit={handleResend} className="flex flex-col gap-3">
            {isEditingEmail && (
              <input
                type="email"
                required
                disabled={isResending}
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="Enter your registered email"
                aria-label="Email address for verification resend"
                className="w-full h-[51px] px-4 rounded-[10px] bg-white border border-[#E8E1D3] focus:border-[#5C5140] outline-none placeholder:text-[#5C5140]/50 text-[15px] text-[#3A332B] transition-all shadow-sm disabled:opacity-70"
              />
            )}

            <button
              type="submit"
              disabled={isResending}
              aria-busy={isResending}
              className={`w-full h-[51px] mt-1 rounded-[10px] font-medium text-[16px] leading-[1.2] tracking-[-0.02em] text-[#FFF9EE] flex items-center justify-center gap-2 transition-colors ${
                isResending
                  ? 'bg-[#8A7D6B] cursor-not-allowed'
                  : 'bg-[#5F5444] hover:bg-[#3A332B] active:scale-[0.98] cursor-pointer'
              }`}
            >
              {isResending ? (
                <>
                  <span
                    aria-hidden="true"
                    className="w-4 h-4 rounded-full border-2 border-[#FFF9EE]/40 border-t-[#FFF9EE] animate-spin"
                  />
                  <span>Sending Verification Email...</span>
                </>
              ) : (
                <span>Resend Verification Email</span>
              )}
            </button>
          </form>

          <div className="flex items-center justify-between gap-4 text-center lg:text-left">
            <Link
              to="/signin"
              className="text-[14px] leading-[1.2] tracking-[-0.02em] text-[#5C5140]/75 underline decoration-[#5C5140]/40 underline-offset-4 hover:text-[#3A332B] transition-colors"
            >
              Back to Sign In
            </Link>
            {!isEditingEmail && (
              <button
                type="button"
                onClick={() => {
                  sessionStorage.removeItem('pendingVerificationEmail');
                  sessionStorage.removeItem('pendingVerificationEmailSent');
                  setIsEditingEmail(true);
                  setEmailInput('');
                  setEmailSentState(undefined);
                  setStatusMessage('');
                }}
                className="text-[13px] text-[#5C5140]/65 underline decoration-[#5C5140]/30 underline-offset-4 hover:text-[#3A332B] transition-colors cursor-pointer"
              >
                Use a different email
              </button>
            )}
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
