import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import DeliveryAddressForm from '../components/addresses/DeliveryAddressForm';
import CheckoutAddressSelector from '../components/addresses/CheckoutAddressSelector';
import toast from 'react-hot-toast';
import {
  FIXED_SHIPPING_PAISE,
  buildCheckoutQuoteFromCart,
  formatOrderItemDisplayFrontend,
  formatPaiseToInr,
  formatVariantLabel,
  priceToPaise,
  sanitizeShippingAddressInput,
  validateShippingAddressForm,
} from '../utils/cartHelpers';
import {
  MAX_PENDING_VERIFICATION_POLLS,
  classifySyncOrderOutcome,
  getActiveOrderActions,
  getCheckoutSurface,
  getHoldCountdownLabel,
  isOrderVerificationUnresolved,
  mergeActiveOrderUpdate,
  shouldPollPendingVerification,
} from '../utils/checkoutState';
import {
  classifyAddressApiError,
  createSavedAddress,
  listSavedAddresses,
  updateSavedAddress,
} from '../utils/addressApi';
import {
  EMPTY_SHIPPING_ADDRESS,
  MAX_SAVED_ADDRESSES,
  areShippingAddressesEqual,
  buildSaveAddressPayload,
  formatAddressLabel,
  formatFullAddressLines,
  normalizeShippingFieldsForForm,
  sortSavedAddresses,
  validateAddressLabelFields,
} from '../utils/addressHelpers';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  getSessionGeneration,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
  notifyExternalTokenChange,
  readSessionToken,
  subscribeSessionChanges,
} from '../utils/sessionManager';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';
const fallbackRazorpayKeyId = import.meta.env.VITE_RAZORPAY_KEY_ID || '';

const ALL_ADDRESS_TOUCHED = Object.freeze({
  labelType: true,
  customLabel: true,
  recipientName: true,
  phone: true,
  flat: true,
  building: true,
  line2: true,
  pin: true,
  city: true,
  state: true,
});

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

function isCanceledError(err) {
  return Boolean(
    axios.isCancel?.(err) ||
      err?.code === 'ERR_CANCELED' ||
      err?.name === 'CanceledError' ||
      err?.name === 'AbortError'
  );
}

function CheckoutAddressSummaryBlock({ shippingAddress, heading = null }) {
  if (!shippingAddress || typeof shippingAddress !== 'object') return null;
  const lines = formatFullAddressLines(shippingAddress);
  return (
    <div className="font-inter text-sm text-[#3A332B] space-y-0.5 min-w-0 [overflow-wrap:anywhere]">
      {heading && (
        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#5C5140]/80 mb-0.5">
          {heading}
        </p>
      )}
      <p className="font-semibold">{shippingAddress.recipientName}</p>
      <p className="text-[#5C5140]">{lines.streetLine}</p>
      {lines.line2 && <p className="text-[#5C5140]">{lines.line2}</p>}
      <p className="text-[#5C5140]">{lines.localityLine}</p>
      <p className="text-[#5C5140]">{shippingAddress.country || 'India'}</p>
      <p className="text-xs text-[#3A332B] pt-0.5">
        Phone: <span className="font-medium">+91 {shippingAddress.phone}</span>
      </p>
    </div>
  );
}

