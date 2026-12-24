import { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function VerifyEmail() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState('Verifying your email...');
  const [isVerifying, setIsVerifying] = useState(true);
  const [isSuccess, setIsSuccess] = useState(false);

  const requestedTokenRef = useRef(null);
  const isMountedRef = useRef(true);
  const redirectTimerRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!token || requestedTokenRef.current === token) {
      return;
    }
    requestedTokenRef.current = token;

    const verifyToken = async () => {
      try {
        await axios.get(`${backendUrl}/auth/verify-email/${token}`);
        sessionStorage.removeItem('pendingVerificationEmail');
        sessionStorage.removeItem('pendingVerificationEmailSent');
        if (!isMountedRef.current) return;
        setIsSuccess(true);
        setStatus('✅ Email verified successfully! Redirecting to sign in...');
        redirectTimerRef.current = setTimeout(() => {
          if (isMountedRef.current) {
            navigate('/signin', {
              state: { notice: 'Your email has been verified. You can now sign in.' },
            });
          }
        }, 2500);
      } catch (err) {
        if (!isMountedRef.current) return;
        setIsSuccess(false);
        setStatus(`❌ ${err.response?.data?.message || 'Verification failed.'}`);
      } finally {
        if (isMountedRef.current) {
          setIsVerifying(false);
        }
      }
    };
    verifyToken();
  }, [token, navigate]);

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
          WebkitMaskImage: 'linear-gradient(180deg, black 60%, transparent 100%)'
        }}
      />

      <div className="relative z-20">
        <Navbar />
      </div>

      <section className="relative z-10 flex flex-col lg:flex-row w-full max-w-[1440px] mx-auto pt-[64px] pb-[100px] px-[49px] gap-[64px] justify-center items-center lg:items-start">
        <div className="w-full max-w-[682px] h-[689px] shrink-0 flex items-center justify-center">
          <img src="/Illustration.svg" alt="Handcrafted Treasures Showcase" width={682} height={689} loading="eager" className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm" />
        </div>

        <div className="flex flex-col w-full max-w-[479px] h-[689px] justify-center gap-[40px] shrink-0">
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="text-[var(--text-heading-xxl-m)] leading-[var(--text-heading-xxl-m--line-height)] tracking-[var(--text-heading-xxl-m--letter-spacing)] lg:text-[var(--text-heading-xxl-d)] lg:leading-[var(--text-heading-xxl-d--line-height)] lg:tracking-[var(--text-heading-xxl-d--letter-spacing)] text-[#3A332B] font-serif">Verify Your Email</h1>
            <p className="text-[#5C5140]/80 text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] max-w-[380px]">
              {isVerifying ? 'We are checking your verification link now.' : 'Your account verification is being finalized.'}
            </p>
          </div>

          <div className={`w-full p-3 rounded-lg border text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] text-center ${status.startsWith('✅') ? 'bg-green-50 border-green-200 text-green-700' : status.startsWith('❌') ? 'bg-red-50 border-red-200 text-red-600' : 'bg-white border-[#E8E1D3] text-[#5C5140]'}`}>
            {status}
          </div>

          {!isVerifying && (
            <div className="text-center lg:text-left">
              <Link
                to="/signin"
                className="text-[var(--text-label-eyebrow-m)] leading-[var(--text-label-eyebrow-m--line-height)] tracking-[var(--text-label-eyebrow-m--letter-spacing)] lg:text-[var(--text-label-eyebrow-d)] lg:leading-[var(--text-label-eyebrow-d--line-height)] lg:tracking-[var(--text-label-eyebrow-d--letter-spacing)] text-[#5C5140]/80 underline decoration-[#5C5140]/40 underline-offset-4 hover:text-[#3A332B] transition-colors"
              >
                {isSuccess ? 'Go to Sign In now' : 'Back to Sign In'}
              </Link>
            </div>
          )}
        </div>
      </section>

      <Footer />
    </div>
  );
}