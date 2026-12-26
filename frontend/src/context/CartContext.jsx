import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import {
  calculateCartTotalsPaise,
  createLineMutationCoordinator,
  findCartLineForTarget,
  normalizeCartResponseItems,
  shouldApplyAsyncCartResponse,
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

const CartContext = createContext();
const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';
const GUEST_ID_REGEX =
  /^guest_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CartProvider = ({ children }) => {
  const [cart, setCart] = useState([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCartLoading, setIsCartLoading] = useState(true);
  const [hasCartLoaded, setHasCartLoaded] = useState(false);
  const [cartError, setCartError] = useState(null);
  const [isSessionExpired, setIsSessionExpired] = useState(false);

  const sessionEpochRef = useRef(0);
  const fetchSeqRef = useRef(0);
  const fetchAbortRef = useRef(null);
  const lineCoordinatorRef = useRef(null);
  if (!lineCoordinatorRef.current) {
    lineCoordinatorRef.current = createLineMutationCoordinator();
  }
  const inFlightAddKeysRef = useRef(new Set());
  const cartRef = useRef(cart);
  cartRef.current = cart;

  const openCart = useCallback(() => setIsCartOpen(true), []);
  const closeCart = useCallback(() => setIsCartOpen(false), []);

  const getGuestId = useCallback(() => {
    let id = localStorage.getItem('guestId');
    if (!id || !GUEST_ID_REGEX.test(id)) {
      id = 'guest_' + crypto.randomUUID();
      localStorage.setItem('guestId', id);
    }
    return id;
  }, []);

  const getSessionSnapshot = useCallback(() => {
    const authContext = captureAuthRequestContext();
    if (authContext.token) {
      return {
        sessionKey: `user:${authContext.token}:g${authContext.generation}`,
        headers: { Authorization: `Bearer ${authContext.token}` },
        isAuthenticated: true,
        guestId: null,
        authContext,
      };
    }
    const guestId = getGuestId();
    return {
      sessionKey: `guest:${guestId}:g${authContext.generation}`,
      headers: { 'x-guest-id': guestId },
      isAuthenticated: false,
      guestId,
      authContext,
    };
  }, [getGuestId]);

  const abortActiveFetch = useCallback(() => {
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
      fetchAbortRef.current = null;
    }
  }, []);

  const resetSessionCart = useCallback(() => {
    abortActiveFetch();
    sessionEpochRef.current += 1;
    fetchSeqRef.current += 1;
    lineCoordinatorRef.current.resetAll();
    inFlightAddKeysRef.current.clear();
    setCart([]);
    setHasCartLoaded(false);
    setCartError(null);
    setIsSessionExpired(false);
  }, [abortActiveFetch]);

  const applyExpiredCartState = useCallback(
    (message = SESSION_EXPIRED_MESSAGE) => {
      abortActiveFetch();
      sessionEpochRef.current += 1;
      fetchSeqRef.current += 1;
      lineCoordinatorRef.current.resetAll();
      inFlightAddKeysRef.current.clear();
      setCart([]);
      setHasCartLoaded(false);
      setIsCartLoading(false);
      setIsSessionExpired(true);
      setCartError(message || SESSION_EXPIRED_MESSAGE);
    },
    [abortActiveFetch]
  );

  const handlePossibleAuthFailure = useCallback(
    (err, snapshot) => {
      const status = err?.response?.status;
      if (status !== 401 || !snapshot?.isAuthenticated || !snapshot?.authContext?.token) {
        return { expired: false, stale: false };
      }

      const result = handleProtectedUnauthorized({
        requestToken: snapshot.authContext.token,
        requestGeneration: snapshot.authContext.generation,
        message: SESSION_EXPIRED_MESSAGE,
      });

      if (result.handled || result.alreadyExpired) {
        applyExpiredCartState(result.message || SESSION_EXPIRED_MESSAGE);
        return { expired: true, stale: false };
      }

      // Stale 401 from a previous session/account: ignore without touching current session
      return { expired: false, stale: true };
    },
    [applyExpiredCartState]
  );

  const fetchCart = useCallback(async () => {
    abortActiveFetch();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    const requestEpoch = sessionEpochRef.current;
    const requestSeq = ++fetchSeqRef.current;
    const snapshot = getSessionSnapshot();
    const { sessionKey: requestSessionKey, headers, isAuthenticated, authContext } = snapshot;

    setIsCartLoading(true);
    setCartError(null);
    setIsSessionExpired(false);
    try {
      const res = await axios.get(`${backendUrl}/cart`, {
        headers,
        signal: controller.signal,
      });
      const currentSnapshot = getSessionSnapshot();
      if (isAuthenticated && !isAuthContextCurrent(authContext)) {
        return null;
      }
      if (
        !shouldApplyAsyncCartResponse({
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestSeq,
          latestSeq: fetchSeqRef.current,
          requestSessionKey,
          currentSessionKey: currentSnapshot.sessionKey,
        })
      ) {
        return null;
      }

      const normalized = normalizeCartResponseItems(res.data?.items);
      setCart(normalized);
      setHasCartLoaded(true);
      return normalized;
    } catch (err) {
      if (
        axios.isCancel?.(err) ||
        err?.code === 'ERR_CANCELED' ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError'
      ) {
        return null;
      }

      const authOutcome = handlePossibleAuthFailure(err, snapshot);
      if (authOutcome.expired || authOutcome.stale) {
        return null;
      }

      const currentSnapshot = getSessionSnapshot();
      if (isAuthenticated && !isAuthContextCurrent(authContext)) {
        return null;
      }
      if (
        shouldApplyAsyncCartResponse({
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestSeq,
          latestSeq: fetchSeqRef.current,
          requestSessionKey,
          currentSessionKey: currentSnapshot.sessionKey,
        })
      ) {
        console.error('Failed to fetch remote cart', getSafeErrorLogInfo(err));
        setCartError(err.response?.data?.message || 'Failed to load basket.');
      }
      return null;
    } finally {
      if (fetchAbortRef.current === controller) {
        fetchAbortRef.current = null;
      }
      if (
        requestEpoch === sessionEpochRef.current &&
        requestSeq === fetchSeqRef.current
      ) {
        setIsCartLoading(false);
      }
    }
  }, [abortActiveFetch, getSessionSnapshot, handlePossibleAuthFailure]);

  useEffect(() => {
    fetchCart();
    return () => {
      abortActiveFetch();
    };
  }, [abortActiveFetch, fetchCart]);

  useEffect(() => {
    const unsubscribe = subscribeSessionChanges((event) => {
      if (event.type === 'expired') {
        applyExpiredCartState(event.message || SESSION_EXPIRED_MESSAGE);
      } else if (event.type === 'signed_out') {
        resetSessionCart();
      } else if (event.type === 'changed') {
        resetSessionCart();
        void fetchCart();
      }
    });

    const handleStorageChange = (event) => {
      if (event.key === 'token' || event.key === null) {
        notifyExternalTokenChange(readSessionToken(), { dedupe: true });
      } else if (event.key === 'guestId' && !readSessionToken()) {
        resetSessionCart();
        void fetchCart();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [applyExpiredCartState, fetchCart, resetSessionCart]);

  const addToCart = useCallback(
    async (productOrPayload, requestedQty = 1, variantIdArg = null) => {
      const isStructuredPayload =
        productOrPayload &&
        typeof productOrPayload === 'object' &&
        !productOrPayload.id &&
        !productOrPayload._id &&
        (productOrPayload.product || productOrPayload.productId);

      const productObj = isStructuredPayload
        ? productOrPayload.product || null
        : productOrPayload;
      const productId = isStructuredPayload
        ? productOrPayload.productId || productObj?.id || productObj?._id
        : productObj?.id || productObj?._id;
      const variantId = isStructuredPayload
        ? productOrPayload.variantId ?? null
        : variantIdArg ?? productObj?.selectedVariantId ?? null;
      const quantity = isStructuredPayload
        ? productOrPayload.quantity ?? productOrPayload.qty ?? 1
        : requestedQty;

      if (!productId) {
        toast.error('Product information is missing.');
        return { ok: false, message: 'Product information is missing.' };
      }

      const targetKey = `${productId}::${variantId || 'LEGACY'}`;
      if (inFlightAddKeysRef.current.has(targetKey)) {
        return { ok: false, busy: true };
      }

      inFlightAddKeysRef.current.add(targetKey);
      const requestEpoch = sessionEpochRef.current;
      const snapshot = getSessionSnapshot();
      const { sessionKey: requestSessionKey, headers, guestId, isAuthenticated, authContext } =
        snapshot;

      try {
        const body = {
          productId,
          quantity,
          ...(variantId ? { variantId } : {}),
          ...(!headers.Authorization && guestId ? { guestId } : {}),
        };

        const res = await axios.post(`${backendUrl}/cart/add`, body, { headers });
        const { sessionKey: currentSessionKey } = getSessionSnapshot();
        if (isAuthenticated && !isAuthContextCurrent(authContext)) {
          return { ok: false, stale: true };
        }
        if (
          requestEpoch === sessionEpochRef.current &&
          requestSessionKey === currentSessionKey
        ) {
          if (res.data?.cart?.items) {
            fetchSeqRef.current += 1;
            setCart(normalizeCartResponseItems(res.data.cart.items));
            setHasCartLoaded(true);
            setCartError(null);
            setIsSessionExpired(false);
          } else {
            await fetchCart();
          }
          setIsCartOpen(true);
          toast.success(`Added ${productObj?.name || 'item'} to basket!`);
        }
        return { ok: true, cartItemId: res.data?.cartItemId || null };
      } catch (err) {
        const authOutcome = handlePossibleAuthFailure(err, snapshot);
        if (authOutcome.expired) {
          toast.error(SESSION_EXPIRED_MESSAGE);
          return { ok: false, status: 401, message: SESSION_EXPIRED_MESSAGE };
        }
        if (authOutcome.stale || (isAuthenticated && !isAuthContextCurrent(authContext))) {
          return { ok: false, stale: true };
        }
        const message = err.response?.data?.message || 'Failed to add item to cart.';
        const status = err.response?.status;
        // Refresh authoritative basket before allowing any manual retry after uncertain/server outcomes
        await fetchCart();
        toast.error(message);
        return { ok: false, status, message };
      } finally {
        if (requestEpoch === sessionEpochRef.current) {
          inFlightAddKeysRef.current.delete(targetKey);
        }
      }
    },
    [fetchCart, getSessionSnapshot, handlePossibleAuthFailure]
  );

  const removeFromCart = useCallback(
    async (lineIdOrProductId, maybeVariantId = undefined) => {
      const currentCart = cartRef.current;
      const targetLine =
        currentCart.find(
          (item) =>
            (item.cartItemId && String(item.cartItemId) === String(lineIdOrProductId)) ||
            String(item.id) === String(lineIdOrProductId)
        ) ||
        findCartLineForTarget(currentCart, {
          productId: lineIdOrProductId,
          variantId: maybeVariantId ?? null,
        });

      const lineKey = targetLine?.cartItemId || targetLine?.id || lineIdOrProductId;
      const requestEpoch = sessionEpochRef.current;
      const snapshot = getSessionSnapshot();
      const { sessionKey: requestSessionKey, headers, isAuthenticated, authContext } = snapshot;

      setCart((prevCart) =>
        prevCart.filter((item) => {
          if (targetLine?.cartItemId) {
            return String(item.cartItemId || item.id) !== String(targetLine.cartItemId);
          }
          return String(item.id) !== String(lineKey);
        })
      );

      try {
        const endpoint = targetLine?.cartItemId
          ? `${backendUrl}/cart/items/${targetLine.cartItemId}`
          : `${backendUrl}/cart/remove/${lineIdOrProductId}`;
        const res = await axios.delete(endpoint, { headers });

        const { sessionKey: currentSessionKey } = getSessionSnapshot();
        if (isAuthenticated && !isAuthContextCurrent(authContext)) {
          return { ok: false, stale: true };
        }
        if (
          requestEpoch === sessionEpochRef.current &&
          requestSessionKey === currentSessionKey &&
          res.data?.cart?.items
        ) {
          fetchSeqRef.current += 1;
          setCart(normalizeCartResponseItems(res.data.cart.items));
          setHasCartLoaded(true);
          setCartError(null);
          setIsSessionExpired(false);
        }
        toast.success('Item removed from basket');
        return { ok: true };
      } catch (err) {
        const authOutcome = handlePossibleAuthFailure(err, snapshot);
        if (authOutcome.expired) {
          toast.error(SESSION_EXPIRED_MESSAGE);
          return { ok: false, status: 401 };
        }
        if (authOutcome.stale || (isAuthenticated && !isAuthContextCurrent(authContext))) {
          return { ok: false, stale: true };
        }
        await fetchCart();
        toast.error(err.response?.data?.message || 'Failed to remove item');
        return { ok: false };
      }
    },
    [fetchCart, getSessionSnapshot, handlePossibleAuthFailure]
  );

  const updateQuantity = useCallback(
    async (lineIdOrProductId, newQty, maybeVariantId = undefined) => {
      if (newQty <= 0) {
        return removeFromCart(lineIdOrProductId, maybeVariantId);
      }

      const currentCart = cartRef.current;
      const targetLine =
        currentCart.find(
          (item) =>
            (item.cartItemId && String(item.cartItemId) === String(lineIdOrProductId)) ||
            String(item.id) === String(lineIdOrProductId)
        ) ||
        findCartLineForTarget(currentCart, {
          productId: lineIdOrProductId,
          variantId: maybeVariantId ?? null,
        });

      if (!targetLine) {
        await fetchCart();
        return { ok: false };
      }

      const lineId = targetLine.cartItemId || targetLine.id;
      const requestEpoch = sessionEpochRef.current;
      const snapshot = getSessionSnapshot();
      const { sessionKey: requestSessionKey, headers, isAuthenticated, authContext } = snapshot;

      setCart((prevCart) =>
        prevCart.map((item) => {
          const itemKey = item.cartItemId || item.id;
          if (String(itemKey) !== String(lineId)) return item;
          return {
            ...item,
            qty: newQty,
            quantity: newQty,
            lineTotalPaise: (item.unitPricePaise || 0) * newQty,
          };
        })
      );

      await lineCoordinatorRef.current.enqueue(
        lineId,
        newQty,
        async (qtyToSync) => {
          const endpoint = targetLine.cartItemId
            ? `${backendUrl}/cart/items/${targetLine.cartItemId}`
            : `${backendUrl}/cart/update`;
          const payload = targetLine.cartItemId
            ? { quantity: qtyToSync }
            : {
                productId: targetLine.productId,
                ...(targetLine.variantId ? { variantId: targetLine.variantId } : {}),
                quantity: qtyToSync,
              };

          const res = await axios.put(endpoint, payload, { headers });
          const { sessionKey: currentSessionKey } = getSessionSnapshot();
          if (isAuthenticated && !isAuthContextCurrent(authContext)) {
            return;
          }
          if (
            requestEpoch === sessionEpochRef.current &&
            requestSessionKey === currentSessionKey &&
            res.data?.cart?.items
          ) {
            fetchSeqRef.current += 1;
            setCart(normalizeCartResponseItems(res.data.cart.items));
            setHasCartLoaded(true);
            setCartError(null);
            setIsSessionExpired(false);
          }
        },
        async (err) => {
          const authOutcome = handlePossibleAuthFailure(err, snapshot);
          if (authOutcome.expired) {
            toast.error(SESSION_EXPIRED_MESSAGE);
            return;
          }
          if (authOutcome.stale || (isAuthenticated && !isAuthContextCurrent(authContext))) {
            return;
          }
          await fetchCart();
          toast.error(err.response?.data?.message || 'Failed to update quantity');
        }
      );

      return { ok: true };
    },
    [fetchCart, getSessionSnapshot, handlePossibleAuthFailure, removeFromCart]
  );

  const clearCart = useCallback(async () => {
    const requestEpoch = sessionEpochRef.current;
    const snapshot = getSessionSnapshot();
    const { sessionKey: requestSessionKey, headers, isAuthenticated, authContext } = snapshot;
    lineCoordinatorRef.current.resetAll();
    setCart([]);

    try {
      await axios.delete(`${backendUrl}/cart/clear`, { headers });
      const { sessionKey: currentSessionKey } = getSessionSnapshot();
      if (isAuthenticated && !isAuthContextCurrent(authContext)) {
        return;
      }
      if (
        requestEpoch === sessionEpochRef.current &&
        requestSessionKey === currentSessionKey
      ) {
        setCart([]);
      }
    } catch (err) {
      const authOutcome = handlePossibleAuthFailure(err, snapshot);
      if (authOutcome.expired || authOutcome.stale) {
        return;
      }
      if (isAuthenticated && !isAuthContextCurrent(authContext)) {
        return;
      }
      console.error('Failed to clear backend cart', getSafeErrorLogInfo(err));
      await fetchCart();
    }
  }, [fetchCart, getSessionSnapshot, handlePossibleAuthFailure]);

  const mergeGuestCart = useCallback(
    async (explicitGuestId = null) => {
      const authContext = captureAuthRequestContext();
      const guestId = explicitGuestId || localStorage.getItem('guestId');
      if (!authContext.token) {
        return { merged: false, skipped: true };
      }
      if (!guestId || !GUEST_ID_REGEX.test(guestId)) {
        localStorage.removeItem('guestId');
        await fetchCart();
        return { merged: false, skipped: true };
      }

      const snapshot = { isAuthenticated: true, authContext };
      const requestEpoch = sessionEpochRef.current;
      try {
        const res = await axios.post(
          `${backendUrl}/cart/merge`,
          { guestId },
          { headers: { Authorization: `Bearer ${authContext.token}` } }
        );

        if (!isAuthContextCurrent(authContext)) {
          return { merged: false, stale: true };
        }

        localStorage.removeItem('guestId');
        if (requestEpoch === sessionEpochRef.current) {
          if (res.data?.cart?.items) {
            fetchSeqRef.current += 1;
            setCart(normalizeCartResponseItems(res.data.cart.items));
            setHasCartLoaded(true);
            setCartError(null);
            setIsSessionExpired(false);
          } else {
            await fetchCart();
          }

          const adjustments = res.data?.adjustments;
          if (Array.isArray(adjustments) && adjustments.length > 0) {
            toast('Some basket quantities were adjusted to match current availability.', {
              icon: 'ℹ️',
            });
          }
        }
        return res.data;
      } catch (err) {
        const authOutcome = handlePossibleAuthFailure(err, snapshot);
        if (authOutcome.expired || authOutcome.stale) {
          throw err;
        }
        if (err.response?.status === 400) {
          localStorage.removeItem('guestId');
        }
        await fetchCart();
        throw err;
      }
    },
    [fetchCart, handlePossibleAuthFailure]
  );

  const cartSummary = useMemo(() => calculateCartTotalsPaise(cart), [cart]);

  return (
    <CartContext.Provider
      value={{
        cart,
        cartSummary,
        isCartLoading,
        hasCartLoaded,
        cartError,
        isSessionExpired,
        isCartOpen,
        setIsCartOpen,
        openCart,
        closeCart,
        addToCart,
        updateQuantity,
        removeFromCart,
        clearCart,
        fetchCart,
        getGuestId,
        mergeGuestCart,
        resetSessionCart,
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCart = () => useContext(CartContext);