function CheckoutSessionView({ onSessionExpired }) {
  const {
    cart,
    fetchCart,
    isCartLoading = false,
    hasCartLoaded = true,
    cartError = null,
    isSessionExpired = false,
  } = useCart();
  const navigate = useNavigate();

  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [isVerifyingBeforePay, setIsVerifyingBeforePay] = useState(false);
  const [isSyncingStatus, setIsSyncingStatus] = useState(false);
  const [isRetryingActiveLookup, setIsRetryingActiveLookup] = useState(false);
  const [activeOrder, setActiveOrder] = useState(null);
  const [activeOrderStatus, setActiveOrderStatus] = useState('checking'); // 'checking' | 'error' | 'none' | 'active'
  const [activeOrderError, setActiveOrderError] = useState('');
  const [snapshotState, setSnapshotState] = useState('idle'); // 'idle' | 'loading' | 'ready' | 'unavailable'
  const [statusNotice, setStatusNotice] = useState(null);
  const [unresolvedVerificationOrderIds, setUnresolvedVerificationOrderIds] = useState([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Address book & selection state (scoped strictly to this session mount)
  const [savedAddresses, setSavedAddresses] = useState([]);
  const [maxAddresses, setMaxAddresses] = useState(MAX_SAVED_ADDRESSES);
  const [addressLoadState, setAddressLoadState] = useState('loading'); // 'loading' | 'ready' | 'error'
  const [addressLoadError, setAddressLoadError] = useState('');

  const [addressView, setAddressView] = useState('loading'); // 'loading' | 'summary' | 'form'
  const [selectedSource, setSelectedSource] = useState('none'); // 'none' | 'saved' | 'one_time'
  const [selectedAddress, setSelectedAddress] = useState(null);
  const [confirmedOneTimeAddress, setConfirmedOneTimeAddress] = useState(null);
  const [showAllSavedAddresses, setShowAllSavedAddresses] = useState(false);

  // Reusable address form state
  const [formPurpose, setFormPurpose] = useState('new_empty'); // 'new_empty' | 'new_unavailable' | 'new_other' | 'edit_saved'
  const [editingSavedAddress, setEditingSavedAddress] = useState(null);
  const [editActionMode, setEditActionMode] = useState('one_time'); // 'one_time' | 'update_saved'
  const [formValues, setFormValues] = useState({ ...EMPTY_SHIPPING_ADDRESS });
  const [labelType, setLabelType] = useState('HOME');
  const [customLabel, setCustomLabel] = useState('');
  const [saveToBookDraft, setSaveToBookDraft] = useState(false);
  const [makeDefaultDraft, setMakeDefaultDraft] = useState(false);
  const [formTouched, setFormTouched] = useState({});
  const [formError, setFormError] = useState('');
  const [addressSuccessNotice, setAddressSuccessNotice] = useState('');
  const [isSavingAddress, setIsSavingAddress] = useState(false);
  const [uncertainAddressSave, setUncertainAddressSave] = useState(false);
  const [staleFormConflict, setStaleFormConflict] = useState(null);
  const [addressConflict, setAddressConflict] = useState(null);

  const inFlightSubmitRef = useRef(false);
  const inFlightAddressSaveRef = useRef(false);
  const inFlightActiveLookupRef = useRef(false);
  const inFlightSyncRef = useRef(false);
  const inFlightVerifyRef = useRef(false);
  const hasUserInteractedRef = useRef(false);
  const isMountedRef = useRef(true);
  const idempotencyStateRef = useRef({ signature: null, key: null });
  const previousSelectionRef = useRef(null);
  const activeOrderRef = useRef(null);
  const activeOrderStatusRef = useRef('checking');
  const activeOrderVersionRef = useRef(0);
  const unresolvedVerificationRef = useRef(new Set());
  const pollCountsRef = useRef({});

  const addressLoadAbortRef = useRef(null);
  const addressSaveAbortRef = useRef(null);
  const activeOrderAbortRef = useRef(null);
  const orderStatusAbortRef = useRef(null);
  const snapshotAbortRef = useRef(null);
  const checkoutAbortRef = useRef(null);
  const addressLoadSeqRef = useRef(0);
  const addressSaveSeqRef = useRef(0);
  const activeOrderSeqRef = useRef(0);
  const orderStatusSeqRef = useRef(0);
  const snapshotSeqRef = useRef(0);
  const pollTimerRef = useRef(null);
  const firstInputRef = useRef(null);

  const commitActiveOrder = useCallback((updater) => {
    const next = typeof updater === 'function' ? updater(activeOrderRef.current) : updater;
    activeOrderRef.current = next;
    setActiveOrder(next);
    return next;
  }, []);

  const commitActiveOrderStatus = useCallback((nextStatus) => {
    activeOrderStatusRef.current = nextStatus;
    setActiveOrderStatus(nextStatus);
  }, []);

  const markVerificationUnresolved = useCallback((orderId) => {
    if (!orderId) return;
    if (!unresolvedVerificationRef.current.has(orderId)) {
      unresolvedVerificationRef.current.add(orderId);
      setUnresolvedVerificationOrderIds(Array.from(unresolvedVerificationRef.current));
    }
  }, []);

  const clearVerificationUnresolved = useCallback((orderId) => {
    if (!orderId) return;
    if (unresolvedVerificationRef.current.has(orderId)) {
      unresolvedVerificationRef.current.delete(orderId);
      setUnresolvedVerificationOrderIds(Array.from(unresolvedVerificationRef.current));
    }
  }, []);

  const abortRef = (refObj) => {
    if (refObj.current) {
      refObj.current.abort();
      refObj.current = null;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    const unresolvedSet = unresolvedVerificationRef.current;
    return () => {
      isMountedRef.current = false;
      inFlightSubmitRef.current = false;
      inFlightAddressSaveRef.current = false;
      inFlightActiveLookupRef.current = false;
      inFlightSyncRef.current = false;
      inFlightVerifyRef.current = false;
      unresolvedSet.clear();
      abortRef(addressLoadAbortRef);
      abortRef(addressSaveAbortRef);
      abortRef(activeOrderAbortRef);
      abortRef(orderStatusAbortRef);
      abortRef(snapshotAbortRef);
      abortRef(checkoutAbortRef);
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, []);

  const handleCheckoutUnauthorized = useCallback(
    (err, authContext) => {
      if (err?.response?.status !== 401 || !authContext?.token) {
        return { expired: false, stale: false };
      }
      const result = handleProtectedUnauthorized({
        requestToken: authContext.token,
        requestGeneration: authContext.generation,
        message: SESSION_EXPIRED_MESSAGE,
      });
      if (result.handled || result.alreadyExpired) {
        inFlightSubmitRef.current = false;
        inFlightAddressSaveRef.current = false;
        onSessionExpired(result.message || SESSION_EXPIRED_MESSAGE);
        return { expired: true, stale: false };
      }
      return { expired: false, stale: true };
    },
    [onSessionExpired]
  );

  const loadAddressBook = useCallback(
    async ({ preserveUserState = false } = {}) => {
      const authContext = captureAuthRequestContext();
      if (!authContext.token) return null;

      abortRef(addressLoadAbortRef);
      const controller = new AbortController();
      addressLoadAbortRef.current = controller;
      const seq = ++addressLoadSeqRef.current;

      if (!preserveUserState) {
        setAddressLoadState('loading');
        setAddressLoadError('');
      }

      try {
        const data = await listSavedAddresses({
          token: authContext.token,
          signal: controller.signal,
        });
        if (!isMountedRef.current || seq !== addressLoadSeqRef.current || !isAuthContextCurrent(authContext)) {
          return null;
        }
        const sorted = sortSavedAddresses(data.addresses);
        setSavedAddresses(sorted);
        setMaxAddresses(data.maxAddresses || MAX_SAVED_ADDRESSES);
        setAddressLoadState('ready');
        setAddressLoadError('');

        // Never overwrite manual input or an explicit selection made while this fetch was in flight
        if (!preserveUserState && !hasUserInteractedRef.current) {
          if (sorted.length > 0) {
            setSelectedSource('saved');
            setSelectedAddress(sorted[0]);
            setConfirmedOneTimeAddress(null);
            setAddressView('summary');
          } else {
            setSelectedSource('none');
            setSelectedAddress(null);
            setFormPurpose('new_empty');
            setSaveToBookDraft(false);
            setMakeDefaultDraft(true);
            setAddressView('form');
          }
        }
        return sorted;
      } catch (err) {
        if (isCanceledError(err)) return null;
        const classified = classifyAddressApiError(err, 'Could not load saved addresses right now.');
        if (!isMountedRef.current || seq !== addressLoadSeqRef.current) return null;
        if (classified.kind === 'unauthenticated') {
          handleCheckoutUnauthorized(err, authContext);
          return null;
        }
        if (!isAuthContextCurrent(authContext)) return null;

        setAddressLoadState('error');
        setAddressLoadError(classified.message);
        if (!preserveUserState && !hasUserInteractedRef.current) {
          setSelectedSource('none');
          setSelectedAddress(null);
          setFormPurpose('new_unavailable');
          setSaveToBookDraft(false);
          setAddressView('form');
        }
        return null;
      } finally {
        if (addressLoadAbortRef.current === controller) {
          addressLoadAbortRef.current = null;
        }
      }
    },
    [handleCheckoutUnauthorized]
  );

  const hydrateOrderSnapshotAddress = useCallback(
    async (orderId) => {
      const authContext = captureAuthRequestContext();
      if (!authContext.token || !orderId) return;

      abortRef(snapshotAbortRef);
      const controller = new AbortController();
      snapshotAbortRef.current = controller;
      const seq = ++snapshotSeqRef.current;
      const startVersion = activeOrderVersionRef.current;

      setSnapshotState('loading');
      try {
        const res = await axios.get(
          `${backendUrl}/payments/orders/${encodeURIComponent(orderId)}/status`,
          {
            headers: { Authorization: `Bearer ${authContext.token}` },
            signal: controller.signal,
          }
        );
        if (
          !isMountedRef.current ||
          seq !== snapshotSeqRef.current ||
          !isAuthContextCurrent(authContext)
        ) {
          return;
        }
        const current = activeOrderRef.current;
        if (!current || current.orderId !== orderId) {
          return;
        }
        if (res.data?.shippingAddress) {
          commitActiveOrder((prev) =>
            prev && prev.orderId === orderId
              ? {
                  ...prev,
                  shippingAddress: prev.shippingAddress || res.data.shippingAddress,
                  items: Array.isArray(prev.items) ? prev.items : res.data.items,
                }
              : prev
          );
          setSnapshotState('ready');
        } else if (startVersion === activeOrderVersionRef.current && !current.shippingAddress) {
          setSnapshotState('unavailable');
        }
      } catch (err) {
        if (isCanceledError(err) || !isMountedRef.current || seq !== snapshotSeqRef.current) return;
        const authOutcome = handleCheckoutUnauthorized(err, authContext);
        if (authOutcome.expired || authOutcome.stale) return;
        const current = activeOrderRef.current;
        if (current && current.orderId === orderId && !current.shippingAddress) {
          setSnapshotState('unavailable');
        }
      } finally {
        if (snapshotAbortRef.current === controller) {
          snapshotAbortRef.current = null;
        }
      }
    },
    [commitActiveOrder, handleCheckoutUnauthorized]
  );

  const loadActiveCheckout = useCallback(
    async ({ isRetry = false } = {}) => {
      if (isRetry && inFlightActiveLookupRef.current) return null;
      const authContext = captureAuthRequestContext();
      if (!authContext.token) return null;

      abortRef(activeOrderAbortRef);
      const controller = new AbortController();
      activeOrderAbortRef.current = controller;
      const seq = ++activeOrderSeqRef.current;
      const startVersion = activeOrderVersionRef.current;
      inFlightActiveLookupRef.current = true;

      if (isRetry) {
        setIsRetryingActiveLookup(true);
        setActiveOrderError('');
      } else if (activeOrderStatusRef.current !== 'active') {
        commitActiveOrderStatus('checking');
        setActiveOrderError('');
      }

      try {
        const res = await axios.get(`${backendUrl}/payments/checkout/active`, {
          headers: { Authorization: `Bearer ${authContext.token}` },
          signal: controller.signal,
        });
        if (
          !isMountedRef.current ||
          seq !== activeOrderSeqRef.current ||
          startVersion !== activeOrderVersionRef.current ||
          !isAuthContextCurrent(authContext)
        ) {
          return null;
        }
        const found = res.data?.activeOrder || null;
        if (found) {
          const merged = commitActiveOrder((prev) => mergeActiveOrderUpdate(prev, found));
          commitActiveOrderStatus('active');
          setActiveOrderError('');
          if (merged?.shippingAddress) {
            abortRef(snapshotAbortRef);
            setSnapshotState('ready');
          } else if (merged?.orderId) {
            setSnapshotState('loading');
            void hydrateOrderSnapshotAddress(merged.orderId);
          } else {
            setSnapshotState('unavailable');
          }
          return merged;
        }

        // Only clear when no active order was created/updated after this request started
        abortRef(snapshotAbortRef);
        commitActiveOrder(null);
        setSnapshotState('idle');
        commitActiveOrderStatus('none');
        setActiveOrderError('');
        return null;
      } catch (err) {
        if (isCanceledError(err) || !isMountedRef.current || seq !== activeOrderSeqRef.current) {
          return null;
        }
        const authOutcome = handleCheckoutUnauthorized(err, authContext);
        if (authOutcome.expired || authOutcome.stale) return null;
        if (startVersion !== activeOrderVersionRef.current || !isAuthContextCurrent(authContext)) {
          return null;
        }

        // A failed refresh MUST retain an already-known active order
        if (activeOrderStatusRef.current === 'active' && activeOrderRef.current) {
          return activeOrderRef.current;
        }

        commitActiveOrderStatus('error');
        setActiveOrderError(
          err?.response?.data?.message ||
            'Could not verify whether you have an active pending order right now.'
        );
        return null;
      } finally {
        if (activeOrderAbortRef.current === controller) {
          activeOrderAbortRef.current = null;
        }
        if (seq === activeOrderSeqRef.current) {
          inFlightActiveLookupRef.current = false;
          if (isMountedRef.current) {
            setIsRetryingActiveLookup(false);
          }
        }
      }
    },
    [commitActiveOrder, commitActiveOrderStatus, handleCheckoutUnauthorized, hydrateOrderSnapshotAddress]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadActiveCheckout();
      void loadAddressBook({ preserveUserState: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [loadActiveCheckout, loadAddressBook]);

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
      if (!orderId || inFlightSyncRef.current) return null;
      const authContext = captureAuthRequestContext();
      if (!authContext.token) return null;

      abortRef(orderStatusAbortRef);
      const controller = new AbortController();
      orderStatusAbortRef.current = controller;
      const seq = ++orderStatusSeqRef.current;
      inFlightSyncRef.current = true;
      setIsSyncingStatus(true);

      try {
        const res = await axios.get(
          `${backendUrl}/payments/orders/${encodeURIComponent(orderId)}/status?sync=1`,
          {
            headers: { Authorization: `Bearer ${authContext.token}` },
            signal: controller.signal,
          }
        );
        if (
          !isMountedRef.current ||
          seq !== orderStatusSeqRef.current ||
          !isAuthContextCurrent(authContext)
        ) {
          return null;
        }
        const orderData = res.data;
        if (!orderData || orderData.orderId !== orderId) {
          return null;
        }
        activeOrderVersionRef.current += 1;
        abortRef(activeOrderAbortRef);

        const outcome = classifySyncOrderOutcome(orderData);

        if (outcome === 'manual_resolution') {
          clearVerificationUnresolved(orderData.orderId);
          abortRef(snapshotAbortRef);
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

        if (outcome === 'externally_resolved') {
          clearVerificationUnresolved(orderData.orderId);
          abortRef(snapshotAbortRef);
          navigate(
            `/order-failed?orderId=${encodeURIComponent(orderData.orderId)}&reason=externally_resolved`,
            {
              state: {
                orderId: orderData.orderId,
                reason:
                  orderData.manualResolution?.userMessage ||
                  'An external refund or resolution has been verified for this payment.',
              },
            }
          );
          return orderData;
        }

        if (outcome === 'confirmed') {
          clearVerificationUnresolved(orderData.orderId);
          abortRef(snapshotAbortRef);
          await fetchCart();
          if (navigateOnFinal && isMountedRef.current && isAuthContextCurrent(authContext)) {
            navigate(`/order-success?orderId=${encodeURIComponent(orderData.orderId)}`, {
              state: { orderId: orderData.orderId },
            });
          }
          return orderData;
        }

        if (outcome === 'cancelled') {
          clearVerificationUnresolved(orderData.orderId);
          abortRef(snapshotAbortRef);
          navigate(
            `/order-failed?orderId=${encodeURIComponent(orderData.orderId)}&reason=cancelled`,
            {
              state: {
                orderId: orderData.orderId,
                reason: 'This checkout order was cancelled before completion.',
              },
            }
          );
          return orderData;
        }

        if (outcome === 'expired') {
          clearVerificationUnresolved(orderData.orderId);
          abortRef(snapshotAbortRef);
          commitActiveOrder(null);
          commitActiveOrderStatus('none');
          setSnapshotState('idle');
          setStatusNotice({
            kind: 'expired',
            title: 'Checkout reservation expired',
            message:
              'Your checkout hold expired before payment was completed. Available items remain in your basket.',
            orderId: orderData.orderId,
          });
          await fetchCart();
          // Ensure a valid fresh address selection or form is ready without submitting
          if (isMountedRef.current && isAuthContextCurrent(authContext)) {
            setAddressView((prevView) => {
              if (prevView === 'loading') return prevView;
              if (addressLoadState === 'ready' && savedAddresses.length > 0) {
                return 'summary';
              }
              return 'form';
            });
            if (addressLoadState === 'ready' && savedAddresses.length > 0) {
              setSelectedSource((prevSource) => {
                if (prevSource === 'one_time' && confirmedOneTimeAddress) return 'one_time';
                return 'saved';
              });
              setSelectedAddress((prevSel) => {
                if (prevSel && savedAddresses.some((entry) => entry.id === prevSel.id)) {
                  return savedAddresses.find((entry) => entry.id === prevSel.id) || savedAddresses[0];
                }
                return savedAddresses[0];
              });
            }
          }
          return orderData;
        }

        const merged = commitActiveOrder((prev) => mergeActiveOrderUpdate(prev, orderData));
        commitActiveOrderStatus('active');
        if (merged?.shippingAddress) {
          setSnapshotState('ready');
        } else if (merged?.orderId) {
          setSnapshotState((prev) => (prev === 'loading' ? 'loading' : 'unavailable'));
        }

        const stillUnresolved =
          outcome === 'pending_verification' ||
          isOrderVerificationUnresolved(orderData.orderId, unresolvedVerificationRef.current);

        if (stillUnresolved) {
          markVerificationUnresolved(orderData.orderId);
          setStatusNotice((prev) =>
            prev?.kind === 'pending_verification' && prev?.orderId === orderData.orderId
              ? prev
              : {
                  kind: 'pending_verification',
                  title: 'Payment verification pending',
                  message:
                    'Payment verification is still awaiting final confirmation. Refresh status shortly before starting another checkout.',
                  orderId: orderData.orderId,
                }
          );
        }
        return merged;
      } catch (err) {
        if (isCanceledError(err) || !isMountedRef.current || seq !== orderStatusSeqRef.current) {
          return null;
        }
        handleCheckoutUnauthorized(err, authContext);
        return null;
      } finally {
        if (orderStatusAbortRef.current === controller) {
          orderStatusAbortRef.current = null;
        }
        if (seq === orderStatusSeqRef.current) {
          inFlightSyncRef.current = false;
          if (isMountedRef.current) {
            setIsSyncingStatus(false);
          }
        }
      }
    },
    [
      addressLoadState,
      clearVerificationUnresolved,
      commitActiveOrder,
      commitActiveOrderStatus,
      confirmedOneTimeAddress,
      fetchCart,
      handleCheckoutUnauthorized,
      markVerificationUnresolved,
      navigate,
      savedAddresses,
    ]
  );

  // Derive primitive keys so replacing statusNotice with an identical-state object
  // never resets or infinitely restarts the bounded per-order polling loop.
  const pendingPollOrderId =
    statusNotice?.kind === 'pending_verification' && statusNotice?.orderId
      ? statusNotice.orderId
      : unresolvedVerificationOrderIds.length > 0 &&
          activeOrder?.orderId &&
          isOrderVerificationUnresolved(activeOrder.orderId, unresolvedVerificationOrderIds)
        ? activeOrder.orderId
        : null;

  useEffect(() => {
    if (!pendingPollOrderId) {
      return undefined;
    }
    const existingCount = pollCountsRef.current[pendingPollOrderId] || 0;
    const isUnresolved = isOrderVerificationUnresolved(
      pendingPollOrderId,
      unresolvedVerificationRef.current
    );
    if (
      !shouldPollPendingVerification({
        orderId: pendingPollOrderId,
        noticeKind: statusNotice?.kind,
        isVerificationUnresolved: isUnresolved,
        pollCount: existingCount,
        maxPolls: MAX_PENDING_VERIFICATION_POLLS,
      })
    ) {
      return undefined;
    }

    const timer = setInterval(async () => {
      const currentCount = pollCountsRef.current[pendingPollOrderId] || 0;
      if (currentCount >= MAX_PENDING_VERIFICATION_POLLS) {
        clearInterval(timer);
        if (pollTimerRef.current === timer) pollTimerRef.current = null;
        return;
      }
      if (inFlightSyncRef.current || inFlightVerifyRef.current) {
        return;
      }
      pollCountsRef.current[pendingPollOrderId] = currentCount + 1;
      const updated = await syncOrderStatus(pendingPollOrderId);
      const outcome = updated ? classifySyncOrderOutcome(updated) : null;
      if (
        pollCountsRef.current[pendingPollOrderId] >= MAX_PENDING_VERIFICATION_POLLS ||
        !updated ||
        outcome === 'confirmed' ||
        outcome === 'manual_resolution' ||
        outcome === 'externally_resolved' ||
        outcome === 'expired' ||
        outcome === 'cancelled'
      ) {
        clearInterval(timer);
        if (pollTimerRef.current === timer) pollTimerRef.current = null;
      }
    }, 3000);
    pollTimerRef.current = timer;

    return () => {
      clearInterval(timer);
      if (pollTimerRef.current === timer) {
        pollTimerRef.current = null;
      }
    };
  }, [pendingPollOrderId, statusNotice?.kind, syncOrderStatus]);

  const quoteSummary = useMemo(
    () => buildCheckoutQuoteFromCart(cart, FIXED_SHIPPING_PAISE),
    [cart]
  );

  const formValidation = useMemo(() => {
    const ship = validateShippingAddressForm(formValues);
    const shouldValidateLabel =
      (formPurpose === 'edit_saved' && editActionMode === 'update_saved') ||
      (formPurpose !== 'edit_saved' && saveToBookDraft);
    const lbl = shouldValidateLabel
      ? validateAddressLabelFields({ labelType, customLabel })
      : { isValid: true, errors: {} };
    return {
      isValid: ship.isValid && lbl.isValid,
      errors: { ...ship.errors, ...lbl.errors },
      sanitized: ship.sanitized,
    };
  }, [customLabel, editActionMode, formPurpose, formValues, labelType, saveToBookDraft]);

  const atAddressLimit = savedAddresses.length >= maxAddresses;

  // Determine the single authoritative delivery destination ready for payment (if any)
  const effectiveDelivery = useMemo(() => {
    if (addressView === 'summary') {
      if (selectedSource === 'saved' && selectedAddress?.shippingAddress) {
        const check = validateShippingAddressForm(selectedAddress.shippingAddress);
        return {
          ready: check.isValid,
          sanitized: check.sanitized,
          source: 'saved',
        };
      }
      if (selectedSource === 'one_time' && confirmedOneTimeAddress) {
        const check = validateShippingAddressForm(confirmedOneTimeAddress);
        return {
          ready: check.isValid,
          sanitized: check.sanitized,
          source: 'one_time',
        };
      }
    }

    if (
      addressView === 'form' &&
      (formPurpose === 'new_empty' || formPurpose === 'new_unavailable') &&
      !saveToBookDraft
    ) {
      const check = validateShippingAddressForm(formValues);
      return {
        ready: check.isValid,
        sanitized: check.sanitized,
        source: 'one_time_inline',
      };
    }

    return {
      ready: false,
      sanitized: sanitizeShippingAddressInput({}),
      source: 'pending',
    };
  }, [
    addressView,
    confirmedOneTimeAddress,
    formPurpose,
    formValues,
    saveToBookDraft,
    selectedAddress,
    selectedSource,
  ]);

  const requestSignature = useMemo(() => {
    return JSON.stringify({
      address: effectiveDelivery.sanitized,
      quote: quoteSummary.expectedQuote,
    });
  }, [effectiveDelivery.sanitized, quoteSummary.expectedQuote]);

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

  // --- Address Book Interactive Transitions ---
  const snapshotPreviousSelection = () => {
    previousSelectionRef.current = {
      addressView,
      selectedSource,
      selectedAddress,
      confirmedOneTimeAddress,
    };
  };

  const restorePreviousSelection = () => {
    const prev = previousSelectionRef.current;
    previousSelectionRef.current = null;
    if (prev?.selectedSource === 'saved' && prev.selectedAddress) {
      const stillExists = savedAddresses.find((entry) => entry.id === prev.selectedAddress.id);
      if (stillExists) {
        setAddressView('summary');
        setSelectedSource('saved');
        setSelectedAddress(stillExists);
        setConfirmedOneTimeAddress(prev.confirmedOneTimeAddress || null);
      } else if (prev.confirmedOneTimeAddress) {
        setAddressView('summary');
        setSelectedSource('one_time');
        setSelectedAddress(null);
        setConfirmedOneTimeAddress(prev.confirmedOneTimeAddress);
      } else if (savedAddresses.length > 0) {
        setAddressView('summary');
        setSelectedSource('saved');
        setSelectedAddress(savedAddresses[0]);
        setConfirmedOneTimeAddress(null);
      } else {
        setAddressView('form');
        setFormPurpose(addressLoadState === 'error' ? 'new_unavailable' : 'new_empty');
        setSelectedSource('none');
        setSelectedAddress(null);
        setConfirmedOneTimeAddress(null);
        setSaveToBookDraft(false);
      }
    } else if (prev?.selectedSource === 'one_time' && prev.confirmedOneTimeAddress) {
      setAddressView('summary');
      setSelectedSource('one_time');
      setSelectedAddress(null);
      setConfirmedOneTimeAddress(prev.confirmedOneTimeAddress);
    } else if (savedAddresses.length > 0) {
      setAddressView('summary');
      setSelectedSource('saved');
      setSelectedAddress(savedAddresses[0]);
      setConfirmedOneTimeAddress(null);
    } else {
      setAddressView('form');
      setFormPurpose(addressLoadState === 'error' ? 'new_unavailable' : 'new_empty');
      setSelectedSource('none');
      setSelectedAddress(null);
      setSaveToBookDraft(false);
    }
    setEditingSavedAddress(null);
    setEditActionMode('one_time');
    setFormError('');
    setUncertainAddressSave(false);
    setStaleFormConflict(null);
    setFormTouched({});
  };

  const handleOpenPicker = () => {
    hasUserInteractedRef.current = true;
    setAddressConflict(null);
    setAddressSuccessNotice('');
    setShowAllSavedAddresses(true);
    setAddressView('summary');
  };

  const handleSelectSavedAddress = (entry) => {
    hasUserInteractedRef.current = true;
    setSelectedSource('saved');
    setSelectedAddress(entry);
    setAddressConflict(null);
    setAddressSuccessNotice('');
    setAddressView('summary');
  };

  const handleSelectOneTimeAddress = () => {
    if (!confirmedOneTimeAddress) return;
    hasUserInteractedRef.current = true;
    setSelectedSource('one_time');
    setAddressConflict(null);
    setAddressSuccessNotice('');
    setAddressView('summary');
  };

  const handleOpenNewAddressForm = () => {
    hasUserInteractedRef.current = true;
    if (addressView !== 'picker') {
      snapshotPreviousSelection();
    }
    setEditingSavedAddress(null);
    setEditActionMode('one_time');
    setFormPurpose('new_other');
    setFormValues({ ...EMPTY_SHIPPING_ADDRESS });
    setLabelType('OTHER');
    setCustomLabel('');
    setSaveToBookDraft(false);
    setMakeDefaultDraft(false);
    setFormTouched({});
    setFormError('');
    setUncertainAddressSave(false);
    setStaleFormConflict(null);
    setAddressConflict(null);
    setAddressSuccessNotice('');
    setAddressView('form');
    setTimeout(() => firstInputRef.current?.focus(), 0);
  };

  const handleOpenEditAddress = (entry = selectedAddress) => {
    hasUserInteractedRef.current = true;
    snapshotPreviousSelection();
    setAddressConflict(null);
    setAddressSuccessNotice('');
    setFormError('');
    setUncertainAddressSave(false);
    setStaleFormConflict(null);
    setFormTouched({});

    if (entry) {
      setEditingSavedAddress(entry);
      setFormPurpose('edit_saved');
      setEditActionMode('one_time'); // Default strictly to "Use for this order only"
      setFormValues(normalizeShippingFieldsForForm(entry.shippingAddress));
      setLabelType(entry.labelType || 'HOME');
      setCustomLabel(entry.labelType === 'OTHER' ? entry.customLabel || '' : '');
      setSaveToBookDraft(false);
      setMakeDefaultDraft(false);
    } else {
      setEditingSavedAddress(null);
      setFormPurpose(savedAddresses.length > 0 ? 'new_other' : 'new_empty');
      setEditActionMode('one_time');
      setFormValues(normalizeShippingFieldsForForm(confirmedOneTimeAddress || EMPTY_SHIPPING_ADDRESS));
      setLabelType('HOME');
      setCustomLabel('');
      setSaveToBookDraft(false);
      setMakeDefaultDraft(savedAddresses.length === 0);
    }
    setAddressView('form');
    setTimeout(() => firstInputRef.current?.focus(), 0);
  };

  const handleFormFieldChange = (field, value) => {
    hasUserInteractedRef.current = true;
    setFormValues((prev) => ({ ...prev, [field]: value }));
    setFormTouched((prev) => ({ ...prev, [field]: true }));
    if (formError) setFormError('');
    if (uncertainAddressSave) setUncertainAddressSave(false);
  };

  const handleContinueWithoutSaving = () => {
    const check = validateShippingAddressForm(formValues);
    setFormTouched({ ...ALL_ADDRESS_TOUCHED });
    if (!check.isValid) {
      setFormError('Please fix the highlighted delivery details to continue without saving.');
      return;
    }
    hasUserInteractedRef.current = true;
    setConfirmedOneTimeAddress(check.sanitized);
    setSelectedSource('one_time');
    setSelectedAddress(null);
    setEditingSavedAddress(null);
    setEditActionMode('one_time');
    setSaveToBookDraft(false);
    setMakeDefaultDraft(false);
    setFormError('');
    setUncertainAddressSave(false);
    setStaleFormConflict(null);
    setAddressConflict(null);
    setAddressSuccessNotice('Using this address for this order only (not saved to your account).');
    setAddressView('summary');
  };

  const handleConfirmFormAddress = async () => {
    if (inFlightAddressSaveRef.current || isSavingAddress) return;
    hasUserInteractedRef.current = true;
    setFormTouched({ ...ALL_ADDRESS_TOUCHED });
    setFormError('');
    setAddressSuccessNotice('');

    const isSavingNew = formPurpose !== 'edit_saved' && saveToBookDraft;
    const isUpdatingExisting = formPurpose === 'edit_saved' && editActionMode === 'update_saved';

    // One-time confirmation (no API write, never alters account default or saved address)
    if (!isSavingNew && !isUpdatingExisting) {
      const check = validateShippingAddressForm(formValues);
      if (!check.isValid) {
        setFormError('Please fix the highlighted delivery details.');
        return;
      }
      setConfirmedOneTimeAddress(check.sanitized);
      setSelectedSource('one_time');
      setSelectedAddress(null);
      setEditingSavedAddress(null);
      setAddressConflict(null);
      setAddressSuccessNotice('Using these delivery details for this order only.');
      setAddressView('summary');
      return;
    }

    // Opted-in save or update BEFORE payment (independent of POST /payments/checkout)
    const built = buildSaveAddressPayload({
      shippingAddress: formValues,
      labelType,
      customLabel,
      isDefault: isUpdatingExisting
        ? makeDefaultDraft
          ? true
          : undefined
        : savedAddresses.length === 0
          ? true
          : makeDefaultDraft,
      expectedVersion: isUpdatingExisting ? editingSavedAddress?.version : undefined,
      isUpdate: isUpdatingExisting,
    });

    if (!built.isValid) {
      setFormError('Please fix the highlighted address or label details before saving.');
      return;
    }

    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      onSessionExpired(SESSION_EXPIRED_MESSAGE);
      return;
    }

    abortRef(addressSaveAbortRef);
    const controller = new AbortController();
    addressSaveAbortRef.current = controller;
    const seq = ++addressSaveSeqRef.current;
    inFlightAddressSaveRef.current = true;
    setIsSavingAddress(true);

    try {
      const data = isUpdatingExisting
        ? await updateSavedAddress({
            token: authContext.token,
            id: editingSavedAddress.id,
            payload: built.payload,
            signal: controller.signal,
          })
        : await createSavedAddress({
            token: authContext.token,
            payload: built.payload,
            signal: controller.signal,
          });

      if (!isMountedRef.current || seq !== addressSaveSeqRef.current || !isAuthContextCurrent(authContext)) {
        return;
      }

      const nextList = Array.isArray(data?.addresses)
        ? sortSavedAddresses(data.addresses)
        : savedAddresses;
      const savedEntry = data?.address || null;
      setSavedAddresses(nextList);
      if (data?.maxAddresses) {
        setMaxAddresses(Number(data.maxAddresses));
      }
      setAddressLoadState('ready');
      setAddressLoadError('');

      if (savedEntry) {
        setSelectedSource('saved');
        setSelectedAddress(savedEntry);
        setConfirmedOneTimeAddress(null);
      }
      setEditingSavedAddress(null);
      setEditActionMode('one_time');
      setSaveToBookDraft(false);
      setMakeDefaultDraft(false);
      setFormError('');
      setUncertainAddressSave(false);
      setStaleFormConflict(null);
      setAddressConflict(null);
      setAddressSuccessNotice(
        isUpdatingExisting
          ? 'Saved address updated in your account. Review your order and click Pay when ready.'
          : 'Address saved to your account. Review your order and click Pay when ready.'
      );
      setAddressView('summary');
    } catch (err) {
      if (isCanceledError(err)) return;
      const classified = classifyAddressApiError(err, 'Could not save this address right now.');
      if (!isMountedRef.current || seq !== addressSaveSeqRef.current) return;
      if (classified.kind === 'unauthenticated') {
        handleCheckoutUnauthorized(err, authContext);
        return;
      }
      if (!isAuthContextCurrent(authContext)) return;

      if (classified.kind === 'conflict' && classified.code === 'ADDRESS_STALE' && classified.latestAddress) {
        setStaleFormConflict(classified.latestAddress);
        setFormError(classified.message);
      } else if (classified.kind === 'conflict' && classified.code === 'ADDRESS_LIMIT_REACHED') {
        setFormError(classified.message);
        void loadAddressBook({ preserveUserState: true });
      } else if (classified.kind === 'not_found') {
        setFormError(
          'This saved address was removed in another tab or session. You can continue using these details for this order only.'
        );
        void loadAddressBook({ preserveUserState: true });
      } else if (classified.kind === 'network') {
        setUncertainAddressSave(true);
        setFormError(
          'We could not confirm whether your address was saved due to a connection interruption. Refresh saved addresses before retrying, or continue without saving.'
        );
      } else {
        setFormError(classified.message);
      }
    } finally {
      if (addressSaveAbortRef.current === controller) {
        addressSaveAbortRef.current = null;
      }
      if (isMountedRef.current && seq === addressSaveSeqRef.current) {
        inFlightAddressSaveRef.current = false;
        setIsSavingAddress(false);
      }
    }
  };

  const openRazorpayCheckout = useCallback(
    (orderResponseData, authContext) => {
      if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
        return;
      }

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

      let callbackSubmittedForModal = false;
      const targetOrderId = orderResponseData.orderId;

      const razorpayOptions = {
        key: publicKey,
        amount: amountPaise,
        currency: orderResponseData.currency || 'INR',
        name: 'Coloured Corners',
        description: 'Secure Test Mode Checkout',
        order_id: orderResponseData.rzpOrderId,

        handler: async function (paymentResponse) {
          if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
            return;
          }

          callbackSubmittedForModal = true;
          inFlightVerifyRef.current = true;
          markVerificationUnresolved(targetOrderId);

          setStatusNotice({
            kind: 'pending_verification',
            title: 'Verifying payment...',
            message: 'Confirming captured payment status with the server.',
            orderId: targetOrderId,
          });

          try {
            const verifyRes = await axios.post(
              `${backendUrl}/payments/verify`,
              {
                rzpOrderId: paymentResponse.razorpay_order_id,
                rzpPaymentId: paymentResponse.razorpay_payment_id,
                rzpSig: paymentResponse.razorpay_signature,
                orderId: targetOrderId,
              },
              { headers: { Authorization: `Bearer ${authContext.token}` } }
            );

            if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
              return;
            }

            const verifyData = verifyRes.data || {};
            if (verifyData.orderId && verifyData.orderId !== targetOrderId) {
              // Mismatched response must never resolve or clear uncertainty for this order
              inFlightVerifyRef.current = false;
              setIsProcessingPayment(false);
              inFlightSubmitRef.current = false;
              return;
            }

            const verifyOutcome = classifySyncOrderOutcome(verifyData);

            if (verifyOutcome === 'manual_resolution') {
              clearVerificationUnresolved(targetOrderId);
              inFlightVerifyRef.current = false;
              navigate(
                `/order-failed?orderId=${encodeURIComponent(targetOrderId)}&reason=manual_resolution`,
                {
                  state: {
                    orderId: targetOrderId,
                    reason:
                      verifyData.manualResolution?.userMessage ||
                      verifyData.message ||
                      'Payment received; order requires assistance. Contact customer support for resolution.',
                  },
                }
              );
              return;
            }

            if (verifyOutcome === 'externally_resolved') {
              clearVerificationUnresolved(targetOrderId);
              inFlightVerifyRef.current = false;
              navigate(
                `/order-failed?orderId=${encodeURIComponent(targetOrderId)}&reason=externally_resolved`,
                {
                  state: {
                    orderId: targetOrderId,
                    reason:
                      verifyData.manualResolution?.userMessage ||
                      verifyData.message ||
                      'An external refund or resolution has been verified for this payment.',
                  },
                }
              );
              return;
            }

            if (verifyRes.status === 200 && verifyData.finalized && verifyOutcome === 'confirmed') {
              clearVerificationUnresolved(targetOrderId);
              inFlightVerifyRef.current = false;
              await fetchCart();
              if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;
              navigate(`/order-success?orderId=${encodeURIComponent(targetOrderId)}`, {
                state: { orderId: targetOrderId },
              });
              return;
            }

            if (verifyRes.status === 202 || verifyData.verificationPending || verifyOutcome === 'pending_verification') {
              const authoritativeUpdate = {
                ...verifyData,
                orderId: targetOrderId,
              };
              activeOrderVersionRef.current += 1;
              abortRef(activeOrderAbortRef);
              const merged = commitActiveOrder((prev) =>
                mergeActiveOrderUpdate(prev, authoritativeUpdate)
              );
              commitActiveOrderStatus('active');
              if (merged?.shippingAddress) {
                setSnapshotState('ready');
              }
              markVerificationUnresolved(targetOrderId);
              setStatusNotice({
                kind: 'pending_verification',
                title: 'Payment verification pending',
                message:
                  verifyData.message ||
                  'Your payment was submitted and is awaiting confirmation. Use Refresh Status below.',
                orderId: targetOrderId,
              });
              inFlightVerifyRef.current = false;
              setIsProcessingPayment(false);
              inFlightSubmitRef.current = false;
              return;
            }

            // Unexpected non-finalized 2xx response: keep unresolved verification active
            inFlightVerifyRef.current = false;
            setStatusNotice({
              kind: 'pending_verification',
              title: 'Payment verification pending',
              message:
                verifyData.message ||
                'Payment confirmation could not be finalized yet. Use Refresh Status below.',
              orderId: targetOrderId,
            });
            setIsProcessingPayment(false);
            inFlightSubmitRef.current = false;
          } catch (verificationError) {
            if (!isMountedRef.current) return;
            inFlightVerifyRef.current = false;
            const authOutcome = handleCheckoutUnauthorized(verificationError, authContext);
            if (authOutcome.expired || authOutcome.stale) return;
            if (!isAuthContextCurrent(authContext)) return;

            const status = verificationError?.response?.status;
            const data = verificationError?.response?.data || {};
            const orderMatches = !data.orderId || data.orderId === targetOrderId;

            if (orderMatches && status === 409 && data.manualResolutionRequired) {
              clearVerificationUnresolved(targetOrderId);
              navigate(
                `/order-failed?orderId=${encodeURIComponent(targetOrderId)}&reason=manual_resolution`,
                {
                  state: {
                    orderId: targetOrderId,
                    reason:
                      data.message ||
                      'Payment received; order requires assistance. Contact customer support for resolution.',
                  },
                }
              );
              return;
            }

            if (orderMatches && (status === 402 || data.failed)) {
              clearVerificationUnresolved(targetOrderId);
              navigate(
                `/order-failed?orderId=${encodeURIComponent(targetOrderId)}&reason=payment_failed`,
                {
                  state: {
                    orderId: targetOrderId,
                    reason: data.message || 'Payment attempt failed.',
                  },
                }
              );
              return;
            }

            if (orderMatches && status === 400 && /signature/i.test(data.message || '')) {
              clearVerificationUnresolved(targetOrderId);
              navigate(
                `/order-failed?orderId=${encodeURIComponent(targetOrderId)}&reason=invalid_signature`,
                {
                  state: {
                    orderId: targetOrderId,
                    reason: 'Payment signature verification failed.',
                  },
                }
              );
              return;
            }

            if (orderMatches && data.orderId) {
              activeOrderVersionRef.current += 1;
              abortRef(activeOrderAbortRef);
              const merged = commitActiveOrder((prev) => mergeActiveOrderUpdate(prev, data));
              commitActiveOrderStatus('active');
              if (merged?.shippingAddress) {
                setSnapshotState('ready');
              }
            }

            markVerificationUnresolved(targetOrderId);
            setStatusNotice({
              kind: 'pending_verification',
              title: 'Payment verification pending',
              message:
                data.message ||
                'Unable to reach verification server immediately. Checking persisted order status...',
              orderId: targetOrderId,
            });
            setIsProcessingPayment(false);
            inFlightSubmitRef.current = false;
            await syncOrderStatus(targetOrderId);
          }
        },

        modal: {
          ondismiss: () => {
            if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
              return;
            }
            // A late dismiss event after payment submission must NEVER clear verification uncertainty
            if (
              callbackSubmittedForModal ||
              inFlightVerifyRef.current ||
              isOrderVerificationUnresolved(targetOrderId, unresolvedVerificationRef.current)
            ) {
              return;
            }
            setIsProcessingPayment(false);
            inFlightSubmitRef.current = false;
            setStatusNotice({
              kind: 'dismissed',
              title: 'Payment window closed',
              message:
                'You closed the Razorpay window before completing payment. Your checkout reservation remains held until expiry — you can resume payment below.',
              orderId: targetOrderId,
            });
            void loadActiveCheckout();
          },
        },
        theme: { color: '#5C5140' },
      };

      const razorpayInstance = new window.Razorpay(razorpayOptions);
      razorpayInstance.on('payment.failed', function (failedResponse) {
        if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
          return;
        }
        // Ignore a late payment.failed event if a payment callback was already submitted
        if (
          callbackSubmittedForModal ||
          inFlightVerifyRef.current ||
          isOrderVerificationUnresolved(targetOrderId, unresolvedVerificationRef.current)
        ) {
          return;
        }
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        const failureReason = failedResponse?.error?.description || 'Payment attempt failed.';
        navigate(
          `/order-failed?orderId=${encodeURIComponent(targetOrderId)}&reason=payment_failed`,
          {
            state: {
              orderId: targetOrderId,
              reason: failureReason,
            },
          }
        );
      });

      razorpayInstance.open();
    },
    [
      clearVerificationUnresolved,
      commitActiveOrder,
      commitActiveOrderStatus,
      fetchCart,
      handleCheckoutUnauthorized,
      loadActiveCheckout,
      markVerificationUnresolved,
      navigate,
      syncOrderStatus,
    ]
  );

  const handlePaymentSubmission = async () => {
    if (inFlightSubmitRef.current || isProcessingPayment || isVerifyingBeforePay || isSavingAddress) {
      return;
    }

    if (
      activeOrderStatusRef.current !== 'none' ||
      activeOrderRef.current ||
      unresolvedVerificationRef.current.size > 0
    ) {
      toast.error('Please resume or refresh your active pending checkout.');
      return;
    }

    if (isCartLoading || !hasCartLoaded || cartError) {
      toast.error('Please wait until your basket is confirmed before paying.');
      return;
    }

    if (addressView === 'form' && (formPurpose === 'new_empty' || formPurpose === 'new_unavailable')) {
      setFormTouched({ ...ALL_ADDRESS_TOUCHED });
    }

    if (quoteSummary.hasUnavailableItems) {
      toast.error('Please remove unavailable items from your basket first.');
      return;
    }

    if (addressConflict) {
      toast.error('Please resolve the delivery address notice before paying.');
      return;
    }

    if (!effectiveDelivery.ready) {
      toast.error('Please confirm your delivery address before paying.');
      return;
    }

    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      toast.error('Please sign in to continue.');
      navigate('/signin?redirect=/checkout');
      return;
    }

    let shippingPayload = sanitizeShippingAddressInput(effectiveDelivery.sanitized);

    // Before a fresh checkout using a saved selection, confirm it is still current
    if (effectiveDelivery.source === 'saved' && selectedAddress) {
      inFlightSubmitRef.current = true;
      setIsVerifyingBeforePay(true);
      setAddressConflict(null);
      try {
        const latestData = await listSavedAddresses({ token: authContext.token });
        if (!isMountedRef.current || !isAuthContextCurrent(authContext)) {
          return;
        }
        const latestList = sortSavedAddresses(latestData.addresses);
        setSavedAddresses(latestList);
        if (latestData.maxAddresses) {
          setMaxAddresses(Number(latestData.maxAddresses));
        }
        setAddressLoadState('ready');
        const matched = latestList.find((item) => item.id === selectedAddress.id);
        if (!matched) {
          setAddressConflict({
            kind: 'deleted',
            message:
              'This saved address was removed in another tab or session. Choose another saved address or explicitly confirm using the displayed details for this order only.',
            displayedAddress: shippingPayload,
            latestAddress: null,
          });
          setIsVerifyingBeforePay(false);
          inFlightSubmitRef.current = false;
          return;
        }
        if (
          matched.version !== selectedAddress.version ||
          !areShippingAddressesEqual(matched.shippingAddress, selectedAddress.shippingAddress)
        ) {
          setAddressConflict({
            kind: 'stale',
            message:
              'This saved address was updated in another tab or session. Review the latest saved details or explicitly confirm using the previously displayed details for this order only.',
            displayedAddress: shippingPayload,
            latestAddress: matched,
          });
          setIsVerifyingBeforePay(false);
          inFlightSubmitRef.current = false;
          return;
        }
        shippingPayload = sanitizeShippingAddressInput(matched.shippingAddress);
      } catch (verifyErr) {
        if (!isMountedRef.current) return;
        const authOutcome = handleCheckoutUnauthorized(verifyErr, authContext);
        if (authOutcome.expired || authOutcome.stale) return;
        if (!isAuthContextCurrent(authContext)) return;
        setAddressConflict({
          kind: 'verify_failed',
          message:
            'We could not verify whether your selected saved address is still up to date. Retry verification or explicitly confirm using the displayed details for this order only.',
          displayedAddress: shippingPayload,
          latestAddress: null,
        });
        setIsVerifyingBeforePay(false);
        inFlightSubmitRef.current = false;
        return;
      }
      setIsVerifyingBeforePay(false);
    } else {
      inFlightSubmitRef.current = true;
    }

    setIsProcessingPayment(true);
    setStatusNotice(null);

    abortRef(checkoutAbortRef);
    const controller = new AbortController();
    checkoutAbortRef.current = controller;

    try {
      const idempotencyKey = getIdempotencyKeyForCurrentPayload();
      // Submit strictly the validated shippingAddress — never label/save/default metadata
      const { data: orderResponseData } = await axios.post(
        `${backendUrl}/payments/checkout`,
        {
          shippingAddress: shippingPayload,
          idempotencyKey,
          expectedQuote: quoteSummary.expectedQuote,
        },
        {
          headers: { Authorization: `Bearer ${authContext.token}` },
          signal: controller.signal,
        }
      );

      if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;

      if (orderResponseData.alreadyFinalized || orderResponseData.paymentState === 'FINALIZED') {
        activeOrderVersionRef.current += 1;
        abortRef(activeOrderAbortRef);
        await fetchCart();
        if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;
        navigate(`/order-success?orderId=${encodeURIComponent(orderResponseData.orderId)}`, {
          state: { orderId: orderResponseData.orderId },
        });
        return;
      }

      activeOrderVersionRef.current += 1;
      abortRef(activeOrderAbortRef);
      const merged = commitActiveOrder((prev) => mergeActiveOrderUpdate(prev, orderResponseData));
      commitActiveOrderStatus('active');
      if (merged?.shippingAddress) {
        setSnapshotState('ready');
      } else if (merged?.orderId) {
        setSnapshotState('loading');
        void hydrateOrderSnapshotAddress(merged.orderId);
      } else {
        setSnapshotState('unavailable');
      }
      openRazorpayCheckout(merged || orderResponseData, authContext);
    } catch (checkoutError) {
      if (isCanceledError(checkoutError) || !isMountedRef.current) return;
      const authOutcome = handleCheckoutUnauthorized(checkoutError, authContext);
      if (authOutcome.expired || authOutcome.stale) return;
      if (!isAuthContextCurrent(authContext)) return;

      const status = checkoutError?.response?.status;
      const errData = checkoutError?.response?.data || {};

      if (status === 409 && errData.code === 'BASKET_CHANGED') {
        await fetchCart();
        if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;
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
    } finally {
      if (checkoutAbortRef.current === controller) {
        checkoutAbortRef.current = null;
      }
    }
  };

  const handleRecoverActiveOrder = async () => {
    const targetOrder = activeOrderRef.current || activeOrder;
    if (!targetOrder?.orderId || inFlightSubmitRef.current || inFlightSyncRef.current) return;
    const actions = getActiveOrderActions(targetOrder, {
      unresolvedVerificationOrderIds: unresolvedVerificationRef.current,
    });
    if (!actions.canRecoverOrder) {
      return;
    }
    const authContext = captureAuthRequestContext();
    if (!authContext.token) return;

    inFlightSubmitRef.current = true;
    setIsProcessingPayment(true);
    try {
      const res = await axios.post(
        `${backendUrl}/payments/checkout/${encodeURIComponent(targetOrder.orderId)}/recover`,
        {},
        { headers: { Authorization: `Bearer ${authContext.token}` } }
      );
      if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;
      const data = res.data;
      if (!data || (data.orderId && data.orderId !== targetOrder.orderId)) {
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
        return;
      }
      activeOrderVersionRef.current += 1;
      abortRef(activeOrderAbortRef);
      const recoverOutcome = classifySyncOrderOutcome(data);
      if (recoverOutcome === 'manual_resolution') {
        clearVerificationUnresolved(targetOrder.orderId);
        abortRef(snapshotAbortRef);
        navigate(
          `/order-failed?orderId=${encodeURIComponent(targetOrder.orderId)}&reason=manual_resolution`,
          {
            state: {
              orderId: targetOrder.orderId,
              reason:
                data.manualResolution?.userMessage ||
                'Payment received; order requires assistance. Contact customer support for resolution.',
            },
          }
        );
        return;
      }
      if (recoverOutcome === 'externally_resolved') {
        clearVerificationUnresolved(targetOrder.orderId);
        abortRef(snapshotAbortRef);
        navigate(
          `/order-failed?orderId=${encodeURIComponent(targetOrder.orderId)}&reason=externally_resolved`,
          {
            state: {
              orderId: targetOrder.orderId,
              reason:
                data.manualResolution?.userMessage ||
                'An external refund or resolution has been verified for this payment.',
            },
          }
        );
        return;
      }
      if (data.alreadyFinalized || recoverOutcome === 'confirmed') {
        clearVerificationUnresolved(targetOrder.orderId);
        abortRef(snapshotAbortRef);
        await fetchCart();
        if (!isMountedRef.current || !isAuthContextCurrent(authContext)) return;
        navigate(`/order-success?orderId=${encodeURIComponent(data.orderId)}`, {
          state: { orderId: data.orderId },
        });
        return;
      }
      const merged = commitActiveOrder((prev) => mergeActiveOrderUpdate(prev, data));
      commitActiveOrderStatus('active');
      if (merged?.shippingAddress) {
        setSnapshotState('ready');
      } else if (merged?.orderId) {
        setSnapshotState('loading');
        void hydrateOrderSnapshotAddress(merged.orderId);
      } else {
        setSnapshotState('unavailable');
      }
      const mergedActions = getActiveOrderActions(merged || data, {
        unresolvedVerificationOrderIds: unresolvedVerificationRef.current,
      });
      if (!mergedActions.isPendingVerification) {
        setStatusNotice(null);
      }
      if (mergedActions.canResumePayment) {
        openRazorpayCheckout(merged || data, authContext);
      } else {
        setIsProcessingPayment(false);
        inFlightSubmitRef.current = false;
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      const authOutcome = handleCheckoutUnauthorized(err, authContext);
      if (authOutcome.expired || authOutcome.stale) return;
      if (!isAuthContextCurrent(authContext)) return;
      const errData = err?.response?.data || {};
      const msg = errData?.message || 'Unable to recover checkout right now.';
      toast.error(msg);
      if (
        errData?.providerOrderUnconfirmed &&
        !isOrderVerificationUnresolved(targetOrder.orderId, unresolvedVerificationRef.current)
      ) {
        setStatusNotice({
          kind: 'uncertain_provider',
          title: 'Gateway order not yet confirmed',
          message: msg,
          orderId: targetOrder.orderId,
        });
      }
      setIsProcessingPayment(false);
      inFlightSubmitRef.current = false;
      await syncOrderStatus(targetOrder.orderId);
    }
  };

  const handleResumeActivePayment = () => {
    const targetOrder = activeOrderRef.current || activeOrder;
    if (!targetOrder || isProcessingPayment || inFlightSubmitRef.current || inFlightSyncRef.current) {
      return;
    }
    const actions = getActiveOrderActions(targetOrder, {
      unresolvedVerificationOrderIds: unresolvedVerificationRef.current,
    });
    if (!actions.canResumePayment) {
      return;
    }
    const authContext = captureAuthRequestContext();
    if (!authContext.token) return;
    inFlightSubmitRef.current = true;
    setIsProcessingPayment(true);
    openRazorpayCheckout(targetOrder, authContext);
  };

  const checkoutSurface = getCheckoutSurface({
    activeOrderStatus,
    hasActiveOrder: Boolean(activeOrder),
    cartLength: cart.length,
    isCartLoading,
    hasCartLoaded,
    cartError,
  });

  if (checkoutSurface === 'checking_active') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex flex-col font-inter">
        <Navbar />
        <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-16">
          <div
            role="status"
            aria-live="polite"
            data-testid="checkout-active-loading"
            className="max-w-md w-full rounded-2xl border border-[#E8E1D3] bg-white p-6 sm:p-8 shadow-xs space-y-3"
          >
            <h1 className="font-instrument text-3xl text-[#3A332B]">Checking your checkout...</h1>
            <p className="text-sm text-[#5C5140]/85">
              Verifying whether you have an active pending order before loading the form.
            </p>
          </div>
        </main>
        <Footer />
      </div>
    );
  }

  if (checkoutSurface === 'active_lookup_error') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex flex-col font-inter">
        <Navbar />
        <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-16">
          <section
            role="alert"
            data-testid="checkout-active-error"
            className="max-w-lg w-full rounded-2xl border border-[#E8BEB7] bg-white p-6 sm:p-8 shadow-xs space-y-4"
          >
            <h1 className="font-instrument text-3xl text-[#3A332B]">Could not check checkout status</h1>
            <p className="text-sm text-[#5C5140] leading-relaxed">
              {activeOrderError ||
                'We could not verify whether you already have an active pending order. Please retry before starting a new checkout.'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                disabled={isRetryingActiveLookup}
                onClick={() => void loadActiveCheckout({ isRetry: true })}
                className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {isRetryingActiveLookup ? 'Retrying...' : 'Retry'}
              </button>
              <Link
                to="/dashboard"
                className="px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] text-sm font-medium hover:bg-[#FAF4E8] transition-colors"
              >
                Return to Store
              </Link>
            </div>
          </section>
        </main>
        <Footer />
      </div>
    );
  }

  if (checkoutSurface === 'active_order' && activeOrder) {
    const actions = getActiveOrderActions(activeOrder, {
      unresolvedVerificationOrderIds,
    });
    const countdownLabel = getHoldCountdownLabel({
      countdown: activeCountdown,
      paymentState: activeOrder.paymentState,
      isSyncing: isSyncingStatus,
      isPendingVerification: actions.isPendingVerification,
    });
    const activeTotalPaise = Number.isInteger(activeOrder.amountPaise)
      ? activeOrder.amountPaise
      : priceToPaise(activeOrder.amount);
    const activeSubtotalPaise = Number.isInteger(activeOrder.subtotalPaise)
      ? activeOrder.subtotalPaise
      : activeOrder.subtotal !== undefined && activeOrder.subtotal !== null
        ? priceToPaise(activeOrder.subtotal)
        : null;
    const activeShippingPaise = Number.isInteger(activeOrder.shippingPaise)
      ? activeOrder.shippingPaise
      : activeOrder.shippingAmount !== undefined && activeOrder.shippingAmount !== null
        ? priceToPaise(activeOrder.shippingAmount)
        : null;
    const activeItems = Array.isArray(activeOrder.items)
      ? activeOrder.items.map(formatOrderItemDisplayFrontend)
      : [];

    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] font-inter flex flex-col">
        <Navbar />
        <main className="flex-1 w-full max-w-[920px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div>
              <h1 className="font-instrument text-3xl sm:text-4xl text-[#3A332B]">
                Pending Checkout
              </h1>
              <p className="text-sm text-[#5C5140]/80 mt-1">
                Complete, recover, or refresh this pending order before starting a new checkout.
              </p>
            </div>
            <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#FAF4E8] border border-[#DBD0BC] text-xs font-medium text-[#5C5140]">
              Razorpay Test Mode
            </span>
          </div>

          {statusNotice && (
            <div
              data-testid="checkout-status-notice"
              role={statusNotice.kind === 'pending_verification' ? 'status' : 'alert'}
              className={`mb-6 p-4 rounded-xl border text-sm ${
                statusNotice.kind === 'pending_verification'
                  ? 'bg-[#FAF4E8] border-[#5C5140]/40 text-[#3A332B]'
                  : statusNotice.kind === 'dismissed'
                    ? 'bg-[#FAF4E8] border-[#DBD0BC] text-[#5C5140]'
                    : 'bg-[#FDF5F3] border-[#9A3424]/40 text-[#9A3424]'
              }`}
            >
              <p className="font-semibold">{statusNotice.title}</p>
              <p className="text-xs mt-1 opacity-90">{statusNotice.message}</p>
            </div>
          )}

          <section
            data-testid="active-checkout-banner"
            aria-labelledby="active-checkout-heading"
            className="rounded-2xl bg-white border border-[#DBD0BC] shadow-xs p-5 sm:p-8 space-y-6 min-w-0"
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[#E8E1D3] pb-5">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="active-checkout-heading"
                    className="text-xs font-semibold uppercase tracking-wider text-[#5C5140]"
                  >
                    Active Checkout Session
                  </h2>
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-[#FAF4E8] border border-[#DBD0BC] text-[#3A332B] font-medium">
                    {activeOrder.paymentState}
                  </span>
                </div>
                <p className="text-xs text-[#5C5140]/85 [overflow-wrap:anywhere]">
                  Order ID: <span className="font-mono">{activeOrder.orderId}</span>
                </p>
                {countdownLabel && (
                  <p
                    data-testid="active-checkout-countdown"
                    className="text-xs font-medium text-[#5C5140]"
                  >
                    {countdownLabel}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {actions.canResumePayment && (
                  <button
                    type="button"
                    onClick={handleResumeActivePayment}
                    disabled={isProcessingPayment || isSyncingStatus}
                    className="px-4 py-2.5 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Resume Payment
                  </button>
                )}
                {actions.canRecoverOrder && (
                  <button
                    type="button"
                    onClick={handleRecoverActiveOrder}
                    disabled={isProcessingPayment || isSyncingStatus}
                    className="px-4 py-2.5 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Recover Checkout Status
                  </button>
                )}
                {actions.canRefreshStatus && (
                  <button
                    type="button"
                    disabled={isSyncingStatus}
                    onClick={() => void syncOrderStatus(activeOrder.orderId)}
                    className="px-3.5 py-2.5 rounded-lg border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] text-xs font-medium hover:bg-[#E8E1D3] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isSyncingStatus ? 'Refreshing...' : 'Refresh Status'}
                  </button>
                )}
              </div>
            </div>

            {actions.isPendingVerification && (
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl border border-[#DBD0BC] bg-[#FAF4E8] px-4 py-3 text-xs text-[#3A332B]"
              >
                Verification is pending for this payment. Please wait or use Refresh Status above —
                a second payment is disabled while this check is in progress.
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 min-w-0">
              <div className="space-y-3 min-w-0">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5C5140]">
                  Delivery Address (Locked for This Order)
                </h3>
                {snapshotState === 'ready' && activeOrder.shippingAddress ? (
                  <div
                    data-testid="active-order-shipping-snapshot"
                    className="rounded-xl border border-[#E8E1D3] bg-[#FAF4E8]/60 p-4"
                  >
                    <CheckoutAddressSummaryBlock shippingAddress={activeOrder.shippingAddress} />
                    <p className="text-[11px] text-[#5C5140]/80 mt-2.5">
                      Changing your saved addresses will not alter this pending order.
                    </p>
                  </div>
                ) : snapshotState === 'loading' ? (
                  <div
                    role="status"
                    aria-live="polite"
                    data-testid="active-order-snapshot-loading"
                    className="rounded-xl border border-[#E8E1D3] bg-[#FAF4E8]/60 p-4 text-xs text-[#5C5140]"
                  >
                    Loading the delivery address stored on this pending order...
                  </div>
                ) : (
                  <div
                    role="alert"
                    data-testid="active-order-snapshot-unavailable"
                    className="rounded-xl border border-[#E8D2A6] bg-[#FDF5E6] p-4 space-y-2.5 text-xs text-[#6B4A00]"
                  >
                    <p>Could not load the saved delivery snapshot for this pending order right now.</p>
                    <button
                      type="button"
                      onClick={() => void hydrateOrderSnapshotAddress(activeOrder.orderId)}
                      className="px-3 py-1.5 rounded-lg border border-[#5C5140] bg-white text-[#3A332B] font-medium hover:bg-[#FAF4E8] cursor-pointer"
                    >
                      Retry loading address
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-3 min-w-0">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5C5140]">
                  Order Summary (Locked for This Order)
                </h3>
                <div
                  data-testid="active-order-items-summary"
                  className="rounded-xl border border-[#E8E1D3] bg-[#FAF4E8]/40 p-4 space-y-4"
                >
                  {activeItems.length > 0 ? (
                    <div className="space-y-3">
                      {activeItems.map((line, index) => (
                        <div key={line.id || index} className="flex justify-between gap-3 text-sm">
                          <div className="min-w-0">
                            <p className="font-medium text-[#3A332B] [overflow-wrap:anywhere]">
                              {line.quantity}× {line.name}
                            </p>
                            {line.variantLabel && (
                              <p className="text-xs text-[#5C5140]">{line.variantLabel}</p>
                            )}
                            <p className="text-[11px] text-[#5C5140]/75">
                              {line.unitPriceFormatted} each
                            </p>
                          </div>
                          <span className="font-semibold text-[#3A332B] shrink-0">
                            {line.lineSubtotalFormatted}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#5C5140]/85">
                      Item line details are unavailable for this snapshot. Total payable below is
                      from the stored pending order.
                    </p>
                  )}

                  <div className="border-t border-[#E8E1D3] pt-3 space-y-1.5 text-sm">
                    {activeSubtotalPaise !== null && (
                      <div className="flex justify-between text-[#5C5140]">
                        <span>Subtotal</span>
                        <span className="font-medium text-[#3A332B]">
                          {formatPaiseToInr(activeSubtotalPaise)}
                        </span>
                      </div>
                    )}
                    {activeShippingPaise !== null && (
                      <div className="flex justify-between text-[#5C5140]">
                        <span>Shipping</span>
                        <span className="font-medium text-[#3A332B]">
                          {formatPaiseToInr(activeShippingPaise)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-center border-t border-[#E8E1D3] pt-2.5 text-base">
                      <span className="font-semibold text-[#3A332B]">Total Payable</span>
                      <span
                        data-testid="active-order-total"
                        className="font-instrument text-2xl font-bold text-[#3A332B]"
                      >
                        {formatPaiseToInr(activeTotalPaise)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>
        <Footer />
      </div>
    );
  }

  if (checkoutSurface === 'cart_loading') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex flex-col font-inter">
        <Navbar />
        <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-16">
          <div
            role="status"
            aria-live="polite"
            data-testid="checkout-cart-loading"
            className="max-w-md w-full rounded-2xl border border-[#E8E1D3] bg-white p-6 sm:p-8 shadow-xs space-y-3"
          >
            <h1 className="font-instrument text-3xl text-[#3A332B]">Loading your basket...</h1>
            <p className="text-sm text-[#5C5140]/85">Please wait while we confirm your items.</p>
          </div>
        </main>
        <Footer />
      </div>
    );
  }

  if (checkoutSurface === 'cart_error') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex flex-col font-inter">
        <Navbar />
        <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-16">
          <section
            role="alert"
            data-testid="checkout-cart-error"
            className="max-w-lg w-full rounded-2xl border border-[#E8BEB7] bg-white p-6 sm:p-8 shadow-xs space-y-4"
          >
            <h1 className="font-instrument text-3xl text-[#3A332B]">Could not load your basket</h1>
            <p className="text-sm text-[#5C5140] leading-relaxed">{cartError}</p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {isSessionExpired ? (
                <Link
                  to="/signin?redirect=%2Fcheckout"
                  className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] text-sm font-medium hover:bg-[#3A332B] transition-colors"
                >
                  Sign in again
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={isCartLoading}
                  onClick={() => void fetchCart()}
                  className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isCartLoading ? 'Retrying...' : 'Retry'}
                </button>
              )}
              <Link
                to="/dashboard"
                className="px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] text-sm font-medium hover:bg-[#FAF4E8] transition-colors"
              >
                Return to Store
              </Link>
            </div>
          </section>
        </main>
        <Footer />
      </div>
    );
  }

  if (checkoutSurface === 'empty_basket') {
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

  const isSavingOptIn =
    (formPurpose === 'edit_saved' && editActionMode === 'update_saved') ||
    (formPurpose !== 'edit_saved' && saveToBookDraft);
  const showExplicitFormButton =
    formPurpose === 'new_other' || formPurpose === 'edit_saved' || isSavingOptIn;
  const controlsDisabled = isProcessingPayment || isVerifyingBeforePay || isSavingAddress;
  const isBasketUnconfirmed = isCartLoading || !hasCartLoaded || Boolean(cartError);

  const payDisabled =
    controlsDisabled ||
    isBasketUnconfirmed ||
    !effectiveDelivery.ready ||
    quoteSummary.hasUnavailableItems ||
    cart.length === 0 ||
    Boolean(addressConflict);

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] font-inter flex flex-col">
      <Navbar />
      <main className="flex-1 w-full max-w-[1140px] mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 min-w-0">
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

        {/* Status / Error Notice Banner (Fresh Checkout only; active orders render separately) */}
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
              <div className="min-w-0">
                <p className="font-semibold">{statusNotice.title}</p>
                <p className="text-xs mt-1 opacity-90">{statusNotice.message}</p>
              </div>
              {statusNotice.orderId && (
                <button
                  type="button"
                  onClick={() => void syncOrderStatus(statusNotice.orderId)}
                  className="px-3.5 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer shrink-0"
                >
                  Check Order Status
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-col lg:flex-row gap-8 items-start min-w-0">
          {/* LEFT COLUMN: Saved Addresses, Picker, Summary or Shared Delivery Form */}
          <section
            aria-labelledby="checkout-shipping-heading"
            className="flex-1 w-full bg-white p-5 sm:p-8 rounded-2xl border border-[#E8E1D3] shadow-xs min-w-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
              <h2 id="checkout-shipping-heading" className="font-instrument text-2xl text-[#3A332B]">
                Shipping Details
              </h2>
              {addressLoadState === 'ready' && savedAddresses.length > 0 && addressView === 'form' && (
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={restorePreviousSelection}
                  className="text-xs font-medium text-[#5C5140] underline underline-offset-2 hover:text-[#3A332B] cursor-pointer"
                >
                  Back to saved addresses
                </button>
              )}
            </div>

            {addressSuccessNotice && (
              <div
                role="status"
                aria-live="polite"
                className="mb-4 rounded-xl border border-[#C6DEC8] bg-[#EEF5EE] px-4 py-2.5 text-xs sm:text-sm text-[#2F5233]"
              >
                {addressSuccessNotice}
              </div>
            )}

            {/* Service Unavailable Banner (never fakes an empty address book) */}
            {addressLoadState === 'error' && (
              <div
                role="alert"
                data-testid="checkout-address-unavailable"
                className="mb-4 rounded-xl border border-[#E8D2A6] bg-[#FDF5E6] p-3.5 text-xs sm:text-sm text-[#6B4A00] flex flex-wrap items-center justify-between gap-3"
              >
                <p className="min-w-0 flex-1">
                  Saved addresses could not be loaded right now ({addressLoadError}). You can still
                  enter a one-time delivery address below to check out.
                </p>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => void loadAddressBook({ preserveUserState: hasUserInteractedRef.current })}
                  className="px-3.5 py-1.5 rounded-lg border border-[#5C5140] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] cursor-pointer shrink-0"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Stale / Deleted / Verification Conflict Banner before checkout */}
            {addressConflict && (
              <div
                role="alert"
                data-testid="checkout-address-conflict"
                className="mb-5 rounded-xl border border-[#E8BEB7] bg-[#FCECE9] p-4 space-y-3"
              >
                <p className="text-sm font-semibold text-[#9A3424]">Please review your delivery address</p>
                <p className="text-xs sm:text-sm text-[#9A3424]/95 leading-relaxed">
                  {addressConflict.message}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {addressConflict.displayedAddress && (
                    <div
                      data-testid="checkout-conflict-previous"
                      className="rounded-lg border border-[#E8BEB7] bg-white p-3"
                    >
                      <CheckoutAddressSummaryBlock
                        heading="Previously Selected Details (Not Confirmed)"
                        shippingAddress={addressConflict.displayedAddress}
                      />
                    </div>
                  )}
                  {addressConflict.kind === 'stale' && addressConflict.latestAddress && (
                    <div
                      data-testid="checkout-conflict-latest"
                      className="rounded-lg border border-[#DBD0BC] bg-white p-3"
                    >
                      <CheckoutAddressSummaryBlock
                        heading={`Latest Saved Version (${formatAddressLabel(addressConflict.latestAddress)})`}
                        shippingAddress={addressConflict.latestAddress.shippingAddress}
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {addressConflict.kind === 'stale' && addressConflict.latestAddress && (
                    <button
                      type="button"
                      onClick={() => handleSelectSavedAddress(addressConflict.latestAddress)}
                      className="px-3.5 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer"
                    >
                      Use latest saved address
                    </button>
                  )}
                  {addressConflict.kind === 'verify_failed' && (
                    <button
                      type="button"
                      onClick={() => {
                        setAddressConflict(null);
                        void handlePaymentSubmission();
                      }}
                      className="px-3.5 py-2 rounded-lg bg-[#5C5140] text-[#FFF9EE] text-xs font-medium hover:bg-[#3A332B] cursor-pointer"
                    >
                      Retry verification
                    </button>
                  )}
                  {savedAddresses.length > 0 ? (
                    <button
                      type="button"
                      onClick={handleOpenPicker}
                      className="px-3.5 py-2 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] cursor-pointer"
                    >
                      Choose another address
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        previousSelectionRef.current = null;
                        handleOpenNewAddressForm();
                        setFormPurpose('new_empty');
                        setAddressConflict(null);
                      }}
                      className="px-3.5 py-2 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] cursor-pointer"
                    >
                      Enter another address
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmedOneTimeAddress(addressConflict.displayedAddress);
                      setSelectedSource('one_time');
                      setSelectedAddress(null);
                      setAddressConflict(null);
                      setAddressView('summary');
                      setAddressSuccessNotice(
                        'Confirmed displayed details for this order only. Click Pay when ready.'
                      );
                    }}
                    className="px-3.5 py-2 rounded-lg border border-[#9A3424]/40 bg-white text-[#9A3424] text-xs font-medium hover:bg-[#FDF5F3] cursor-pointer"
                  >
                    Use displayed details for this order only
                  </button>
                </div>
              </div>
            )}

            {/* Loading State */}
            {addressView === 'loading' && (
              <div role="status" aria-live="polite" className="space-y-3">
                <p className="text-xs text-[#5C5140]">Loading your saved delivery addresses...</p>
                <div className="h-28 rounded-xl bg-[#FAF4E8] border border-[#E8E1D3] animate-pulse" />
              </div>
            )}

            {/* Inline Radio-Card Address Selector (Baymard / Amazon / Myntra pattern) */}
            {addressView === 'summary' &&
              (savedAddresses.length > 0 || confirmedOneTimeAddress) && (
                <CheckoutAddressSelector
                  savedAddresses={savedAddresses}
                  selectedSource={selectedSource}
                  selectedAddress={selectedAddress}
                  confirmedOneTimeAddress={confirmedOneTimeAddress}
                  conflictedAddressId={addressConflict?.kind === 'stale' ? selectedAddress?.id ?? null : null}
                  showAllSaved={showAllSavedAddresses}
                  onToggleShowAll={() => setShowAllSavedAddresses((prev) => !prev)}
                  onSelectSaved={handleSelectSavedAddress}
                  onSelectOneTime={handleSelectOneTimeAddress}
                  onEditSaved={(entry) => handleOpenEditAddress(entry)}
                  onEditOneTime={() => handleOpenEditAddress(null)}
                  onAddNew={handleOpenNewAddressForm}
                  disabled={controlsDisabled}
                />
              )}

            {/* Shared Delivery Address Form */}
            {addressView === 'form' && (
              <div data-testid="checkout-address-form" className="space-y-4 min-w-0">
                <DeliveryAddressForm
                  idPrefix="checkout-addr"
                  value={formValues}
                  errors={formValidation.errors}
                  touched={formTouched}
                  onChange={handleFormFieldChange}
                  disabled={controlsDisabled}
                  showLabelFields={isSavingOptIn}
                  labelType={labelType}
                  customLabel={customLabel}
                  onLabelTypeChange={(next) => {
                    hasUserInteractedRef.current = true;
                    setLabelType(next);
                    setFormTouched((prev) => ({ ...prev, labelType: true }));
                  }}
                  onCustomLabelChange={(next) => {
                    hasUserInteractedRef.current = true;
                    setCustomLabel(next);
                    setFormTouched((prev) => ({ ...prev, customLabel: true }));
                  }}
                  firstInputRef={firstInputRef}
                  errorBanner={formError}
                  topSlot={
                    formPurpose === 'edit_saved' && editingSavedAddress ? (
                      <fieldset
                        disabled={controlsDisabled}
                        className="rounded-xl border border-[#DBD0BC] bg-[#FAF4E8]/60 p-3.5 space-y-2"
                      >
                        <legend className="text-xs font-semibold text-[#3A332B] px-1">
                          How should we apply changes to &ldquo;{formatAddressLabel(editingSavedAddress)}&rdquo;?
                        </legend>
                        <label className="flex items-start gap-2.5 text-sm text-[#3A332B] cursor-pointer">
                          <input
                            type="radio"
                            name="edit-action-mode"
                            value="one_time"
                            checked={editActionMode === 'one_time'}
                            onChange={() => {
                              hasUserInteractedRef.current = true;
                              setEditActionMode('one_time');
                              setFormError('');
                              setUncertainAddressSave(false);
                              setStaleFormConflict(null);
                            }}
                            className="mt-0.5 accent-[#5C5140] cursor-pointer"
                          />
                          <span>
                            <strong className="font-medium">Use for this order only</strong>
                            <span className="block text-xs text-[#5C5140]">
                              Your saved address stays unchanged.
                            </span>
                          </span>
                        </label>
                        <label className="flex items-start gap-2.5 text-sm text-[#3A332B] cursor-pointer">
                          <input
                            type="radio"
                            name="edit-action-mode"
                            value="update_saved"
                            checked={editActionMode === 'update_saved'}
                            onChange={() => {
                              hasUserInteractedRef.current = true;
                              setEditActionMode('update_saved');
                              setFormError('');
                              setUncertainAddressSave(false);
                              setStaleFormConflict(null);
                            }}
                            className="mt-0.5 accent-[#5C5140] cursor-pointer"
                          />
                          <span>
                            <strong className="font-medium">Update this saved address</strong>
                            <span className="block text-xs text-[#5C5140]">
                              Saves changes to your account immediately when you click &ldquo;Use this address&rdquo;.
                            </span>
                          </span>
                        </label>
                      </fieldset>
                    ) : null
                  }
                  middleSlot={
                    staleFormConflict ? (
                      <div
                        role="status"
                        className="rounded-xl border border-[#E8D2A6] bg-[#FDF5E6] p-3.5 space-y-2 text-xs text-[#6B4A00]"
                      >
                        <p className="font-semibold">Latest saved version found:</p>
                        <p className="text-[#3A332B] [overflow-wrap:anywhere]">
                          <strong>{formatAddressLabel(staleFormConflict)}</strong> —{' '}
                          {staleFormConflict.shippingAddress.recipientName},{' '}
                          {formatFullAddressLines(staleFormConflict.shippingAddress).fullText}, +91{' '}
                          {staleFormConflict.shippingAddress.phone}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSavedAddress(staleFormConflict);
                            setFormValues(normalizeShippingFieldsForForm(staleFormConflict.shippingAddress));
                            setLabelType(staleFormConflict.labelType || 'HOME');
                            setCustomLabel(
                              staleFormConflict.labelType === 'OTHER'
                                ? staleFormConflict.customLabel || ''
                                : ''
                            );
                            setStaleFormConflict(null);
                            setFormError('');
                            setFormTouched({});
                          }}
                          className="px-3 py-1.5 rounded-lg border border-[#5C5140] bg-white text-[#3A332B] font-medium hover:bg-[#FAF4E8] cursor-pointer"
                        >
                          Load latest details
                        </button>
                      </div>
                    ) : uncertainAddressSave ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            const refreshed = await loadAddressBook({ preserveUserState: true });
                            if (refreshed) {
                              setUncertainAddressSave(false);
                              setFormError(
                                'Saved addresses refreshed. Check your saved list before retrying save, or continue without saving.'
                              );
                            }
                          }}
                          className="px-3 py-1.5 rounded-lg border border-[#5C5140] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] cursor-pointer"
                        >
                          Refresh saved addresses
                        </button>
                      </div>
                    ) : null
                  }
                  bottomSlot={
                    formPurpose !== 'edit_saved' ? (
                      <div className="space-y-2.5 pt-2 border-t border-[#E8E1D3]">
                        {addressLoadState === 'ready' && atAddressLimit ? (
                          <p className="text-xs text-[#6B4A00] bg-[#FDF5E6] border border-[#E8D2A6] rounded-lg px-3 py-2">
                            Your address book is full ({maxAddresses}/{maxAddresses}). You can still
                            check out with this address once, or delete an older address in My
                            Account to save new ones.
                          </p>
                        ) : addressLoadState === 'error' ? (
                          <p className="text-xs text-[#5C5140]">
                            Saving to your account is paused while the address service is
                            unavailable. One-time checkout continues normally.
                          </p>
                        ) : (
                          <>
                            <label className="inline-flex items-start gap-2.5 text-sm text-[#3A332B] cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={saveToBookDraft}
                                disabled={controlsDisabled}
                                onChange={(e) => {
                                  hasUserInteractedRef.current = true;
                                  const checked = e.target.checked;
                                  setSaveToBookDraft(checked);
                                  if (checked && savedAddresses.length === 0) {
                                    setMakeDefaultDraft(true);
                                  } else if (!checked) {
                                    setMakeDefaultDraft(false);
                                  }
                                  setFormError('');
                                }}
                                className="mt-0.5 h-4 w-4 accent-[#5C5140] cursor-pointer"
                              />
                              <span>Save this address for future orders</span>
                            </label>

                            {saveToBookDraft && savedAddresses.length === 0 && (
                              <p className="text-xs text-[#5C5140] bg-[#FAF4E8] border border-[#E8E1D3] rounded-lg px-3 py-2">
                                Your first saved address will automatically become your default.
                                Saving takes effect in your account immediately, even if you do not
                                complete payment.
                              </p>
                            )}

                            {saveToBookDraft && savedAddresses.length > 0 && (
                              <div className="space-y-2 pl-6">
                                <label className="inline-flex items-start gap-2.5 text-xs sm:text-sm text-[#3A332B] cursor-pointer select-none">
                                  <input
                                    type="checkbox"
                                    checked={makeDefaultDraft}
                                    disabled={controlsDisabled}
                                    onChange={(e) => setMakeDefaultDraft(e.target.checked)}
                                    className="mt-0.5 h-4 w-4 accent-[#5C5140] cursor-pointer"
                                  />
                                  <span>Make this my default delivery address</span>
                                </label>
                                <p className="text-[11px] text-[#5C5140]/85">
                                  Saving takes effect in your account immediately when you click
                                  &ldquo;Use this address&rdquo;, even if you do not complete
                                  payment.
                                </p>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    ) : editActionMode === 'update_saved' && !editingSavedAddress?.isDefault ? (
                      <label className="inline-flex items-start gap-2.5 text-sm text-[#3A332B] cursor-pointer select-none pt-2 border-t border-[#E8E1D3]">
                        <input
                          type="checkbox"
                          checked={makeDefaultDraft}
                          disabled={controlsDisabled}
                          onChange={(e) => setMakeDefaultDraft(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[#5C5140] cursor-pointer"
                        />
                        <span>Also make this my default delivery address</span>
                      </label>
                    ) : null
                  }
                />

                {showExplicitFormButton && (
                  <div className="flex flex-wrap items-center gap-3 pt-3 border-t border-[#E8E1D3]">
                    <button
                      type="button"
                      data-testid="checkout-use-address-button"
                      disabled={controlsDisabled || uncertainAddressSave || Boolean(staleFormConflict)}
                      onClick={() => void handleConfirmFormAddress()}
                      className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
                    >
                      {isSavingAddress ? 'Saving address...' : 'Use this address'}
                    </button>

                    {isSavingOptIn && (
                      <button
                        type="button"
                        disabled={controlsDisabled}
                        onClick={handleContinueWithoutSaving}
                        className="px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] text-sm font-medium hover:bg-[#EFE5D3] cursor-pointer disabled:opacity-60"
                      >
                        Continue without saving
                      </button>
                    )}

                    {(formPurpose === 'new_other' || formPurpose === 'edit_saved') && (
                      <button
                        type="button"
                        disabled={controlsDisabled}
                        onClick={restorePreviousSelection}
                        className="px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] text-sm font-medium hover:bg-[#FAF4E8] cursor-pointer disabled:opacity-60"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* RIGHT COLUMN: Authoritative Order Summary */}
          <aside className="w-full lg:w-[390px] bg-white p-6 sm:p-8 rounded-2xl border border-[#E8E1D3] shadow-xs min-w-0">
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

            {isBasketUnconfirmed && (
              <div
                role="alert"
                data-testid="checkout-basket-unconfirmed"
                className="mb-5 p-3 rounded-lg bg-[#FDF5E6] border border-[#E8D2A6] text-[#6B4A00] text-xs flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  {cartError
                    ? `Basket could not be refreshed (${cartError}). Displayed items are unconfirmed.`
                    : 'Refreshing basket totals...'}
                </span>
                {cartError && !isSessionExpired && (
                  <button
                    type="button"
                    disabled={isCartLoading}
                    onClick={() => void fetchCart()}
                    className="px-2.5 py-1 rounded-md border border-[#5C5140] bg-white text-[#3A332B] font-medium hover:bg-[#FAF4E8] cursor-pointer disabled:opacity-60"
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            {quoteSummary.hasUnavailableItems && (
              <div className="mb-5 p-3 rounded-lg bg-[#FDF5F3] border border-[#9A3424]/30 text-[#9A3424] text-xs">
                Some items in your basket are unavailable. Please update or remove them before
                checking out.
              </div>
            )}

            <div className="border-t border-[#E8E1D3] pt-4 space-y-2.5 text-sm mb-5">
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

            {/* Always remind shopper which destination will be used before Pay */}
            {effectiveDelivery.ready && !addressConflict && (
              <div className="mb-4 rounded-lg border border-[#E8E1D3] bg-[#FAF4E8]/60 px-3 py-2.5 text-xs text-[#5C5140] [overflow-wrap:anywhere]">
                <span className="font-semibold text-[#3A332B]">Delivering to:</span>{' '}
                {effectiveDelivery.sanitized.recipientName} —{' '}
                {formatFullAddressLines(effectiveDelivery.sanitized).localityLine}
              </div>
            )}

            <button
              type="button"
              data-testid="checkout-pay-button"
              onClick={handlePaymentSubmission}
              disabled={payDisabled}
              className={`w-full py-3.5 px-5 rounded-[10px] text-[15px] font-medium transition-all ${
                payDisabled
                  ? 'bg-[#DBD0BC] text-[#5C5140]/60 cursor-not-allowed'
                  : 'bg-[#5C5140] hover:bg-[#3A332B] text-[#FFF9EE] cursor-pointer shadow-sm'
              }`}
            >
              {isVerifyingBeforePay
                ? 'Checking address...'
                : isProcessingPayment
                  ? 'Processing...'
                  : isBasketUnconfirmed
                    ? 'Confirm Basket to Pay'
                    : quoteSummary.hasUnavailableItems
                      ? 'Resolve Unavailable Items First'
                      : addressConflict
                        ? 'Review Address Notice Above'
                        : isSavingOptIn && addressView === 'form'
                          ? 'Click "Use this address" First'
                          : !effectiveDelivery.ready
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

export default function Checkout() {
  const navigate = useNavigate();
  const [sessionState, setSessionState] = useState(() => ({
    token: readSessionToken(),
    generation: getSessionGeneration(),
    expiredMessage: '',
  }));

  useEffect(() => {
    const unsubscribe = subscribeSessionChanges((event) => {
      if (event.type === 'expired') {
        setSessionState({
          token: null,
          generation: event.generation ?? getSessionGeneration(),
          expiredMessage: event.message || SESSION_EXPIRED_MESSAGE,
        });
      } else if (event.type === 'signed_out') {
        setSessionState({
          token: null,
          generation: event.generation ?? getSessionGeneration(),
          expiredMessage: '',
        });
        navigate('/signin?redirect=%2Fcheckout', { replace: true });
      } else if (event.type === 'changed') {
        setSessionState({
          token: event.token || readSessionToken(),
          generation: event.generation ?? getSessionGeneration(),
          expiredMessage: '',
        });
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
  }, [navigate]);

  useEffect(() => {
    if (!sessionState.token && !sessionState.expiredMessage) {
      navigate('/signin?redirect=/checkout', { replace: true });
    }
  }, [navigate, sessionState.expiredMessage, sessionState.token]);

  const handleSessionExpired = useCallback((message) => {
    setSessionState({
      token: null,
      generation: getSessionGeneration(),
      expiredMessage: message || SESSION_EXPIRED_MESSAGE,
    });
  }, []);

  if (sessionState.expiredMessage) {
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
              {sessionState.expiredMessage}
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

  if (!sessionState.token) {
    return null;
  }

  return (
    <CheckoutSessionView
      key={`${sessionState.generation}:${sessionState.token}`}
      onSessionExpired={handleSessionExpired}
    />
  );
}
