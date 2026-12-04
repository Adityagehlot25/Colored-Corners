import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { useCart } from '../context/CartContext';
import { classifyOrderStatusResult } from '../utils/cartHelpers';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function OrderFailed() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [searchParams] = useSearchParams();
  const { setIsCartOpen, openCart } = useCart() || {};

  const orderId = state?.orderId || searchParams.get('orderId') || '';
  const initialReason = state?.reason || searchParams.get('reason') || '';

  const [orderStatusData, setOrderStatusData] = useState(null);
  const [loading, setLoading] = useState(Boolean(orderId));

  const fetchOrderStatus = useCallback(async () => {
    const token = localStorage.getItem('token');
    if (!token || !orderId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const res = await axios.get(
        `${backendUrl}/payments/orders/${encodeURIComponent(orderId)}/status`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setOrderStatusData(res.data);
    } catch {
      // Keep fallback state if status check fails
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchOrderStatus();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchOrderStatus]);

  const classification = orderStatusData
    ? classifyOrderStatusResult(orderStatusData)
    : null;

  const heading = classification
    ? classification.title
    : initialReason === 'manual_resolution'
      ? 'Payment received; order requires assistance'
      : 'Payment could not be completed';

  const description = classification
    ? classification.description
    : initialReason === 'invalid_signature'
      ? 'Payment signature could not be verified. Please contact customer support if money was debited.'
      : initialReason === 'manual_resolution'
        ? 'Payment received; order requires assistance. Contact customer support for resolution.'
        : 'Something went wrong while processing your payment. You can review your basket and try again.';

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
        <div className="flex flex-col items-center gap-[32px] w-full max-w-[400px] p-[24px] rounded-[20px] border border-[rgba(92,80,64,0.20)] bg-white shadow-[0_10px_20px_0_rgba(0,0,0,0.10)]">
          {loading ? (
            <p className="py-10 text-sm text-[#5C5140]">Loading order payment status...</p>
          ) : (
            <>
              <div className="flex flex-col justify-center items-center gap-[18px] self-stretch text-center">
                <img
                  src={
                    classification?.isConfirmed
                      ? '/PaymentSuccessIcon.svg'
                      : '/PaymentFailedIcon.svg'
                  }
                  alt={heading}
                  className="w-[120px] h-[100px] aspect-[6/5] object-contain select-none pointer-events-none"
                />
                <h1 className="text-[#222222] text-[20px] font-semibold leading-normal tracking-[-0.6px]">
                  {heading}
                </h1>
                <p className="w-full max-w-[310px] text-[rgba(0,0,0,0.65)] text-[15px] leading-relaxed">
                  {description}
                </p>

                {orderId && (
                  <p className="text-xs text-[#5C5140] bg-[#FAF4E8] px-3 py-2 rounded-lg border border-[#DBD0BC] w-full break-all">
                    Order ID: <span className="font-mono">{orderId}</span>
                  </p>
                )}

                {initialReason &&
                  initialReason !== 'manual_resolution' &&
                  initialReason !== 'payment_failed' &&
                  initialReason !== 'invalid_signature' && (
                    <p className="text-xs text-[#9A3424] bg-[#FDF5F3] p-2.5 rounded-lg border border-[#9A3424]/25 w-full">
                      {initialReason}
                    </p>
                  )}
              </div>

              {classification?.isConfirmed ? (
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/order-success?orderId=${encodeURIComponent(orderId)}`, {
                      state: { orderId },
                    })
                  }
                  className="flex h-[51px] px-[24px] justify-center items-center self-stretch rounded-[12px] bg-[#5C5140] text-white text-[16px] cursor-pointer"
                >
                  View Confirmed Order
                </button>
              ) : (
                <div className="self-stretch flex flex-col gap-2.5">
                  {orderId && (
                    <button
                      type="button"
                      onClick={fetchOrderStatus}
                      className="flex h-[46px] px-[20px] justify-center items-center self-stretch rounded-[12px] border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] text-sm font-medium cursor-pointer"
                    >
                      Refresh Status
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleReviewCart}
                    className="flex h-[51px] px-[24px] justify-center items-center self-stretch rounded-[12px] bg-[#5C5140] hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer border-none outline-none select-none"
                  >
                    <span className="text-white text-[16px] font-normal">
                      Review Basket &amp; Return to Checkout
                    </span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
}
