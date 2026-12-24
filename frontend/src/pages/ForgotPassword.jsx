import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const submittingRef = useRef(false);

  const handleForgot = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter your email address.');
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);
    setMessage('');
    setError('');

    try {
      const res = await axios.post(
        `${backendUrl}/auth/forgot-password`,
        { email: trimmedEmail },
        { timeout: 15000 }
      );
      setMessage(
        res.data?.message ||
          'If an eligible account with that email exists, a password reset link has been sent.'
      );
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to process your request right now.');
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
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
        {/* Left Column: Illustration */}
        <div className="hidden sm:flex w-full max-w-[682px] lg:h-[689px] shrink-0 items-center justify-center">
          <img
            src="/Illustration.svg"
            alt="Handcrafted Treasures Showcase"
            width={682}
            height={689}
            loading="eager"
            className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm"
          />
        </div>

        {/* Right Column: Forgot Password Section */}
        <div className="flex flex-col w-full max-w-[479px] lg:min-h-[689px] justify-center gap-[32px] shrink-0 min-w-0">
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="font-instrument text-[38px] sm:text-[48px] leading-[110%] text-[#3A332B]">
              Forgot Password?
            </h1>
            <p className="font-inter text-[#5C5140]/85 text-[14px] sm:text-[15px] leading-[150%] max-w-[400px]">
              Enter your email address. If an eligible password-based account exists, we&apos;ll send
              a reset link.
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

          <form onSubmit={handleForgot} aria-busy={isSubmitting} className="flex flex-col gap-4">
            <label htmlFor="forgot-email" className="sr-only">
              Email Address
            </label>
            <input
              id="forgot-email"
              type="email"
              autoComplete="email"
              placeholder="Email Address"
              required
              disabled={isSubmitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full h-[51px] px-4 rounded-[10px] bg-white border border-[#E8E1D3] focus:border-[#5C5140] focus:ring-2 focus:ring-[#5C5140]/20 outline-none placeholder:text-[#5C5140]/50 font-inter text-[15px] text-[#3A332B] transition-all shadow-sm disabled:opacity-70"
            />

            <button
              type="submit"
              disabled={isSubmitting}
              className={`w-full h-[51px] mt-2 text-[#FFF9EE] rounded-[10px] font-inter font-medium text-[16px] flex items-center justify-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE] ${
                isSubmitting
                  ? 'bg-[#8A7D6B] cursor-not-allowed'
                  : 'bg-[#5F5444] hover:bg-[#3A332B] active:scale-[0.98] cursor-pointer'
              }`}
            >
              {isSubmitting ? 'Sending...' : 'Send Reset Link'}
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
