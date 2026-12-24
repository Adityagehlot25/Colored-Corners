import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import PasswordField from '../components/common/PasswordField';
import { PASSWORD_POLICY_SUMMARY, validateNewPassword } from '../utils/passwordPolicy';
import { setLocalSessionToken } from '../utils/sessionManager';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function SignUpPage() {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [error, setError] = useState('');
  const [isDuplicateEmail, setIsDuplicateEmail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submittingRef = useRef(false);
  const passwordInputRef = useRef(null);
  const navigate = useNavigate();

  const handleRegister = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const normalizedEmail = email.trim().toLowerCase();
    const policyCheck = validateNewPassword(password, { email: normalizedEmail });
    if (!policyCheck.ok) {
      setPasswordError(policyCheck.message);
      setError('');
      passwordInputRef.current?.focus();
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setPasswordError('');
    setError('');
    setIsDuplicateEmail(false);

    try {
      const res = await axios.post(
        `${backendUrl}/auth/register`,
        {
          firstName,
          lastName,
          email: normalizedEmail,
          password,
        },
        { timeout: 15000 }
      );

      if (res.data?.token) {
        setLocalSessionToken(res.data.token);
      }

      const verificationEmailSent = res.data?.verificationEmailSent !== false;
      sessionStorage.setItem('pendingVerificationEmail', normalizedEmail);
      sessionStorage.setItem('pendingVerificationEmailSent', String(verificationEmailSent));

      navigate('/pending-verification', {
        state: {
          email: normalizedEmail,
          verificationEmailSent,
        },
      });
    } catch (err) {
      const status = err.response?.status;
      const serverMessage = err.response?.data?.message;
      if (status === 409) {
        setIsDuplicateEmail(true);
      }
      setError(`❌ ${serverMessage || 'Registration failed. Please try again.'}`);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleGoogleSignup = () => {
    if (submittingRef.current) return;
    localStorage.removeItem('needsOnboarding');
    localStorage.removeItem('pendingRole');
    window.location.href = `${backendUrl}/auth/google/login`;
  };

  return (
    <div className="relative flex flex-col w-full min-h-screen bg-[#FFF9EE] text-[#5C5140] overflow-x-hidden font-sans">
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

      {/* Hero Section */}
      <section className="relative z-10 flex flex-col lg:flex-row w-full max-w-[1440px] mx-auto pt-[64px] pb-[100px] px-[49px] gap-[64px] justify-center items-center lg:items-start">
        {/* Left Column: Illustration */}
        <div className="w-full max-w-[682px] h-[689px] shrink-0 flex items-center justify-center">
          <img
            src="/Illustration.svg"
            alt="Handcrafted Treasures Showcase"
            width={682}
            height={689}
            loading="eager"
            className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm"
          />
        </div>

        {/* Right Column: Registration Section */}
        <div className="flex flex-col w-full max-w-[479px] min-h-[689px] justify-center gap-[40px] shrink-0">
          {/* Headline + Subtext */}
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="text-[42px] leading-[110%] text-[#3A332B] font-serif tracking-tight">
              Create Your Account
            </h1>
            <p className="text-[#5C5140]/80 text-[15px] leading-[150%] max-w-[380px]">
              Create your account to discover and share handcrafted creations.
            </p>
          </div>

          {/* Error Message Display */}
          {error && (
            <div
              role="alert"
              className="w-full p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-[14px] text-center flex flex-col gap-2"
            >
              <span>{error}</span>
              {isDuplicateEmail && (
                <div className="flex flex-wrap items-center justify-center gap-3 text-[13px] text-[#5C5140]">
                  <Link
                    to="/signin"
                    className="underline decoration-[#5C5140]/50 underline-offset-4 hover:text-[#3A332B] font-medium"
                  >
                    Sign in instead
                  </Link>
                  <span aria-hidden="true">·</span>
                  <Link
                    to="/pending-verification"
                    state={{
                      email: email.trim().toLowerCase(),
                      fromDuplicateAttempt: true,
                    }}
                    className="underline decoration-[#5C5140]/50 underline-offset-4 hover:text-[#3A332B] font-medium"
                  >
                    Continue email verification
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* Input Container + CTA */}
          <form onSubmit={handleRegister} noValidate aria-busy={isSubmitting} className="flex flex-col gap-4">
            {/* Row: First & Last Name */}
            <div className="flex gap-4">
              <input
                type="text"
                required
                disabled={isSubmitting}
                autoComplete="given-name"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="First Name"
                className="flex-1 h-[51px] px-4 rounded-[10px] bg-white border border-[#E8E1D3] focus:border-[#5C5140] outline-none placeholder:text-[#5C5140]/50 text-[15px] transition-all shadow-sm disabled:opacity-70"
              />
              <input
                type="text"
                required
                disabled={isSubmitting}
                autoComplete="family-name"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Last Name"
                className="flex-1 h-[51px] px-4 rounded-[10px] bg-white border border-[#E8E1D3] focus:border-[#5C5140] outline-none placeholder:text-[#5C5140]/50 text-[15px] transition-all shadow-sm disabled:opacity-70"
              />
            </div>

            {/* Email */}
            <input
              type="email"
              required
              disabled={isSubmitting}
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Eg. johndoe@gmail.com"
              className="w-full h-[51px] px-4 rounded-[10px] bg-white border border-[#E8E1D3] focus:border-[#5C5140] outline-none placeholder:text-[#5C5140]/50 text-[15px] transition-all shadow-sm disabled:opacity-70"
            />

            {/* Password */}
            <PasswordField
              ref={passwordInputRef}
              id="signup-password"
              name="password"
              label="Password"
              hideLabel
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordError) setPasswordError('');
              }}
              autoComplete="new-password"
              placeholder="Create Password"
              required
              disabled={isSubmitting}
              hint={PASSWORD_POLICY_SUMMARY}
              error={passwordError}
            />

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className={`w-full h-[51px] mt-2 rounded-[10px] font-medium text-[16px] text-[#FFF9EE] flex items-center justify-center gap-2 transition-colors ${
                isSubmitting
                  ? 'bg-[#8A7D6B] cursor-not-allowed'
                  : 'bg-[#5F5444] hover:bg-[#3A332B] active:scale-[0.98] cursor-pointer'
              }`}
            >
              {isSubmitting ? (
                <>
                  <span
                    aria-hidden="true"
                    className="w-4 h-4 rounded-full border-2 border-[#FFF9EE]/40 border-t-[#FFF9EE] animate-spin"
                  />
                  <span>Creating your account...</span>
                </>
              ) : (
                <>
                  <span>Sign Up</span>
                  <span className="text-xl leading-none">→</span>
                </>
              )}
            </button>
          </form>

          {/* Section Divider */}
          <div className="flex items-center justify-center gap-4 w-full">
            <div className="h-[1px] w-full bg-[#5C5140]/15"></div>
            <span className="text-[12px] text-[#5C5140]/60 tracking-widest uppercase">OR</span>
            <div className="h-[1px] w-full bg-[#5C5140]/15"></div>
          </div>

          {/* Socials & Login Redirect */}
          <div className="flex flex-col gap-6">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleGoogleSignup}
              className="w-full h-[51px] bg-white border border-[#E8E1D3] rounded-[10px] flex items-center justify-center gap-3 hover:bg-[#FDFBF7] transition-colors shadow-sm active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              <span className="text-[14px] font-medium text-[#3A332B]">Sign in with Google</span>
            </button>

            <div className="text-center text-[13px] text-[#5C5140]">
              Already have an account?{' '}
              <Link
                to="/signin"
                className="underline decoration-[#5C5140]/40 underline-offset-4 hover:text-[#3A332B] font-medium transition-colors"
              >
                Sign in
              </Link>
            </div>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
