import { useLocation, useNavigate } from 'react-router-dom';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';

export default function ChooseRole() {
  const navigate = useNavigate();
  const location = useLocation();
  const fromSignup = Boolean(location.state?.fromSignup);
  const email = location.state?.email;

  const handleContinue = () => {
    localStorage.removeItem('needsOnboarding');
    localStorage.removeItem('pendingRole');

    if (fromSignup) {
      navigate('/pending-verification', { state: { email } });
    } else {
      navigate('/dashboard');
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
          <img src="/Illustration.svg" alt="Customer onboarding illustration" width={682} height={689} loading="eager" className="w-full h-full object-contain mix-blend-multiply drop-shadow-sm" />
        </div>

        <div className="flex flex-col w-full max-w-[479px] h-[689px] justify-center gap-[32px] shrink-0">
          <div className="flex flex-col gap-2 text-center lg:text-left">
            <h1 className="text-[var(--text-heading-xxl-m)] leading-[var(--text-heading-xxl-m--line-height)] tracking-[var(--text-heading-xxl-m--letter-spacing)] lg:text-[var(--text-heading-xxl-d)] lg:leading-[var(--text-heading-xxl-d--line-height)] lg:tracking-[var(--text-heading-xxl-d--letter-spacing)] text-[#3A332B] font-serif">Welcome to Coloured Corners</h1>
            <p className="text-[#5C5140]/80 text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] max-w-[380px]">
              Your account is set up for discovering and shopping handcrafted pieces.
            </p>
          </div>

          <button
            type="button"
            onClick={handleContinue}
            className="w-full min-h-[74px] rounded-[14px] border border-[#E8E1D3] bg-white px-5 text-left shadow-sm transition-all hover:border-[#C8B9A1] hover:bg-[#FDFBF7] cursor-pointer"
          >
            <div className="text-[var(--text-heading-m-m)] leading-[var(--text-heading-m-m--line-height)] tracking-[var(--text-heading-m-m--letter-spacing)] lg:text-[var(--text-heading-m-d)] lg:leading-[var(--text-heading-m-d--line-height)] lg:tracking-[var(--text-heading-m-d--letter-spacing)] font-semibold text-[#3A332B]">
              {fromSignup ? 'Continue to Email Verification' : 'Explore the Collection'}
            </div>
            <div className="mt-1 text-[var(--text-body-s-m)] leading-[var(--text-body-s-m--line-height)] tracking-[var(--text-body-s-m--letter-spacing)] lg:text-[var(--text-body-s-d)] lg:leading-[var(--text-body-s-d--line-height)] lg:tracking-[var(--text-body-s-d--letter-spacing)] text-[#5C5140]/70">
              Browse Tableware, Bags &amp; Pouches, and Beddings.
            </div>
          </button>

          <div className="text-center lg:text-left text-[var(--text-label-eyebrow-m)] leading-[var(--text-label-eyebrow-m--line-height)] tracking-[var(--text-label-eyebrow-m--letter-spacing)] lg:text-[var(--text-label-eyebrow-d)] lg:leading-[var(--text-label-eyebrow-d--line-height)] lg:tracking-[var(--text-label-eyebrow-d--letter-spacing)] text-[#5C5140]/75">
            Seller product management is restricted to approved internal Coloured Corners team accounts.
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
