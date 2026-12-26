import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { useCart } from '../context/CartContext';
import { classifyOrderStatusResult } from '../utils/cartHelpers';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
  notifyExternalTokenChange,
  readSessionToken,
  subscribeSessionChanges,
} from '../utils/sessionManager';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function OrderFailed() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [searchParams] = useSearchParams();
  const { setIsCartOpen, openCart } = useCart() || {};

  const routeOrderId = state?.orderId || searchParams.get('orderId') || '';
  const routeReason = state?.reason || searchParams.get('reason') || '';

  const [boundOrderId, setBoundOrderId] = useState(routeOrderId);
  const [boundReason, setBoundReason] = useState(routeReason);
  const [orderStatusData, setOrderStatusData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(routeOrderId && readSessionToken()));
  const [isSessionExpired, setIsSessionExpired] = useState(false);

  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef(null);

  const cancelInFlight = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const fetchOrderStatus = useCallback(async () => {
    const authContext = captureAuthRequestContext();
    if (!authContext.token || !boundOrderId) {
      setLoading(false);
      return;
    }

    cancelInFlight();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setIsSessionExpired(false);
    try {
      const res = await axios.get(
        `${backendUrl}/payments/orders/${encodeURIComponent(boundOrderId)}/status`,
        {
          headers: { Authorization: `Bearer ${authContext.token}` },
          signal: controller.signal,
        }
      );
      if (
        !isMountedRef.current ||
        seq !== requestSeqRef.current ||
        !isAuthContextCurrent(authContext)
      ) {
        return;
      }
      setOrderStatusData(res.data);
    } catch (err) {
      if (
        axios.isCancel?.(err) ||
        err?.code === 'ERR_CANCELED' ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError'
      ) {
        return;
      }
      if (!isMountedRef.current || seq !== requestSeqRef.current) {
        return;
      }
      if (err?.response?.status === 401) {
        const result = handleProtectedUnauthorized({
          requestToken: authContext.token,
          requestGeneration: authContext.generation,
          message: SESSION_EXPIRED_MESSAGE,
        });
        if (result.handled || result.alreadyExpired) {
          setOrderStatusData(null);
          setBoundOrderId('');
          setBoundReason('');
          setIsSessionExpired(true);
        }
        return;
      }
      if (!isAuthContextCurrent(authContext)) {
        return;
      }
      // Keep fallback state if status check fails temporarily
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isMountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [boundOrderId, cancelInFlight]);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribe = subscribeSessionChanges((event) => {
      cancelInFlight();
      requestSeqRef.current += 1;
      setOrderStatusData(null);

      if (event.type === 'expired') {
        setBoundOrderId('');
        setBoundReason('');
        setIsSessionExpired(true);
        setLoading(false);
      } else if (event.type === 'signed_out') {
        setBoundOrderId('');
        setBoundReason('');
        navigate('/signin', { replace: true, state: null });
      } else if (event.type === 'changed') {
        // Never carry a previous customer's order reference or failure message into the new session
        setBoundOrderId('');
        setBoundReason('');
        setLoading(false);
        navigate('/orders/history', { replace: true, state: null });
      }
    });

    const handleStorageChange = (event) => {
      if (event.key === 'token' || event.key === null) {
        notifyExternalTokenChange(readSessionToken(), { dedupe: true });
      }
    };

    window.addEventListener('storage', handleStorageChange);
    const timer = setTimeout(() => {
      void fetchOrderStatus();
    }, 0);
    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      cancelInFlight();
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [cancelInFlight, fetchOrderStatus, navigate]);

  const classification = orderStatusData
    ? classifyOrderStatusResult(orderStatusData)
    : null;

  const heading = classification
    ? classification.title
    : boundReason === 'manual_resolution'
      ? 'Payment received; order requires assistance'
      : boundReason === 'externally_resolved'
        ? 'Payment externally resolved'
        : boundReason === 'cancelled'
          ? 'Order cancelled'
          : 'Payment could not be completed';

  const description = classification
    ? classification.description
    : boundReason === 'invalid_signature'
      ? 'Payment signature could not be verified. Please contact customer support if money was debited.'
      : boundReason === 'manual_resolution'
        ? 'Payment received; order requires assistance. Contact customer support for resolution.'
        : boundReason === 'externally_resolved'
          ? 'An external refund or resolution has been verified for this payment.'
          : boundReason === 'cancelled'
            ? 'This checkout order was cancelled before completion.'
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
          ) : isSessionExpired ? (
            <div role="alert" className="py-6 text-center space-y-4 w-full">
              <h1 className="text-[#222222] text-[20px] font-semibold">Session Expired</h1>
              <p className="text-sm text-[#5C5140]/80">{SESSION_EXPIRED_MESSAGE}</p>
              <Link
                to="/signin?redirect=%2Forders%2Fhistory"
                className="flex w-full h-[48px] items-center justify-center rounded-[12px] bg-[#5C5140] text-white text-sm font-medium hover:bg-[#3A332B] transition-colors"
              >
                Sign in again
              </Link>
            </div>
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

                {boundOrderId && (
                  <p className="text-xs text-[#5C5140] bg-[#FAF4E8] px-3 py-2 rounded-lg border border-[#DBD0BC] w-full break-all">
                    Order ID: <span className="font-mono">{boundOrderId}</span>
                  </p>
                )}

                {boundReason &&
                  boundReason !== 'manual_resolution' &&
                  boundReason !== 'payment_failed' &&
                  boundReason !== 'invalid_signature' && (
                    <p className="text-xs text-[#9A3424] bg-[#FDF5F3] p-2.5 rounded-lg border border-[#9A3424]/25 w-full">
                      {boundReason}
                    </p>
                  )}
              </div>

              {classification?.isConfirmed ? (
                <button
                  type="button"
                  onClick={() =>
                    navigate(`/order-success?orderId=${encodeURIComponent(boundOrderId)}`, {
                      state: { orderId: boundOrderId },
                    })
                  }
                  className="flex h-[51px] px-[24px] justify-center items-center self-stretch rounded-[12px] bg-[#5C5140] text-white text-[16px] cursor-pointer"
                >
                  View Confirmed Order
                </button>
              ) : (
                <div className="self-stretch flex flex-col gap-2.5">
                  {boundOrderId && (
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
