import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import {
  classifyCustomerOrderHistoryPresentation,
  formatOrderItemDisplayFrontend,
  formatPaiseToInr,
  priceToPaise,
} from '../utils/cartHelpers';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  getSafeErrorLogInfo,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
  notifyExternalTokenChange,
  readSessionToken,
  subscribeSessionChanges,
} from '../utils/sessionManager';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

const FALLBACK_IMAGE_DATA_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="#222"/><path d="M28 64l14-16 10 11 10-12 16 17H28z" fill="#444"/><circle cx="37" cy="36" r="6" fill="#555"/></svg>'
  );

const BADGE_STYLES = {
  success: 'text-green-400 bg-green-500/10 border-green-500/25',
  warning: 'text-amber-300 bg-amber-500/10 border-amber-500/25',
  info: 'text-blue-400 bg-blue-500/10 border-blue-500/25',
  danger: 'text-red-400 bg-red-500/10 border-red-500/25',
  neutral: 'text-gray-300 bg-gray-500/10 border-gray-500/25',
};

export default function OrderHistory() {
  const navigate = useNavigate();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(() => Boolean(readSessionToken()));
  const [error, setError] = useState('');
  const [errorKind, setErrorKind] = useState(null); // 'expired' | 'transient' | null

  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef(null);

  const cancelInFlight = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const loadOrderHistory = useCallback(async () => {
    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      cancelInFlight();
      setOrders([]);
      setError('');
      setErrorKind(null);
      setLoading(false);
      navigate('/signin?redirect=%2Forders%2Fhistory', { replace: true });
      return;
    }

    cancelInFlight();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setLoading(true);
    setError('');
    setErrorKind(null);

    try {
      const res = await axios.get(`${backendUrl}/orders/history`, {
        headers: { Authorization: `Bearer ${authContext.token}` },
        signal: controller.signal,
      });

      if (
        !isMountedRef.current ||
        requestSeq !== requestSeqRef.current ||
        !isAuthContextCurrent(authContext)
      ) {
        return;
      }

      setOrders(Array.isArray(res.data) ? res.data : []);
      setError('');
      setErrorKind(null);
    } catch (err) {
      if (
        axios.isCancel?.(err) ||
        err?.code === 'ERR_CANCELED' ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError'
      ) {
        return;
      }

      if (!isMountedRef.current || requestSeq !== requestSeqRef.current) {
        return;
      }

      if (err?.response?.status === 401) {
        const result = handleProtectedUnauthorized({
          requestToken: authContext.token,
          requestGeneration: authContext.generation,
          message: SESSION_EXPIRED_MESSAGE,
        });
        if (result.handled || result.alreadyExpired) {
          setOrders([]);
          setError(result.message || SESSION_EXPIRED_MESSAGE);
          setErrorKind('expired');
        }
        return;
      }

      if (!isAuthContextCurrent(authContext)) {
        return;
      }

      console.error('Error loading order history:', getSafeErrorLogInfo(err));
      setError(
        err?.response?.data?.message || 'Could not load your order history. Please try again.'
      );
      setErrorKind('transient');
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isMountedRef.current && requestSeq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [cancelInFlight, navigate]);

  useEffect(() => {
    isMountedRef.current = true;
    const timer = setTimeout(() => {
      void loadOrderHistory();
    }, 0);

    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      cancelInFlight();
    };
  }, [cancelInFlight, loadOrderHistory]);

  useEffect(() => {
    const unsubscribe = subscribeSessionChanges((event) => {
      cancelInFlight();
      requestSeqRef.current += 1;

      if (event.type === 'expired') {
        setOrders([]);
        setLoading(false);
        setError(event.message || SESSION_EXPIRED_MESSAGE);
        setErrorKind('expired');
        return;
      }

      if (event.type === 'signed_out') {
        setOrders([]);
        setLoading(false);
        setError('');
        setErrorKind(null);
        navigate('/signin?redirect=%2Forders%2Fhistory', { replace: true });
        return;
      }

      if (event.type === 'changed') {
        setOrders([]);
        setError('');
        setErrorKind(null);
        void loadOrderHistory();
      }
    });

    const handleStorageChange = (event) => {
      if (event.key === 'token' || event.key === null) {
        notifyExternalTokenChange(readSessionToken(), { dedupe: true });
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [cancelInFlight, loadOrderHistory, navigate]);

  return (
    <div className="min-h-screen bg-[#0A0A0A] text-white font-sans flex flex-col">
      <Navbar />
      <main className="flex-1 w-full p-6 max-w-[1000px] mx-auto pt-12">
        <h1 className="text-3xl font-bold tracking-tight">Your Order History</h1>
        <p className="text-gray-400 mt-2 mb-8">
          Track status, view receipts, and manage your historical purchases.
        </p>

        {loading ? (
          <div className="space-y-4">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="h-32 bg-white/5 rounded-xl animate-pulse border border-[#333]" />
            ))}
          </div>
        ) : error ? (
          errorKind === 'expired' ? (
            <section
              role="alert"
              className="p-6 rounded-xl bg-white/5 border border-[#444] text-center max-w-lg mx-auto"
            >
              <h2 className="text-xl font-semibold text-white">Session Expired</h2>
              <p className="text-sm text-gray-300 mt-2">{error}</p>
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <Link
                  to="/signin?redirect=%2Forders%2Fhistory"
                  className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg bg-[#FFF9EE] text-[#3A332B] text-sm font-medium hover:bg-[#DBD0BC] transition-colors"
                >
                  Sign in again
                </Link>
                <Link
                  to="/dashboard"
                  className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg border border-[#444] text-gray-200 text-sm font-medium hover:bg-white/10 transition-colors"
                >
                  Back to Shop
                </Link>
              </div>
            </section>
          ) : (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-900/20 border border-red-900 text-red-300 flex flex-wrap items-center justify-between gap-3"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void loadOrderHistory()}
                className="px-4 py-1.5 rounded-lg border border-red-400/40 bg-red-950/40 text-red-200 text-sm font-medium hover:bg-red-900/40 cursor-pointer"
              >
                Try Again
              </button>
            </div>
          )
        ) : orders.length === 0 ? (
          <div className="text-center py-16 border border-dashed border-[#333] rounded-xl bg-white/5">
            <p className="text-gray-500 text-lg">You haven&apos;t placed any orders yet.</p>
          </div>
        ) : (
          <div className="space-y-6">
            {orders.map((order) => {
              const pres = classifyCustomerOrderHistoryPresentation(order);
              const totalFormatted = formatPaiseToInr(priceToPaise(order.amount));
              const subtotalFormatted =
                order.subtotal !== null && order.subtotal !== undefined && Number(order.subtotal) > 0
                  ? formatPaiseToInr(priceToPaise(order.subtotal))
                  : null;
              const shippingFormatted =
                order.shippingAmount !== null && order.shippingAmount !== undefined
                  ? formatPaiseToInr(priceToPaise(order.shippingAmount))
                  : null;

              return (
                <div
                  key={order.id}
                  className="border border-[#333] bg-white/5 rounded-xl overflow-hidden shadow-xl transition-all duration-300 hover:border-gray-700"
                >
                  {/* Order Meta Header */}
                  <div className="bg-white/[0.02] border-b border-[#333] p-4 flex flex-wrap justify-between items-center gap-4 text-sm text-gray-400">
                    <div className="flex flex-wrap gap-6">
                      <div>
                        <p className="text-xs uppercase tracking-wider font-semibold text-gray-500">
                          Order Placed
                        </p>
                        <p className="mt-1 font-medium text-gray-300">
                          {new Date(order.createdAt).toLocaleDateString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs uppercase tracking-wider font-semibold text-gray-500">
                          Total Amount
                        </p>
                        <p className="mt-1 font-bold text-white">{totalFormatted}</p>
                      </div>
                      <div className="hidden sm:block">
                        <p className="text-xs uppercase tracking-wider font-semibold text-gray-500">
                          Order ID
                        </p>
                        <p className="mt-1 font-mono text-xs text-gray-400">{order.id}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {pres.isTestMode && (
                        <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold border border-amber-500/30 bg-amber-500/10 text-amber-300">
                          Test Mode
                        </span>
                      )}
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-bold border ${
                          BADGE_STYLES[pres.badgeTone] || BADGE_STYLES.neutral
                        }`}
                      >
                        {pres.badgeLabel}
                      </span>
                    </div>
                  </div>

                  {/* Fulfillment Progress Indicator & Separate Financial/Action Notice */}
                  {pres.showProgression && (
                    <div className="px-4 py-3 bg-white/[0.015] border-b border-[#222]">
                      <ol className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                        {pres.steps.map((stepLabel, idx) => {
                          const completed = idx <= pres.activeStepIndex;
                          const isCurrent = idx === pres.activeStepIndex;
                          return (
                            <li
                              key={stepLabel}
                              className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border ${
                                isCurrent
                                  ? 'border-green-500/40 bg-green-500/10 text-green-300 font-semibold'
                                  : completed
                                    ? 'border-[#333] bg-white/[0.03] text-gray-300'
                                    : 'border-[#222] bg-transparent text-gray-600'
                              }`}
                            >
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  completed ? 'bg-green-400' : 'bg-gray-700'
                                }`}
                              />
                              <span className="truncate">{stepLabel}</span>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}

                  {pres.summaryNotice && (
                    <div className="px-4 py-3 bg-white/[0.015] border-b border-[#222] flex flex-wrap items-center justify-between gap-3 text-xs text-gray-300">
                      <p>{pres.summaryNotice}</p>
                      {order.status === 'PENDING' &&
                        ['INITIATED', 'PROVIDER_ORDER_UNCERTAIN', 'AWAITING_PAYMENT'].includes(
                          order.paymentState
                        ) && (
                          <Link
                            to="/checkout"
                            className="px-3 py-1 rounded-md bg-white/10 border border-[#444] text-white font-medium hover:bg-white/15"
                          >
                            Resume Checkout
                          </Link>
                        )}
                    </div>
                  )}

                  {/* Order Line Items (Snapshot-Aware) */}
                  <div className="p-4 divide-y divide-[#222]">
                    {(order.items || []).map((item) => {
                      const disp = formatOrderItemDisplayFrontend(item);
                      return (
                        <div
                          key={item.id}
                          className="flex gap-4 py-4 first:pt-0 last:pb-0 items-center justify-between"
                        >
                          <div className="flex gap-4 items-center min-w-0">
                            <img
                              src={disp.imageUrl || FALLBACK_IMAGE_DATA_URL}
                              alt={disp.name}
                              onError={(e) => {
                                if (e.currentTarget.dataset.fallbackApplied !== '1') {
                                  e.currentTarget.dataset.fallbackApplied = '1';
                                  e.currentTarget.src = FALLBACK_IMAGE_DATA_URL;
                                }
                              }}
                              className="w-16 h-16 object-cover rounded-lg border border-[#333] bg-[#111] shrink-0"
                            />
                            <div className="min-w-0">
                              <h2 className="font-semibold text-base text-white truncate">
                                {disp.name}
                              </h2>
                              {(disp.variantLabel || disp.category) && (
                                <p className="text-xs text-gray-400 mt-0.5">
                                  {disp.variantLabel || disp.category}
                                  {disp.variantLabel && disp.category ? ` · ${disp.category}` : ''}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-gray-400 mt-1">
                                <span>
                                  Qty: <strong className="text-white">{disp.quantity}</strong> ×{' '}
                                  {disp.unitPriceFormatted}
                                </span>
                                {disp.sku && (
                                  <span className="font-mono text-gray-500">SKU: {disp.sku}</span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-semibold text-gray-100">
                              {disp.lineSubtotalFormatted}
                            </p>
                            <p className="text-[11px] text-gray-500 mt-0.5">
                              {disp.hasPurchaseSnapshot ? 'Purchase Snapshot' : 'Recorded Price'}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Persisted Totals Breakdown */}
                  <div className="bg-white/[0.02] px-4 py-3 border-t border-[#222] flex flex-wrap justify-between items-center gap-3 text-xs text-gray-400">
                    <div className="flex flex-wrap gap-4">
                      {subtotalFormatted && (
                        <span>
                          Subtotal: <strong className="text-gray-200">{subtotalFormatted}</strong>
                        </span>
                      )}
                      {shippingFormatted !== null && (
                        <span>
                          Shipping: <strong className="text-gray-200">{shippingFormatted}</strong>
                        </span>
                      )}
                    </div>
                    <span>
                      Order Total: <strong className="text-white text-sm">{totalFormatted}</strong>
                    </span>
                  </div>

                  {/* Logistics Tracking Row */}
                  {(order.carrier || order.trackingId) && (
                    <div className="bg-black/40 px-4 py-3 border-t border-[#222] flex flex-wrap gap-4 text-xs text-gray-400">
                      {order.carrier && (
                        <p>
                          🚚 <span className="font-semibold text-gray-300">Carrier:</span>{' '}
                          {order.carrier}
                        </p>
                      )}
                      {order.trackingId && (
                        <p>
                          📦 <span className="font-semibold text-gray-300">Tracking ID:</span>{' '}
                          <span className="font-mono text-gray-200">{order.trackingId}</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>
      <Footer />
    </div>
  );
}
