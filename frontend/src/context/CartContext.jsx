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

const CartContext = createContext();
const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';
const GUEST_ID_REGEX =
  /^guest_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CartProvider = ({ children }) => {
  const [cart, setCart] = useState([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCartLoading, setIsCartLoading] = useState(false);
  const [cartError, setCartError] = useState(null);

  const sessionEpochRef = useRef(0);
  const fetchSeqRef = useRef(0);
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
    const token = localStorage.getItem('token');
    if (token) {
      return {
        sessionKey: `user:${token}`,
        headers: { Authorization: `Bearer ${token}` },
        isAuthenticated: true,
        guestId: null,
      };
    }
    const guestId = getGuestId();
    return {
      sessionKey: `guest:${guestId}`,
      headers: { 'x-guest-id': guestId },
      isAuthenticated: false,
      guestId,
    };
  }, [getGuestId]);

  const resetSessionCart = useCallback(() => {
    sessionEpochRef.current += 1;
    fetchSeqRef.current += 1;
    lineCoordinatorRef.current.resetAll();
    inFlightAddKeysRef.current.clear();
    setCart([]);
    setCartError(null);
  }, []);

  const fetchCart = useCallback(async () => {
    const requestEpoch = sessionEpochRef.current;
    const requestSeq = ++fetchSeqRef.current;
    const { sessionKey: requestSessionKey, headers } = getSessionSnapshot();

    setIsCartLoading(true);
    setCartError(null);
    try {
      const res = await axios.get(`${backendUrl}/cart`, { headers });
      const { sessionKey: currentSessionKey } = getSessionSnapshot();
      if (
        !shouldApplyAsyncCartResponse({
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestSeq,
          latestSeq: fetchSeqRef.current,
          requestSessionKey,
          currentSessionKey,
        })
      ) {
        return null;
      }

      const normalized = normalizeCartResponseItems(res.data?.items);
      setCart(normalized);
      return normalized;
    } catch (err) {
      const { sessionKey: currentSessionKey } = getSessionSnapshot();
      if (
        shouldApplyAsyncCartResponse({
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestSeq,
          latestSeq: fetchSeqRef.current,
          requestSessionKey,
          currentSessionKey,
        })
      ) {
        console.error('Failed to fetch remote cart', err);
        setCartError(err.response?.data?.message || 'Failed to load basket.');
      }
      return null;
    } finally {
      if (
        requestEpoch === sessionEpochRef.current &&
        requestSeq === fetchSeqRef.current
      ) {
        setIsCartLoading(false);
      }
    }
  }, [getSessionSnapshot]);

  useEffect(() => {
    fetchCart();
  }, [fetchCart]);

  useEffect(() => {
    const handleStorageChange = (event) => {
      if (event.key === 'token' || event.key === 'guestId') {
        resetSessionCart();
        fetchCart();
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [fetchCart, resetSessionCart]);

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
      const { sessionKey: requestSessionKey, headers, guestId } = getSessionSnapshot();

      try {
        const body = {
          productId,
          quantity,
          ...(variantId ? { variantId } : {}),
          ...(!headers.Authorization && guestId ? { guestId } : {}),
        };

        const res = await axios.post(`${backendUrl}/cart/add`, body, { headers });
        const { sessionKey: currentSessionKey } = getSessionSnapshot();
        if (
          requestEpoch === sessionEpochRef.current &&
          requestSessionKey === currentSessionKey
        ) {
          if (res.data?.cart?.items) {
            fetchSeqRef.current += 1;
            setCart(normalizeCartResponseItems(res.data.cart.items));
          } else {
            await fetchCart();
          }
          setIsCartOpen(true);
          toast.success(`Added ${productObj?.name || 'item'} to basket!`);
        }
        return { ok: true, cartItemId: res.data?.cartItemId || null };
      } catch (err) {
        const message = err.response?.data?.message || 'Failed to add item to cart.';
        const status = err.response?.status;
        // Refresh authoritative basket before allowing any manual retry after uncertain/server outcomes
        await fetchCart();
        toast.error(message);
        return { ok: false, status, message };
      } finally {
        inFlightAddKeysRef.current.delete(targetKey);
      }
    },
    [fetchCart, getSessionSnapshot]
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
      const { sessionKey: requestSessionKey, headers } = getSessionSnapshot();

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
        if (
          requestEpoch === sessionEpochRef.current &&
          requestSessionKey === currentSessionKey &&
          res.data?.cart?.items
        ) {
          fetchSeqRef.current += 1;
          setCart(normalizeCartResponseItems(res.data.cart.items));
        }
        toast.success('Item removed from basket');
        return { ok: true };
      } catch (err) {
        await fetchCart();
        toast.error(err.response?.data?.message || 'Failed to remove item');
        return { ok: false };
      }
    },
    [fetchCart, getSessionSnapshot]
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
      const { sessionKey: requestSessionKey, headers } = getSessionSnapshot();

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
          if (
            requestEpoch === sessionEpochRef.current &&
            requestSessionKey === currentSessionKey &&
            res.data?.cart?.items
          ) {
            fetchSeqRef.current += 1;
            setCart(normalizeCartResponseItems(res.data.cart.items));
          }
        },
        async (err) => {
          await fetchCart();
          toast.error(err.response?.data?.message || 'Failed to update quantity');
        }
      );

      return { ok: true };
    },
    [fetchCart, getSessionSnapshot, removeFromCart]
  );

  const clearCart = useCallback(async () => {
    const requestEpoch = sessionEpochRef.current;
    const { sessionKey: requestSessionKey, headers } = getSessionSnapshot();
    lineCoordinatorRef.current.resetAll();
    setCart([]);

    try {
      await axios.delete(`${backendUrl}/cart/clear`, { headers });
      const { sessionKey: currentSessionKey } = getSessionSnapshot();
      if (
        requestEpoch === sessionEpochRef.current &&
        requestSessionKey === currentSessionKey
      ) {
        setCart([]);
      }
    } catch (err) {
      console.error('Failed to clear backend cart', err);
      await fetchCart();
    }
  }, [fetchCart, getSessionSnapshot]);

  const mergeGuestCart = useCallback(
    async (explicitGuestId = null) => {
      const token = localStorage.getItem('token');
      const guestId = explicitGuestId || localStorage.getItem('guestId');
      if (!token) {
        return { merged: false, skipped: true };
      }
      if (!guestId || !GUEST_ID_REGEX.test(guestId)) {
        localStorage.removeItem('guestId');
        await fetchCart();
        return { merged: false, skipped: true };
      }

      const requestEpoch = sessionEpochRef.current;
      try {
        const res = await axios.post(
          `${backendUrl}/cart/merge`,
          { guestId },
          { headers: { Authorization: `Bearer ${token}` } }
        );

        localStorage.removeItem('guestId');
        if (requestEpoch === sessionEpochRef.current) {
          if (res.data?.cart?.items) {
            fetchSeqRef.current += 1;
            setCart(normalizeCartResponseItems(res.data.cart.items));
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
        if (err.response?.status === 400) {
          localStorage.removeItem('guestId');
        }
        await fetchCart();
        throw err;
      }
    },
    [fetchCart]
  );

  const cartSummary = useMemo(() => calculateCartTotalsPaise(cart), [cart]);

  return (
    <CartContext.Provider
      value={{
        cart,
        cartSummary,
        isCartLoading,
        cartError,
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
