import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import toast from 'react-hot-toast';
import {
  FIXED_SHIPPING_PAISE,
  INDIAN_STATES_AND_UTS,
  buildCheckoutQuoteFromCart,
  formatPaiseToInr,
  formatVariantLabel,
  priceToPaise,
  validateShippingAddressForm,
} from '../utils/cartHelpers';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
  readSessionToken,
  subscribeSessionChanges,
} from '../utils/sessionManager';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';
const fallbackRazorpayKeyId = import.meta.env.VITE_RAZORPAY_KEY_ID || '';

const majorIndianCities = [
  'Mumbai', 'Delhi', 'Bengaluru', 'Hyderabad', 'Ahmedabad', 'Chennai', 'Kolkata', 'Surat', 'Pune',
  'Jaipur', 'Lucknow', 'Kanpur', 'Nagpur', 'Indore', 'Thane', 'Bhopal', 'Visakhapatnam',
];

function formatCountdown(expiresAtIso, nowMs) {
  if (!expiresAtIso) return null;
  const targetMs = new Date(expiresAtIso).getTime();
  if (!Number.isFinite(targetMs)) return null;
  const remainingSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return {
    remainingSec,
    expired: remainingSec === 0,
    formatted: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
  };
}

export default function Checkout() {
  const { cart, fetchCart } = useCart();
  const navigate = useNavigate();

  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [activeOrder, setActiveOrder] = useState(null);
  const [statusNotice, setStatusNotice] = useState(null);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [shippingAddress, setShippingAddress] = useState({
    recipientName: '',
    phone: '',
    flat: '',
    building: '',
    line2: '',
    pin: '',
    city: '',
    state: '',
  });
  const [touchedFields, setTouchedFields] = useState({});

  const inFlightSubmitRef = useRef(false);
  const isMountedRef = useRef(true);
  const idempotencyStateRef = useRef({ signature: null, key: null });

  const authToken = readSessionToken();

  useEffect(() => {
    isMountedRef.current = true;
    const unsubscribe = subscribeSessionChanges((event) => {
      if (event.type === 'expired') {
        setActiveOrder(null);
        setStatusNotice(null);
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        setSessionExpiredMessage(event.message || SESSION_EXPIRED_MESSAGE);
      } else if (event.type === 'signed_out') {
        setActiveOrder(null);
        setStatusNotice(null);
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        navigate('/signin?redirect=%2Fcheckout', { replace: true });
      }
    });
    return () => {
      isMountedRef.current = false;
      unsubscribe();
    };
  }, [navigate]);

  useEffect(() => {
    if (!authToken && !sessionExpiredMessage) {
      navigate('/signin?redirect=/checkout');
    }
  }, [authToken, navigate, sessionExpiredMessage]);

  const quoteSummary = useMemo(
    () => buildCheckoutQuoteFromCart(cart, FIXED_SHIPPING_PAISE),
    [cart]
  );

  const addressValidation = useMemo(
    () => validateShippingAddressForm(shippingAddress),
    [shippingAddress]
  );

  const requestSignature = useMemo(() => {
    return JSON.stringify({
      address: addressValidation.sanitized,
      quote: quoteSummary.expectedQuote,
    });
  }, [addressValidation.sanitized, quoteSummary.expectedQuote]);

  const getIdempotencyKeyForCurrentPayload = useCallback(() => {
    if (
      idempotencyStateRef.current.signature === requestSignature &&
      idempotencyStateRef.current.key
    ) {
      return idempotencyStateRef.current.key;
    }
    const nextKey = `chk_${crypto.randomUUID()}`;
    idempotencyStateRef.current = {
      signature: requestSignature,
      key: nextKey,
    };
    return nextKey;
  }, [requestSignature]);

  const handleCheckoutUnauthorized = useCallback((err, authContext) => {
    if (err?.response?.status !== 401 || !authContext?.token) {
      return { expired: false, stale: false };
    }
    const result = handleProtectedUnauthorized({
      requestToken: authContext.token,
      requestGeneration: authContext.generation,
      message: SESSION_EXPIRED_MESSAGE,
    });
    if (result.handled || result.alreadyExpired) {
      setActiveOrder(null);
      setStatusNotice(null);
      setIsProcessingPayment(false);
      inFlightSubmitRef.current = false;
      setSessionExpiredMessage(result.message || SESSION_EXPIRED_MESSAGE);
      return { expired: true, stale: false };
    }
    return { expired: false, stale: true };
  }, []);

  const loadActiveCheckout = useCallback(async () => {
    const authContext = captureAuthRequestContext();
    if (!authContext.token) return null;
    try {
      const res = await axios.get(`${backendUrl}/payments/checkout/active`, {
        headers: { Authorization: `Bearer ${authContext.token}` },
      });
      if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return null;
      const found = res.data?.activeOrder || null;
      setActiveOrder(found);
      return found;
    } catch (err) {
      if (!isMountedRef.current) return null;
      handleCheckoutUnauthorized(err, authContext);
      return null;
    }
  }, [handleCheckoutUnauthorized]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadActiveCheckout();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadActiveCheckout]);

  useEffect(() => {
    if (!activeOrder?.reservationExpiresAt) return undefined;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [activeOrder?.reservationExpiresAt]);

  const activeCountdown = formatCountdown(activeOrder?.reservationExpiresAt, nowMs);

  const syncOrderStatus = useCallback(
    async (orderId, { navigateOnFinal = true } = {}) => {
      const authContext = captureAuthRequestContext();
      if (!authContext.token || !orderId) return null;

      try {
        const res = await axios.get(
          `${backendUrl}/payments/orders/${encodeURIComponent(orderId)}/status?sync=1`,
          { headers: { Authorization: `Bearer ${authContext.token}` } }
        );
        if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return null;
        const orderData = res.data;

        if (orderData.paymentState === 'FINALIZED' || orderData.status === 'PAID') {
          await fetchCart();
          if (navigateOnFinal) {
            navigate(`/order-success?orderId=${encodeURIComponent(orderData.orderId)}`, {
              state: { orderId: orderData.orderId },
            });
          }
          return orderData;
        }

        if (orderData.paymentState === 'MANUAL_RESOLUTION_REQUIRED') {
          navigate(
            `/order-failed?orderId=${encodeURIComponent(orderData.orderId)}&reason=manual_resolution`,
            {
              state: {
                orderId: orderData.orderId,
                reason:
                  orderData.manualResolution?.userMessage ||
                  'Payment received; order requires assistance. Contact customer support for resolution.',
              },
            }
          );
          return orderData;
        }

        if (orderData.paymentState === 'EXPIRED') {
          setActiveOrder(null);
          setStatusNotice({
            kind: 'expired',
            title: 'Checkout reservation expired',
            message:
              'Your checkout hold expired before payment was completed. Available items remain in your basket.',
            orderId: orderData.orderId,
          });
          await fetchCart();
          return orderData;
        }

        setActiveOrder(orderData);
        if (
          orderData.paymentState === 'AUTHORIZED' ||
          orderData.paymentState === 'CAPTURED_PENDING_FINALIZATION'
        ) {
          setStatusNotice({
            kind: 'pending_verification',
            title: 'Payment verification pending',
            message:
              'Payment authorization/capture is awaiting final confirmation. Refresh status shortly before starting another checkout.',
            orderId: orderData.orderId,
          });
        }
        return orderData;
      } catch (err) {
        if (!isMountedRef.current) return null;
        handleCheckoutUnauthorized(err, authContext);
        return null;
      }
    },
    [fetchCart, handleCheckoutUnauthorized, navigate]
  );

  // Auto-poll briefly when payment verification is pending
  useEffect(() => {
    if (statusNotice?.kind !== 'pending_verification' || !statusNotice?.orderId) {
      return undefined;
    }
    let polls = 0;
    const pollTimer = setInterval(async () => {
      polls += 1;
      const updated = await syncOrderStatus(statusNotice.orderId);
      if (
        polls >= 5 ||
        !updated ||
        updated.paymentState === 'FINALIZED' ||
        updated.paymentState === 'MANUAL_RESOLUTION_REQUIRED' ||
        updated.paymentState === 'EXPIRED'
      ) {
        clearInterval(pollTimer);
      }
    }, 3000);
    return () => clearInterval(pollTimer);
  }, [statusNotice, syncOrderStatus]);

  const openRazorpayCheckout = useCallback(
    (orderResponseData, capturedAuthContext) => {
      const capturedSessionToken = capturedAuthContext?.token || capturedAuthContext;
      const authContext =
        typeof capturedAuthContext === 'object' && capturedAuthContext?.token
          ? capturedAuthContext
          : captureAuthRequestContext(capturedSessionToken);

      if (!window.Razorpay) {
        toast.error('Payment gateway script is currently unavailable.');
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        return;
      }

      const publicKey = orderResponseData.keyId || fallbackRazorpayKeyId;
      if (!publicKey || !String(publicKey).startsWith('rzp_test_')) {
        toast.error('Razorpay Test Mode key is not configured.');
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        return;
      }

      const amountPaise = Number.isInteger(orderResponseData.amountPaise)
        ? orderResponseData.amountPaise
        : Number.isInteger(orderResponseData.amount)
          ? orderResponseData.amount
          : priceToPaise(orderResponseData.amount);

      const razorpayOptions = {
        key: publicKey,
        amount: amountPaise,
        currency: orderResponseData.currency || 'INR',
        name: 'Coloured Corners',
        description: 'Secure Test Mode Checkout',
        order_id: orderResponseData.rzpOrderId,

        handler: async function (paymentResponse) {
          // Guard against stale callbacks after session change or unmount
          if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
            return;
          }

          setStatusNotice({
            kind: 'pending_verification',
            title: 'Verifying payment...',
            message: 'Confirming captured payment status with the server.',
            orderId: orderResponseData.orderId,
          });

          try {
            const verifyRes = await axios.post(
              `${backendUrl}/payments/verify`,
              {
                rzpOrderId: paymentResponse.razorpay_order_id,
                rzpPaymentId: paymentResponse.razorpay_payment_id,
                rzpSig: paymentResponse.razorpay_signature,
                orderId: orderResponseData.orderId,
              },
              { headers: { Authorization: `Bearer ${authContext.token}` } }
            );

            if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
              return;
            }

            if (verifyRes.status === 200 && verifyRes.data?.finalized) {
              await fetchCart();
              navigate(`/order-success?orderId=${encodeURIComponent(orderResponseData.orderId)}`, {
                state: { orderId: orderResponseData.orderId },
              });
              return;
            }

            if (verifyRes.status === 202 || verifyRes.data?.verificationPending) {
              setStatusNotice({
                kind: 'pending_verification',
                title: 'Payment verification pending',
                message:
                  verifyRes.data?.message ||
                  'Your payment was authorized and is awaiting capture confirmation.',
                orderId: orderResponseData.orderId,
              });
              setIsProcessingPayment(false);
              inFlightSubmitRef.current = false;
              return;
            }
          } catch (verificationError) {
            if (!isMountedRef.current) {
              return;
            }
            const authOutcome = handleCheckoutUnauthorized(verificationError, authContext);
            if (authOutcome.expired || authOutcome.stale) {
              return;
            }
            if (!isAuthContextCurrent(authContext)) {
              return;
            }

            const status = verificationError?.response?.status;
            const data = verificationError?.response?.data || {};

            if (status === 409 && data.manualResolutionRequired) {
              navigate(
                `/order-failed?orderId=${encodeURIComponent(orderResponseData.orderId)}&reason=manual_resolution`,
                {
                  state: {
                    orderId: orderResponseData.orderId,
                    reason:
                      data.message ||
                      'Payment received; order requires assistance. Contact customer support for resolution.',
                  },
                }
              );
              return;
            }

            if (status === 402 || data.failed) {
              navigate(
                `/order-failed?orderId=${encodeURIComponent(orderResponseData.orderId)}&reason=payment_failed`,
                {
                  state: {
                    orderId: orderResponseData.orderId,
                    reason: data.message || 'Payment attempt failed.',
                  },
                }
              );
              return;
            }

            if (status === 400 && /signature/i.test(data.message || '')) {
              navigate(
                `/order-failed?orderId=${encodeURIComponent(orderResponseData.orderId)}&reason=invalid_signature`,
                {
                  state: {
                    orderId: orderResponseData.orderId,
                    reason: 'Payment signature verification failed.',
                  },
                }
              );
              return;
            }

            // Network error, timeout, or 503 awaiting gateway confirmation:
            // NEVER mislabel as invalid signature or failed payment!
            setStatusNotice({
              kind: 'pending_verification',
              title: 'Payment verification pending',
              message:
                data.message ||
                'Unable to reach verification server immediately. Checking persisted order status...',
              orderId: orderResponseData.orderId,
            });
            setIsProcessingPayment(false);
            inFlightSubmitRef.current = false;
            await syncOrderStatus(orderResponseData.orderId);
            return;
          }
        },

        modal: {
          ondismiss: () => {
            if (!isMountedRef.current || localStorage.getItem('token') !== capturedSessionToken) {
              return;
            }
            setIsProcessingPayment(false);
            inFlightSubmitRef.current = false;
            setStatusNotice({
              kind: 'dismissed',
              title: 'Payment window closed',
              message:
                'You closed the Razorpay window before completing payment. Your checkout reservation remains held until expiry — you can resume payment below.',
              orderId: orderResponseData.orderId,
            });
            loadActiveCheckout();
          },
        },
        theme: { color: '#5C5140' },
      };

      const razorpayInstance = new window.Razorpay(razorpayOptions);
      razorpayInstance.on('payment.failed', function (failedResponse) {
        if (!isMountedRef.current || localStorage.getItem('token') !== capturedSessionToken) {
          return;
        }
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        const failureReason =
          failedResponse?.error?.description || 'Payment attempt failed.';
        navigate(
          `/order-failed?orderId=${encodeURIComponent(orderResponseData.orderId)}&reason=payment_failed`,
          {
            state: {
              orderId: orderResponseData.orderId,
              reason: failureReason,
            },
          }
        );
      });

      razorpayInstance.open();
    },
    [fetchCart, handleCheckoutUnauthorized, loadActiveCheckout, navigate, syncOrderStatus]
  );

  const handlePaymentSubmission = async () => {
    if (inFlightSubmitRef.current || isProcessingPayment) return;

    setTouchedFields({
      recipientName: true,
      phone: true,
      flat: true,
      building: true,
      pin: true,
      city: true,
      state: true,
    });

    if (quoteSummary.hasUnavailableItems) {
      toast.error('Please remove unavailable items from your basket first.');
      return;
    }
    if (!addressValidation.isValid) {
      toast.error('Please fix the highlighted shipping details.');
      return;
    }

    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      toast.error('Please sign in to continue.');
      navigate('/signin?redirect=/checkout');
      return;
    }

    inFlightSubmitRef.current = true;
    setIsProcessingPayment(true);
    setStatusNotice(null);

    try {
      const idempotencyKey = getIdempotencyKeyForCurrentPayload();
      const { data: orderResponseData } = await axios.post(
        `${backendUrl}/payments/checkout`,
        {
          shippingAddress: addressValidation.sanitized,
          idempotencyKey,
          expectedQuote: quoteSummary.expectedQuote,
        },
        { headers: { Authorization: `Bearer ${authContext.token}` } }
      );

      if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;

      if (orderResponseData.alreadyFinalized || orderResponseData.paymentState === 'FINALIZED') {
        await fetchCart();
        navigate(`/order-success?orderId=${encodeURIComponent(orderResponseData.orderId)}`, {
          state: { orderId: orderResponseData.orderId },
        });
        return;
      }

      setActiveOrder(orderResponseData);
      openRazorpayCheckout(orderResponseData, authContext);
    } catch (checkoutError) {
      if (!isMountedRef.current) return;
      const authOutcome = handleCheckoutUnauthorized(checkoutError, authContext);
      if (authOutcome.expired || authOutcome.stale) {
        return;
      }
      if (!isAuthContextCurrent(authContext)) return;

      const status = checkoutError?.response?.status;
      const errData = checkoutError?.response?.data || {};

      if (status === 409 && errData.code === 'BASKET_CHANGED') {
        await fetchCart();
        setStatusNotice({
          kind: 'basket_changed',
          title: 'Basket or price updated',
          message:
            errData.message ||
            'Your basket items or prices changed since loading checkout. Please review the updated summary before paying.',
        });
        toast.error('Your basket changed. Please review the updated total.');
      } else if (status === 503 && errData.recoverable && errData.orderId) {
        setStatusNotice({
          kind: 'uncertain_provider',
          title: 'Checkout recovery needed',
          message:
            errData.message ||
            'Your inventory reservation was created, but Razorpay confirmation timed out. Recover status before retrying.',
          orderId: errData.orderId,
        });
        await loadActiveCheckout();
        toast.error('Gateway confirmation interrupted. Use Recover Checkout below.');
      } else {
        setStatusNotice({
          kind: 'validation_failed',
          title: 'Checkout could not start',
          message: errData.message || 'Failed to initiate checkout. Please try again.',
        });
        toast.error(errData.message || 'Failed to initiate checkout.');
      }
      setIsProcessingPayment(false);
      inFlightSubmitRef.current = false;
    }
  };

  const handleRecoverActiveOrder = async () => {
    if (!activeOrder?.orderId || inFlightSubmitRef.current) return;
    const authContext = captureAuthRequestContext();
    if (!authContext.token) return;

    inFlightSubmitRef.current = true;
    setIsProcessingPayment(true);
    try {
      const res = await axios.post(
        `${backendUrl}/payments/checkout/${encodeURIComponent(activeOrder.orderId)}/recover`,
        {},
        { headers: { Authorization: `Bearer ${authContext.token}` } }
      );
      if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;
      const data = res.data;
      if (data.alreadyFinalized || data.paymentState === 'FINALIZED') {
        await fetchCart();
        navigate(`/order-success?orderId=${encodeURIComponent(data.orderId)}`, {
          state: { orderId: data.orderId },
        });
        return;
      }
      setActiveOrder(data);
      setStatusNotice(null);
      if (data.rzpOrderId && data.paymentState === 'AWAITING_PAYMENT') {
        openRazorpayCheckout(data, authContext);
      } else {
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      const authOutcome = handleCheckoutUnauthorized(err, authContext);
      if (authOutcome.expired || authOutcome.stale) {
        return;
      }
      if (!isAuthContextCurrent(authContext)) return;
      const errData = err?.response?.data || {};
      const msg = errData?.message || 'Unable to recover checkout right now.';
      toast.error(msg);
      if (errData?.providerOrderUnconfirmed) {
        setStatusNotice({
          kind: 'uncertain_provider',
          title: 'Gateway order not yet confirmed',
          message: msg,
          orderId: activeOrder.orderId,
        });
      }
      setIsProcessingPayment(false);
      inFlightSubmitRef.current = false;
      await syncOrderStatus(activeOrder.orderId);
    }
  };

  const handleResumeActivePayment = () => {
    if (!activeOrder || !activeOrder.rzpOrderId || isProcessingPayment) return;
    const authContext = captureAuthRequestContext();
    if (!authContext.token) return;
    inFlightSubmitRef.current = true;
    setIsProcessingPayment(true);
    openRazorpayCheckout(activeOrder, authContext);
  };

  const handleFieldChange = (field, value) => {
    setShippingAddress((prev) => ({ ...prev, [field]: value }));
    setTouchedFields((prev) => ({ ...prev, [field]: true }));
  };

  if (sessionExpiredMessage) {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex flex-col font-inter">
        <Navbar />
        <main className="flex-1 flex items-center justify-center px-4 py-16">
          <section
            role="alert"
            className="max-w-lg w-full rounded-2xl border border-[#DBD0BC] bg-white p-6 sm:p-8 text-center shadow-xs"
          >
            <h1 className="font-instrument text-[32px] text-[#3A332B] leading-tight">
              Session Expired
            </h1>
            <p className="font-inter text-sm text-[#5C5140] mt-3 leading-relaxed">
              {sessionExpiredMessage}
            </p>
            <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
              <Link
                to="/signin?redirect=%2Fcheckout"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors"
              >
                Sign in again
              </Link>
              <Link
                to="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors"
              >
                Back to Shop
              </Link>
            </div>
          </section>
        </main>
        <Footer />
      </div>
    );
  }

  if (cart.length === 0 && !activeOrder) {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex flex-col font-inter">
        <Navbar />
        <div className="flex-1 flex flex-col items-center justify-center text-center px-4 py-16">
          <h2 className="font-instrument text-3xl text-[#3A332B] mb-3">Your basket is empty</h2>
          <p className="text-sm text-[#5C5140]/80 mb-6">
            Add handcrafted pieces from our collection before checking out.
          </p>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="px-6 py-3 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer"
          >
            Return to Store
          </button>
        </div>
        <Footer />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] font-inter flex flex-col">
      <Navbar />
      <main className="flex-1 w-full max-w-[1140px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h1 className="font-instrument text-3xl sm:text-4xl text-[#3A332B]">Checkout</h1>
            <p className="text-sm text-[#5C5140]/80 mt-1">
              Inventory is reserved for 15 minutes once you proceed to payment.
            </p>
          </div>
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#FAF4E8] border border-[#DBD0BC] text-xs font-medium text-[#5C5140]">
            Razorpay Test Mode
          </span>
        </div>

        {/* Status / Error / Pending Notice Banner */}
        {statusNotice && (
          <div
            data-testid="checkout-status-notice"
            className={`mb-6 p-4 rounded-xl border text-sm ${
              statusNotice.kind === 'pending_verification'
                ? 'bg-[#FAF4E8] border-[#5C5140]/40 text-[#3A332B]'
                : statusNotice.kind === 'dismissed'
                  ? 'bg-[#FAF4E8] border-[#DBD0BC] text-[#5C5140]'
                  : 'bg-[#FDF5F3] border-[#9A3424]/40 text-[#9A3424]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-semibold">{statusNotice.title}</p>
                <p className="text-xs mt-1 opacity-90">{statusNotice.message}</p>
              </div>
              {statusNotice.orderId && (
                <button
                  type="button"
                  onClick={() => syncOrderStatus(statusNotice.orderId)}
                  className="px-3.5 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer"
                >
                  Check Order Status
                </button>
              )}
            </div>
          </div>
        )}

        {/* Active Pending Checkout Recovery / Resume Card */}
        {activeOrder && (
          <div
            data-testid="active-checkout-banner"
            className="mb-6 p-4 sm:p-5 rounded-xl bg-white border border-[#DBD0BC] shadow-xs"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-[#5C5140]">
                    Active Checkout Session
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-[#FAF4E8] border border-[#DBD0BC] text-[#3A332B] font-medium">
                    {activeOrder.paymentState}
                  </span>
                  {activeCountdown && (
                    <span className="text-xs font-medium text-[#5C5140]">
                      {activeCountdown.expired
                        ? 'Hold elapsed — refreshing...'
                        : `Hold expires in ${activeCountdown.formatted}`}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#5C5140]/80 mt-1 truncate">
                  Order ID: <span className="font-mono">{activeOrder.orderId}</span> · Total:{' '}
                  <strong className="text-[#3A332B]">
                    {formatPaiseToInr(activeOrder.amountPaise ?? priceToPaise(activeOrder.amount))}
                  </strong>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {activeOrder.paymentState === 'AWAITING_PAYMENT' && activeOrder.rzpOrderId && (
                  <button
                    type="button"
                    onClick={handleResumeActivePayment}
                    disabled={isProcessingPayment}
                    className="px-4 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer disabled:opacity-50"
                  >
                    Resume Payment
                  </button>
                )}
                {(activeOrder.paymentState === 'PROVIDER_ORDER_UNCERTAIN' ||
                  activeOrder.paymentState === 'INITIATED') && (
                  <button
                    type="button"
                    onClick={handleRecoverActiveOrder}
                    disabled={isProcessingPayment}
                    className="px-4 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer disabled:opacity-50"
                  >
                    Recover Checkout Status
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => syncOrderStatus(activeOrder.orderId)}
                  className="px-3.5 py-2 rounded-lg border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] text-xs font-medium hover:bg-[#E8E1D3] cursor-pointer"
                >
                  Refresh Status
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-col lg:flex-row gap-8 items-start">
          {/* LEFT COLUMN: Manual Shipping Form */}
          <section className="flex-1 w-full bg-white p-6 sm:p-8 rounded-2xl border border-[#E8E1D3] shadow-xs">
            <h2 className="font-instrument text-2xl text-[#3A332B] mb-5">Shipping Details</h2>

            <div className="flex flex-col gap-4">
              <div>
                <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                  Recipient Full Name *
                </label>
                <input
                  required
                  name="recipientName"
                  placeholder="Full name for delivery"
                  value={shippingAddress.recipientName}
                  onChange={(e) => handleFieldChange('recipientName', e.target.value)}
                  className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none"
                />
                {touchedFields.recipientName && addressValidation.errors.recipientName && (
                  <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.recipientName}</p>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-4">
                <div className="w-full sm:w-1/3">
                  <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                    Flat / Floor No. *
                  </label>
                  <input
                    required
                    name="flat"
                    placeholder="e.g. 12A"
                    value={shippingAddress.flat}
                    onChange={(e) => handleFieldChange('flat', e.target.value)}
                    className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none"
                  />
                  {touchedFields.flat && addressValidation.errors.flat && (
                    <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.flat}</p>
                  )}
                </div>

                <div className="flex-1">
                  <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                    Building / Street Name *
                  </label>
                  <input
                    required
                    name="building"
                    placeholder="Building, Society, or Street"
                    value={shippingAddress.building}
                    onChange={(e) => handleFieldChange('building', e.target.value)}
                    className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none"
                  />
                  {touchedFields.building && addressValidation.errors.building && (
                    <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.building}</p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                  Landmark / Area (Optional)
                </label>
                <input
                  name="line2"
                  placeholder="Additional address details"
                  value={shippingAddress.line2}
                  onChange={(e) => handleFieldChange('line2', e.target.value)}
                  className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none"
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-4">
                <div className="w-full sm:w-36 shrink-0">
                  <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                    6-Digit PIN Code *
                  </label>
                  <input
                    required
                    name="pin"
                    maxLength={6}
                    inputMode="numeric"
                    placeholder="400001"
                    value={shippingAddress.pin}
                    onChange={(e) => handleFieldChange('pin', e.target.value.replace(/\D/g, ''))}
                    className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none"
                  />
                  {touchedFields.pin && addressValidation.errors.pin && (
                    <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.pin}</p>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                    City *
                  </label>
                  <input
                    required
                    name="city"
                    list="indian-cities"
                    placeholder="City"
                    value={shippingAddress.city}
                    onChange={(e) => handleFieldChange('city', e.target.value)}
                    className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none"
                  />
                  <datalist id="indian-cities">
                    {majorIndianCities.map((city) => (
                      <option key={city} value={city} />
                    ))}
                  </datalist>
                  {touchedFields.city && addressValidation.errors.city && (
                    <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.city}</p>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                    State / UT *
                  </label>
                  <select
                    name="state"
                    value={shippingAddress.state}
                    onChange={(e) => handleFieldChange('state', e.target.value)}
                    className="w-full p-3 bg-[#FFF9EE] border border-[#DBD0BC] rounded-lg text-sm text-[#3A332B] focus:border-[#5C5140] focus:outline-none cursor-pointer"
                  >
                    <option value="">Select State</option>
                    {INDIAN_STATES_AND_UTS.map((state) => (
                      <option key={state} value={state}>
                        {state}
                      </option>
                    ))}
                  </select>
                  {touchedFields.state && addressValidation.errors.state && (
                    <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.state}</p>
                  )}
                </div>
              </div>

              <div className="border-t border-[#E8E1D3] pt-4 mt-1">
                <label className="block text-xs font-medium text-[#5C5140] mb-1.5">
                  Mobile Contact Number *
                </label>
                <div className="flex gap-3">
                  <span className="px-3.5 py-3 bg-[#FAF4E8] border border-[#DBD0BC] rounded-lg text-sm text-[#5C5140] select-none shrink-0">
                    +91
                  </span>
                  <input
                    required
                    name="phone"
                    maxLength={10}
                    inputMode="numeric"
                    placeholder="10-digit mobile number"
                    value={shippingAddress.phone}
                    onChange={(e) => handleFieldChange('phone', e.target.value.replace(/\D/g, ''))}
                    className={`flex-1 min-w-0 p-3 bg-[#FFF9EE] border rounded-lg text-sm text-[#3A332B] focus:outline-none transition-colors ${
                      touchedFields.phone && addressValidation.errors.phone
                        ? 'border-[#9A3424] focus:border-[#9A3424]'
                        : 'border-[#DBD0BC] focus:border-[#5C5140]'
                    }`}
                  />
                </div>
                {touchedFields.phone && addressValidation.errors.phone && (
                  <p className="text-xs text-[#9A3424] mt-1">{addressValidation.errors.phone}</p>
                )}
                <p className="text-[11px] text-[#5C5140]/70 mt-2">
                  Shipping country: India (Standard flat-rate ₹50 delivery).
                </p>
              </div>
            </div>
          </section>

          {/* RIGHT COLUMN: Authoritative Order Summary */}
          <aside className="w-full lg:w-[390px] bg-white p-6 sm:p-8 rounded-2xl border border-[#E8E1D3] shadow-xs">
            <h2 className="font-instrument text-2xl text-[#3A332B] border-b border-[#E8E1D3] pb-3 mb-5">
              Order Summary
            </h2>

            <div className="flex flex-col gap-4 mb-6">
              {cart.map((cartItem) => {
                const lineKey = cartItem.cartItemId || cartItem.id || cartItem.product?.id;
                const unitPaise = Number.isInteger(cartItem.unitPricePaise)
                  ? cartItem.unitPricePaise
                  : priceToPaise(cartItem.unitPrice ?? cartItem.product?.price);
                const linePaise = unitPaise * cartItem.qty;
                const variantLabel = formatVariantLabel(cartItem.variant);

                return (
                  <div key={lineKey} className="flex justify-between text-sm gap-3">
                    <div className="min-w-0">
                      <span className="font-medium text-[#3A332B] block truncate">
                        {cartItem.qty}× {cartItem.product?.name || 'Item'}
                      </span>
                      {variantLabel && (
                        <span className="text-xs text-[#5C5140] block">{variantLabel}</span>
                      )}
                      <span className="text-[11px] text-[#5C5140]/75 block">
                        {formatPaiseToInr(unitPaise)} each
                      </span>
                      {cartItem.isAvailable === false && (
                        <span className="text-xs text-[#9A3424] block mt-0.5">
                          {cartItem.unavailableReason || 'Unavailable'}
                        </span>
                      )}
                    </div>
                    <span className="font-semibold text-[#3A332B] shrink-0">
                      {formatPaiseToInr(linePaise)}
                    </span>
                  </div>
                );
              })}
            </div>

            {quoteSummary.hasUnavailableItems && (
              <div className="mb-5 p-3 rounded-lg bg-[#FDF5F3] border border-[#9A3424]/30 text-[#9A3424] text-xs">
                Some items in your basket are unavailable. Please update or remove them before checking out.
              </div>
            )}

            <div className="border-t border-[#E8E1D3] pt-4 space-y-2.5 text-sm mb-6">
              <div className="flex justify-between text-[#5C5140]">
                <span>Subtotal</span>
                <span className="font-medium text-[#3A332B]" data-testid="checkout-subtotal">
                  {quoteSummary.subtotalFormatted}
                </span>
              </div>
              <div className="flex justify-between text-[#5C5140]">
                <span>Shipping (Flat Rate)</span>
                <span className="font-medium text-[#3A332B]" data-testid="checkout-shipping">
                  {quoteSummary.shippingFormatted}
                </span>
              </div>
              <div className="flex justify-between items-center border-t border-[#E8E1D3] pt-3 text-base">
                <span className="font-semibold text-[#3A332B]">Total Payable</span>
                <span
                  className="font-instrument text-2xl font-bold text-[#3A332B]"
                  data-testid="checkout-total"
                >
                  {quoteSummary.totalFormatted}
                </span>
              </div>
            </div>

            <button
              type="button"
              data-testid="checkout-pay-button"
              onClick={handlePaymentSubmission}
              disabled={
                isProcessingPayment ||
                !addressValidation.isValid ||
                quoteSummary.hasUnavailableItems ||
                cart.length === 0
              }
              className={`w-full py-3.5 px-5 rounded-[10px] text-[15px] font-medium transition-all ${
                isProcessingPayment ||
                !addressValidation.isValid ||
                quoteSummary.hasUnavailableItems ||
                cart.length === 0
                  ? 'bg-[#DBD0BC] text-[#5C5140]/60 cursor-not-allowed'
                  : 'bg-[#5C5140] hover:bg-[#3A332B] text-[#FFF9EE] cursor-pointer shadow-sm'
              }`}
            >
              {isProcessingPayment
                ? 'Processing...'
                : quoteSummary.hasUnavailableItems
                  ? 'Resolve Unavailable Items First'
                  : !addressValidation.isValid
                    ? 'Complete Shipping Details to Pay'
                    : `Pay ${quoteSummary.totalFormatted} (Test Mode)`}
            </button>
          </aside>
        </div>
      </main>
      <Footer />
    </div>
  );
}
