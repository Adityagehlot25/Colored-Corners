import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import toast from 'react-hot-toast';

const backendUrl = import.meta.env.VITE_BACKEND_URL;

export default function ChooseRole() {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(false);
  const fromSignup = Boolean(location.state?.fromSignup);
  const email = location.state?.email;

  const handleRoleSelection = async (selectedRole) => {
    setLoading(true);
    try {
      const token = localStorage.getItem('token');

      if (!token) {
        toast.error('Please sign in again to finish setting your role.');
        navigate('/signin');
        return;
      }

      await axios.put(
        `${backendUrl}/auth/update-role`,
        { role: selectedRole },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      localStorage.removeItem('needsOnboarding');
      localStorage.removeItem('pendingRole');

      if (fromSignup) {
        navigate('/pending-verification', { state: { email } });
      } else {
        navigate('/dashboard');
      }
    } catch (error) {
      console.error(error);
      toast.error('Failed to save role. Please try again.');
      setLoading(false);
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
          WebkitMaskImage: 'linear-gradient(180deg, black 60%, transparent 100%)'
        }}
      />

      <div className="relative z-20">
        <Navbar />
      </div>

      <section className="relative z-10 flex flex-col lg:flex-row w-full max-w-[1440px] mx-auto pt-[64px] pb-[100px] px-[49px] gap-[64px] justify-center items-center lg:items-start">
        <div className="w-full max-w-[682px] h-[689px] shrink-0 flex items-center justify-center">
          <img src="/Illustration.svg" alt="Role selection illustration" width={682} height={689} loading="eager" className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm" />
        </div>

        <div className="flex flex-col w-full max-w-[479px] h-[689px] justify-center gap-[32px] shrink-0">
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="text-[var(--text-heading-xxl-m)] leading-[var(--text-heading-xxl-m--line-height)] tracking-[var(--text-heading-xxl-m--letter-spacing)] lg:text-[var(--text-heading-xxl-d)] lg:leading-[var(--text-heading-xxl-d--line-height)] lg:tracking-[var(--text-heading-xxl-d--letter-spacing)] text-[#3A332B] font-serif">Choose Your Role</h1>
            <p className="text-[#5C5140]/80 text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] max-w-[380px]">
              Tell us how you plan to use Coloured Corners so we can tailor your experience.
            </p>
          </div>

          <div className="flex flex-col gap-4">
            <button
              type="button"
              onClick={() => handleRoleSelection('CUSTOMER')}
              disabled={loading}
              className="w-full min-h-[74px] rounded-[14px] border border-[#E8E1D3] bg-white px-5 text-left shadow-sm transition-all hover:border-[#C8B9A1] hover:bg-[#FDFBF7] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="text-[var(--text-heading-m-m)] leading-[var(--text-heading-m-m--line-height)] tracking-[var(--text-heading-m-m--letter-spacing)] lg:text-[var(--text-heading-m-d)] lg:leading-[var(--text-heading-m-d--line-height)] lg:tracking-[var(--text-heading-m-d--letter-spacing)] font-semibold text-[#3A332B]">I am here to buy</div>
              <div className="mt-1 text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] text-[#5C5140]/70">Browse products and shop handcrafted pieces.</div>
            </button>

            <button
              type="button"
              onClick={() => handleRoleSelection('SELLER')}
              disabled={loading}
              className="w-full min-h-[74px] rounded-[14px] border border-[#E8E1D3] bg-white px-5 text-left shadow-sm transition-all hover:border-[#C8B9A1] hover:bg-[#FDFBF7] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <div className="text-[var(--text-heading-m-m)] leading-[var(--text-heading-m-m--line-height)] tracking-[var(--text-heading-m-m--letter-spacing)] lg:text-[var(--text-heading-m-d)] lg:leading-[var(--text-heading-m-d--line-height)] lg:tracking-[var(--text-heading-m-d--letter-spacing)] font-semibold text-[#3A332B]">I want to sell</div>
              <div className="mt-1 text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] text-[#5C5140]/70">List products and manage your storefront.</div>
            </button>
          </div>

          <div className="flex items-center justify-center gap-4 w-full">
            <div className="h-px w-full bg-[#5C5140]/15"></div>
            <span className="text-[var(--text-label-eyebrow-m)] leading-[var(--text-label-eyebrow-m--line-height)] tracking-[var(--text-label-eyebrow-m--letter-spacing)] lg:text-[var(--text-label-eyebrow-d)] lg:leading-[var(--text-label-eyebrow-d--line-height)] lg:tracking-[var(--text-label-eyebrow-d--letter-spacing)] text-[#5C5140]/60 uppercase">OR</span>
            <div className="h-px w-full bg-[#5C5140]/15"></div>
          </div>

          <div className="text-center lg:text-left text-[var(--text-label-eyebrow-m)] leading-[var(--text-label-eyebrow-m--line-height)] tracking-[var(--text-label-eyebrow-m--letter-spacing)] lg:text-[var(--text-label-eyebrow-d)] lg:leading-[var(--text-label-eyebrow-d--line-height)] lg:tracking-[var(--text-label-eyebrow-d--letter-spacing)] text-[#5C5140]/75">
            {fromSignup
              ? 'Your role will be saved now, then you will continue to email verification.'
              : 'This step is part of your onboarding flow.'}
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
