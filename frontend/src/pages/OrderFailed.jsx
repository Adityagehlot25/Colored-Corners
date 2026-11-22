import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { useCart } from '../context/CartContext';

export default function OrderFailed() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [searchParams] = useSearchParams();
  const { setIsCartOpen, openCart } = useCart() || {};

  const reason = state?.reason || searchParams.get('reason') || '';

  const handleReviewCart = () => {
    if (openCart) {
      openCart();
    } else if (setIsCartOpen) {
      setIsCartOpen(true);
    }
    navigate('/checkout');
  };

  return (
    <div className="min-h-screen bg-[#FFF9EE] flex flex-col font-sans">
      <Navbar />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="flex flex-col items-center gap-[40px] w-full max-w-[369px] p-[20px] rounded-[20px] border border-[rgba(92,80,64,0.20)] bg-white shadow-[0_10px_20px_0_rgba(0,0,0,0.10)]">
          {/* Inner Content Section */}
          <div className="flex flex-col justify-center items-center gap-[20px] self-stretch">
            {/* Icon + Heading Wrapper */}
            <div className="flex flex-col items-center gap-[20px] w-[233px]">
              <img
                src="/PaymentFailedIcon.svg"
                alt="Payment Failed"
                className="w-[120px] h-[100px] aspect-[6/5] object-contain select-none pointer-events-none"
              />
              <h1 className="self-stretch text-center text-[#222222] font-['Inter',sans-serif] text-[20px] font-semibold leading-normal tracking-[-0.6px]">
                Payment Failed :(
              </h1>
            </div>

            {/* Subtext */}
            <p className="w-full max-w-[289px] text-center text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px]">
              Something went wrong while processing your payment. Please try again.
            </p>

            {/* Optional detailed failure reason */}
            {reason && (
              <p className="text-xs text-red-600/90 bg-red-50 p-2.5 rounded-lg border border-red-200/80 text-center w-full max-w-[289px]">
                {reason}
              </p>
            )}
          </div>

          {/* CTA Button */}
          <button
            type="button"
            onClick={handleReviewCart}
            className="flex h-[51px] px-[24px] py-[16px] justify-center items-center gap-[10px] self-stretch rounded-[12px] bg-[#5C5140] hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer border-none outline-none select-none"
          >
            <span className="text-white font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px]">
              Review Cart &amp; Try Again
            </span>
          </button>
        </div>
      </main>

      <Footer />
    </div>
  );
}
