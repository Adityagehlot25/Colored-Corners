import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { useCart } from '../context/CartContext';
import {
  classifyOrderStatusResult,
  formatPaiseToInr,
  priceToPaise,
} from '../utils/cartHelpers';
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

export default function OrderSuccess() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [searchParams] = useSearchParams();
  const { fetchCart } = useCart() || {};

  const routeOrderId =
    state?.orderId ||
    state?.order?.id ||
    searchParams.get('orderId') ||
    searchParams.get('order_id') ||
    searchParams.get('id') ||
    '';

  const [boundOrderId, setBoundOrderId] = useState(routeOrderId);
  const [orderStatusData, setOrderStatusData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(routeOrderId && readSessionToken()));
  const [fetchError, setFetchError] = useState('');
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

  const loadPersistedOrderStatus = useCallback(async () => {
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
    setFetchError('');
    setIsSessionExpired(false);
    try {
      const res = await axios.get(
        `${backendUrl}/payments/orders/${encodeURIComponent(boundOrderId)}/status?sync=1`,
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
      if (fetchCart) {
        await fetchCart();
      }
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
          setIsSessionExpired(true);
          setFetchError(result.message || SESSION_EXPIRED_MESSAGE);
        }
        return;
      }
      if (!isAuthContextCurrent(authContext)) {
        return;
      }
      setFetchError(err?.response?.data?.message || 'Could not verify persisted order details.');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isMountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [boundOrderId, cancelInFlight, fetchCart]);

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribe = subscribeSessionChanges((event) => {
      cancelInFlight();
      requestSeqRef.current += 1;
      setOrderStatusData(null);

      if (event.type === 'expired') {
        setBoundOrderId('');
        setIsSessionExpired(true);
        setFetchError(event.message || SESSION_EXPIRED_MESSAGE);
        setLoading(false);
      } else if (event.type === 'signed_out') {
        setBoundOrderId('');
        navigate('/signin', { replace: true, state: null });
      } else if (event.type === 'changed') {
        // Never carry a previous customer's order reference or route state into the new session
        setBoundOrderId('');
        setFetchError('');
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
      void loadPersistedOrderStatus();
    }, 0);
    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      cancelInFlight();
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [cancelInFlight, loadPersistedOrderStatus, navigate]);

  const formatDate = (val) => {
    if (!val) return '—';
    const dateObj = new Date(val);
    if (Number.isNaN(dateObj.getTime())) return '—';
    const dd = String(dateObj.getDate()).padStart(2, '0');
    const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
    const yy = String(dateObj.getFullYear()).slice(-2);
    return `${dd}/${mm}/${yy}`;
  };

  const classification = classifyOrderStatusResult(orderStatusData);
  const isConfirmed = classification.isConfirmed;

  const displayOrderId = orderStatusData?.orderId || boundOrderId || '—';
  const displayDate = formatDate(orderStatusData?.paidAt || orderStatusData?.createdAt);
  const displayTotal =
    orderStatusData?.amountPaise !== undefined
      ? formatPaiseToInr(orderStatusData.amountPaise)
      : orderStatusData?.amount
        ? formatPaiseToInr(priceToPaise(orderStatusData.amount))
        : '—';
  const displayShipping =
    orderStatusData?.shippingPaise !== null && orderStatusData?.shippingPaise !== undefined
      ? formatPaiseToInr(orderStatusData.shippingPaise)
      : null;

  return (
    <div className="min-h-screen bg-[#FFF9EE] flex flex-col font-sans">
      <Navbar />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="flex flex-col items-center gap-[32px] w-full max-w-[420px] p-[24px] rounded-[20px] border border-[rgba(92,80,64,0.20)] bg-white shadow-[0_10px_20px_0_rgba(0,0,0,0.10)]">
          {loading ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-[#3A332B] font-semibold text-base">Confirming order status...</p>
              <p className="text-xs text-[#5C5140]/75">
                Verifying persisted payment state with the server.
              </p>
            </div>
          ) : isSessionExpired ? (
            <div role="alert" className="py-6 text-center space-y-4">
              <h1 className="text-[#222222] text-[20px] font-semibold">Session Expired</h1>
              <p className="text-sm text-[#5C5140]/80">{fetchError}</p>
              <Link
                to="/signin?redirect=%2Forders%2Fhistory"
                className="flex w-full h-[48px] items-center justify-center rounded-[12px] bg-[#5C5140] text-white text-sm font-medium hover:bg-[#3A332B] transition-colors"
              >
                Sign in again
              </Link>
            </div>
          ) : fetchError || !boundOrderId ? (
            <div className="py-6 text-center space-y-4">
              <h1 className="text-[#222222] text-[20px] font-semibold">
                {boundOrderId ? 'Order status unavailable' : 'No order selected'}
              </h1>
              <p className="text-sm text-[#5C5140]/80">
                {fetchError || 'Please view your order history from your account.'}
              </p>
              <button
                type="button"
                onClick={() => navigate('/orders/history')}
                className="w-full h-[48px] rounded-[12px] bg-[#5C5140] text-white text-sm font-medium cursor-pointer"
              >
                View Order History
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-col justify-center items-center gap-[20px] self-stretch">
                <div className="flex flex-col items-center gap-[16px] text-center">
                  <img
                    src={isConfirmed ? '/PaymentSuccessIcon.svg' : '/PaymentFailedIcon.svg'}
                    alt={classification.title}
                    className="w-[120px] h-[100px] aspect-[6/5] object-contain select-none pointer-events-none"
                  />
                  <h1 className="text-center text-[#222222] font-['Inter',sans-serif] text-[20px] font-semibold leading-normal tracking-[-0.6px]">
                    {classification.title}
                  </h1>
                  {!isConfirmed && (
                    <p className="text-xs text-[#5C5140] max-w-[320px]">
                      {classification.description}
                    </p>
                  )}
                </div>

                <div className="self-stretch flex flex-col gap-3 pt-2 border-t border-[#E8E1D3]">
                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[rgba(0,0,0,0.54)]">Order ID</span>
                    <span
                      className="text-[#222222] font-medium text-right truncate max-w-[190px]"
                      title={displayOrderId}
                    >
                      {displayOrderId}
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[rgba(0,0,0,0.54)]">Status</span>
                    <span className="text-[#222222] font-medium text-right">
                      {orderStatusData?.paymentState || orderStatusData?.status || '—'}
                    </span>
                  </div>

                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[rgba(0,0,0,0.54)]">Date</span>
                    <span className="text-[#222222] font-medium text-right">{displayDate}</span>
                  </div>

                  {displayShipping !== null && (
                    <div className="flex justify-between items-center text-[14px]">
                      <span className="text-[rgba(0,0,0,0.54)]">Shipping</span>
                      <span className="text-[#222222] font-medium text-right">{displayShipping}</span>
                    </div>
                  )}

                  <div className="flex justify-between items-center text-[14px]">
                    <span className="text-[rgba(0,0,0,0.54)]">Total</span>
                    <span className="text-[#222222] font-semibold text-right">{displayTotal}</span>
                  </div>
                </div>
              </div>

              <div className="self-stretch flex flex-col gap-2.5">
                {!isConfirmed && (
                  <button
                    type="button"
                    onClick={loadPersistedOrderStatus}
                    className="flex h-[48px] px-[24px] justify-center items-center self-stretch rounded-[12px] border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] text-[15px] font-medium cursor-pointer"
                  >
                    Refresh Order Status
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigate('/orders/history')}
                  className="flex h-[51px] px-[24px] py-[16px] justify-center items-center self-stretch rounded-[12px] bg-[#5C5140] hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer border-none outline-none select-none"
                >
                  <span className="text-white text-[16px] font-normal">
                    View My Orders
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </main>

      <Footer />
    </div>
  );
}
