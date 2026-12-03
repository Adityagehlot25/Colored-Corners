import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { BrandLogo } from '../icons';
import {
  classifySellerApiError,
  fetchSellerInventory,
  fetchSellerOrders,
} from '../../utils/sellerApi';

function SellerSidebarContent({
  isProductsActive,
  isOrdersActive,
  newOrdersCount,
  onNavigateLink,
  onGuardedLinkClick,
  onLogout,
  onCloseMobile,
}) {
  const handleNavClick = (e, to) => {
    if (onNavigateLink) onNavigateLink();
    if (onGuardedLinkClick) onGuardedLinkClick(e, to);
  };

  return (
    <div className="flex flex-col h-full justify-between p-5">
      <div>
        {/* Brand Identity + Workspace Label */}
        <div className="flex items-start justify-between gap-2 pb-5 border-b border-[#E8E1D3]">
          <Link
            to="/"
            onClick={(e) => handleNavClick(e, '/')}
            className="flex items-center gap-3 group min-w-0"
          >
            <BrandLogo className="w-9 h-10 shrink-0 transition-transform duration-200 group-hover:scale-105" />
            <div className="min-w-0">
              <span className="block font-instrument text-2xl leading-none text-[#3A332B] truncate">
                Coloured Corners
              </span>
              <span className="inline-block mt-1.5 px-2 py-0.5 rounded-full bg-[#DBD0BC]/70 text-[#3A332B] font-inter text-[11px] font-semibold tracking-wide uppercase">
                Seller Workspace
              </span>
            </div>
          </Link>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close seller menu"
              className="p-1.5 rounded-lg text-[#5C5140] hover:bg-[#DBD0BC]/50 hover:text-[#3A332B] transition-colors cursor-pointer shrink-0"
            >
              ✕
            </button>
          )}
        </div>

        {/* Primary Workspace Navigation */}
        <nav aria-label="Seller Workspace Navigation" className="mt-6 flex flex-col gap-1.5">
          <Link
            to="/seller/products"
            onClick={(e) => handleNavClick(e, '/seller/products')}
            aria-current={isProductsActive ? 'page' : undefined}
            className={`flex items-center justify-between px-3.5 py-2.5 rounded-[10px] font-inter text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5C5140] ${
              isProductsActive
                ? 'bg-[#5C5140] text-[#FFF9EE] shadow-xs'
                : 'text-[#3A332B] hover:bg-[#DBD0BC]/50'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
                <line x1="12" y1="22.08" x2="12" y2="12" />
              </svg>
              My Products
            </span>
          </Link>

          <Link
            to="/seller/orders"
            onClick={(e) => handleNavClick(e, '/seller/orders')}
            aria-current={isOrdersActive ? 'page' : undefined}
            className={`flex items-center justify-between px-3.5 py-2.5 rounded-[10px] font-inter text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5C5140] ${
              isOrdersActive
                ? 'bg-[#5C5140] text-[#FFF9EE] shadow-xs'
                : 'text-[#3A332B] hover:bg-[#DBD0BC]/50'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="1" y="3" width="15" height="13" />
                <polygon points="16 8 20 8 23 11 23 16 16 16 16 8" />
                <circle cx="5.5" cy="18.5" r="2.5" />
                <circle cx="18.5" cy="18.5" r="2.5" />
              </svg>
              Orders
            </span>
            {newOrdersCount > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-inter font-semibold leading-none ${
                  isOrdersActive
                    ? 'bg-[#FFF9EE] text-[#3A332B]'
                    : 'bg-[#2F5233] text-[#FFF9EE]'
                }`}
              >
                {newOrdersCount} New
              </span>
            )}
          </Link>
        </nav>
      </div>

      {/* Storefront & Account Links */}
      <div className="pt-4 border-t border-[#E8E1D3] flex flex-col gap-1.5">
        <Link
          to="/dashboard"
          onClick={(e) => handleNavClick(e, '/dashboard')}
          className="flex items-center gap-2.5 px-3.5 py-2 rounded-[10px] font-inter text-sm font-medium text-[#5C5140] hover:text-[#3A332B] hover:bg-[#DBD0BC]/40 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5C5140]"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M19 12H5" />
            <polyline points="12 19 5 12 12 5" />
          </svg>
          Back to Shop
        </Link>

        <Link
          to="/profile"
          onClick={(e) => handleNavClick(e, '/profile')}
          className="flex items-center gap-2.5 px-3.5 py-2 rounded-[10px] font-inter text-sm font-medium text-[#5C5140] hover:text-[#3A332B] hover:bg-[#DBD0BC]/40 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5C5140]"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          My Account
        </Link>

        <button
          type="button"
          onClick={onLogout}
          className="flex items-center gap-2.5 px-3.5 py-2 rounded-[10px] font-inter text-sm font-medium text-[#9A3424] hover:bg-[#FCECE9] transition-colors cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5C5140]"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
          Log out
        </button>
      </div>
    </div>
  );
}

export default function SellerLayout() {
  const location = useLocation();
  const navigate = useNavigate();

  const [authStatus, setAuthStatus] = useState(() =>
    localStorage.getItem('token') ? 'checking' : 'unauthenticated'
  );
  const [authMessage, setAuthMessage] = useState('');

  const [inventory, setInventory] = useState([]);
  const [inventoryStatus, setInventoryStatus] = useState('loading');
  const [inventoryError, setInventoryError] = useState('');

  const [orders, setOrders] = useState([]);
  const [ordersStatus, setOrdersStatus] = useState('idle');
  const [ordersError, setOrdersError] = useState('');

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isMountedRef = useRef(true);
  const inventoryReqSeqRef = useRef(0);
  const ordersReqSeqRef = useRef(0);
  const authEpochRef = useRef(0);
  const bootstrapAbortRef = useRef(null);
  const bootstrappedTokenRef = useRef(null);
  const authStatusRef = useRef(authStatus);
  const navigationGuardRef = useRef(null);

  const getAuthEpoch = useCallback(() => authEpochRef.current, []);

  const isWorkspaceSessionCurrent = useCallback(
    ({ authEpoch, token } = {}) => {
      if (!isMountedRef.current) return false;
      if (authEpoch !== undefined && authEpoch !== null && authEpoch !== authEpochRef.current) {
        return false;
      }
      if (authStatusRef.current !== 'authorized') {
        return false;
      }
      if (token && token !== localStorage.getItem('token')) {
        return false;
      }
      return true;
    },
    []
  );

  const updateAuthState = useCallback((nextStatus, nextMessage = '') => {
    authStatusRef.current = nextStatus;
    setAuthStatus(nextStatus);
    setAuthMessage(nextMessage);
  }, []);

  const clearPrivateWorkspaceData = useCallback(() => {
    setInventory([]);
    setOrders([]);
  }, []);

  const invalidatePendingAuthRequests = useCallback(() => {
    authEpochRef.current += 1;
    inventoryReqSeqRef.current += 1;
    ordersReqSeqRef.current += 1;
    if (bootstrapAbortRef.current) {
      bootstrapAbortRef.current.abort();
      bootstrapAbortRef.current = null;
    }
  }, []);

  const handleSessionFailure = useCallback(
    (err, fallbackMsg, requestToken = null) => {
      const classified = classifySellerApiError(err, fallbackMsg);
      if (classified.kind === 'canceled') {
        return { handled: false, classified };
      }

      if (requestToken && requestToken !== localStorage.getItem('token')) {
        return { handled: true, classified: { kind: 'stale', status: null, message: '' } };
      }

      if (classified.kind === 'unauthenticated') {
        invalidatePendingAuthRequests();
        localStorage.removeItem('token');
        bootstrappedTokenRef.current = null;
        clearPrivateWorkspaceData();
        updateAuthState('expired', classified.message);
        return { handled: true, classified };
      }
      if (classified.kind === 'forbidden') {
        invalidatePendingAuthRequests();
        bootstrappedTokenRef.current = null;
        clearPrivateWorkspaceData();
        updateAuthState('denied', classified.message);
        return { handled: true, classified };
      }
      return { handled: false, classified };
    },
    [clearPrivateWorkspaceData, invalidatePendingAuthRequests, updateAuthState]
  );

  const loadOrders = useCallback(
    async ({ signal } = {}) => {
      const token = localStorage.getItem('token');
      if (!token) return;

      const epoch = authEpochRef.current;
      const reqId = ++ordersReqSeqRef.current;
      setOrdersStatus('loading');
      setOrdersError('');

      try {
        const data = await fetchSellerOrders({ token, signal });
        if (
          epoch !== authEpochRef.current ||
          reqId !== ordersReqSeqRef.current ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }
        setOrders(data);
        setOrdersStatus('ready');
      } catch (err) {
        const preliminary = classifySellerApiError(err, 'Failed to load orders.');
        if (
          preliminary.kind === 'canceled' ||
          epoch !== authEpochRef.current ||
          reqId !== ordersReqSeqRef.current ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }
        const { handled, classified } = handleSessionFailure(err, 'Failed to load orders.', token);
        if (handled) return;
        setOrdersStatus('error');
        setOrdersError(classified.message);
      }
    },
    [handleSessionFailure]
  );

  const loadInventory = useCallback(
    async ({ signal, expectedEpoch, expectedToken } = {}) => {
      const token = localStorage.getItem('token');
      if (!token) {
        invalidatePendingAuthRequests();
        bootstrappedTokenRef.current = null;
        updateAuthState('unauthenticated');
        return;
      }

      if (
        (expectedEpoch !== undefined && expectedEpoch !== authEpochRef.current) ||
        (expectedToken && expectedToken !== token) ||
        authStatusRef.current === 'denied' ||
        authStatusRef.current === 'expired' ||
        authStatusRef.current === 'unauthenticated'
      ) {
        return;
      }

      const epoch = authEpochRef.current;
      const reqId = ++inventoryReqSeqRef.current;
      setInventoryStatus('loading');
      setInventoryError('');

      try {
        const data = await fetchSellerInventory({ token, signal });
        if (
          !isMountedRef.current ||
          epoch !== authEpochRef.current ||
          reqId !== inventoryReqSeqRef.current ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }
        bootstrappedTokenRef.current = token;
        setInventory(data);
        setInventoryStatus('ready');
        updateAuthState('authorized', '');
      } catch (err) {
        const preliminary = classifySellerApiError(err, 'Failed to load inventory.');
        if (
          !isMountedRef.current ||
          preliminary.kind === 'canceled' ||
          epoch !== authEpochRef.current ||
          reqId !== inventoryReqSeqRef.current ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }
        const { handled, classified } = handleSessionFailure(err, 'Failed to load inventory.', token);
        if (handled) return;
        setInventoryStatus('error');
        setInventoryError(classified.message);
      }
    },
    [handleSessionFailure, invalidatePendingAuthRequests, updateAuthState]
  );

  const verifyAndBootstrap = useCallback(
    async (signal) => {
      const token = localStorage.getItem('token');
      if (!token) {
        invalidatePendingAuthRequests();
        bootstrappedTokenRef.current = null;
        updateAuthState('unauthenticated');
        return;
      }

      const epoch = authEpochRef.current;
      const reqId = ++inventoryReqSeqRef.current;
      updateAuthState('checking', '');
      setInventoryStatus('loading');
      setInventoryError('');

      try {
        const invData = await fetchSellerInventory({ token, signal });
        if (
          epoch !== authEpochRef.current ||
          reqId !== inventoryReqSeqRef.current ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }
        bootstrappedTokenRef.current = token;
        setInventory(invData);
        setInventoryStatus('ready');
        updateAuthState('authorized', '');
        loadOrders({ signal });
      } catch (err) {
        const preliminary = classifySellerApiError(
          err,
          'Unable to connect to the seller service. Please try again.'
        );
        if (
          preliminary.kind === 'canceled' ||
          epoch !== authEpochRef.current ||
          reqId !== inventoryReqSeqRef.current ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }

        const { handled, classified } = handleSessionFailure(
          err,
          'Unable to connect to the seller service. Please try again.',
          token
        );
        if (handled) return;

        bootstrappedTokenRef.current = null;
        clearPrivateWorkspaceData();
        updateAuthState('error', classified.message);
        setInventoryStatus('error');
        setInventoryError(classified.message);
      }
    },
    [
      clearPrivateWorkspaceData,
      handleSessionFailure,
      invalidatePendingAuthRequests,
      loadOrders,
      updateAuthState,
    ]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      invalidatePendingAuthRequests();
    };
  }, [invalidatePendingAuthRequests]);

  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) {
      invalidatePendingAuthRequests();
      bootstrappedTokenRef.current = null;
      navigate(`/signin?redirect=${encodeURIComponent(location.pathname)}`, { replace: true });
      return;
    }

    // Preserve the mounted Outlet (including active product editor form & uploads)
    // across in-workspace navigation while the verified token remains unchanged.
    if (
      authStatusRef.current === 'authorized' &&
      bootstrappedTokenRef.current === token
    ) {
      return;
    }

    const controller = new AbortController();
    bootstrapAbortRef.current = controller;
    const timer = setTimeout(() => {
      verifyAndBootstrap(controller.signal);
    }, 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (bootstrapAbortRef.current === controller) {
        bootstrapAbortRef.current = null;
      }
    };
  }, [navigate, location.pathname, invalidatePendingAuthRequests, verifyAndBootstrap]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const registerNavigationGuard = useCallback((guardFn) => {
    navigationGuardRef.current = guardFn;
    return () => {
      if (navigationGuardRef.current === guardFn) {
        navigationGuardRef.current = null;
      }
    };
  }, []);

  const handleGuardedLinkClick = useCallback(
    (e, targetPath) => {
      if (navigationGuardRef.current && targetPath !== location.pathname) {
        const shouldBlock = navigationGuardRef.current(targetPath);
        if (shouldBlock) {
          e.preventDefault();
        }
      }
    },
    [location.pathname]
  );

  const upsertInventoryProduct = useCallback(
    (savedProduct, { expectedEpoch, expectedToken } = {}) => {
      if (!savedProduct?.id) return;
      if (!isWorkspaceSessionCurrent({ authEpoch: expectedEpoch, token: expectedToken })) {
        return;
      }
      setInventory((prev) => {
        const exists = prev.some((p) => p.id === savedProduct.id);
        if (exists) {
          return prev.map((p) => (p.id === savedProduct.id ? savedProduct : p));
        }
        return [savedProduct, ...prev];
      });
    },
    [isWorkspaceSessionCurrent]
  );

  const handleLogout = () => {
    if (navigationGuardRef.current && navigationGuardRef.current('/signin')) {
      return;
    }
    invalidatePendingAuthRequests();
    localStorage.removeItem('token');
    bootstrappedTokenRef.current = null;
    clearPrivateWorkspaceData();
    window.location.href = '/signin';
  };

  if (authStatus === 'unauthenticated') {
    return null;
  }

  if (authStatus === 'checking') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex items-center justify-center px-4">
        <div className="max-w-md w-full rounded-2xl border border-[#DBD0BC] bg-white/80 p-8 text-center shadow-xs">
          <div
            className="w-8 h-8 border-2 border-[#DBD0BC] border-t-[#5C5140] rounded-full animate-spin mx-auto mb-4"
            aria-hidden="true"
          />
          <h1 className="font-instrument text-3xl text-[#3A332B]">Seller Workspace</h1>
          <p className="font-inter text-sm text-[#5C5140] mt-2">
            Verifying your seller authorization...
          </p>
        </div>
      </div>
    );
  }

  if (authStatus === 'expired') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex items-center justify-center px-4">
        <div className="max-w-md w-full rounded-2xl border border-[#DBD0BC] bg-white p-8 text-center shadow-xs">
          <h1 className="font-instrument text-3xl text-[#3A332B]">Session Expired</h1>
          <p className="font-inter text-sm text-[#5C5140] mt-2 leading-relaxed">
            {authMessage || 'Your authentication session has expired or is no longer valid.'}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              to={`/signin?redirect=${encodeURIComponent(location.pathname)}`}
              className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors"
            >
              Sign In Again
            </Link>
            <Link
              to="/dashboard"
              className="px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#DBD0BC]/40 transition-colors"
            >
              Back to Shop
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (authStatus === 'denied') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex items-center justify-center px-4">
        <div className="max-w-md w-full rounded-2xl border border-[#E8BEB7] bg-white p-8 text-center shadow-xs">
          <span className="inline-block px-3 py-1 rounded-full bg-[#FCECE9] text-[#9A3424] font-inter text-xs font-semibold uppercase tracking-wider mb-3">
            Access Denied
          </span>
          <h1 className="font-instrument text-3xl text-[#3A332B]">Seller Access Required</h1>
          <p className="font-inter text-sm text-[#5C5140] mt-2 leading-relaxed">
            {authMessage || 'Internal seller approval is required to access the seller workspace.'}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              to="/dashboard"
              className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors"
            >
              Return to Shop
            </Link>
            <Link
              to="/profile"
              className="px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#DBD0BC]/40 transition-colors"
            >
              My Account
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (authStatus === 'error') {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#3A332B] flex items-center justify-center px-4">
        <div className="max-w-md w-full rounded-2xl border border-[#DBD0BC] bg-white p-8 text-center shadow-xs">
          <h1 className="font-instrument text-3xl text-[#3A332B]">Connection Issue</h1>
          <p className="font-inter text-sm text-[#5C5140] mt-2 leading-relaxed">
            {authMessage || 'We could not reach the seller workspace service right now.'}
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => verifyAndBootstrap()}
              className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer"
            >
              Retry
            </button>
            <Link
              to="/dashboard"
              className="px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#DBD0BC]/40 transition-colors"
            >
              Back to Shop
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const isProductsActive =
    location.pathname === '/seller-dashboard' ||
    location.pathname === '/seller/products' ||
    location.pathname.startsWith('/seller/products/');
  const isOrdersActive = location.pathname === '/seller/orders';
  const newOrdersCount = orders.filter((o) => o.status === 'PAID').length;

  const outletContext = {
    inventory,
    setInventory,
    upsertInventoryProduct,
    inventoryStatus,
    inventoryError,
    refreshInventory: loadInventory,
    orders,
    setOrders,
    ordersStatus,
    ordersError,
    refreshOrders: loadOrders,
    getAuthEpoch,
    isWorkspaceSessionCurrent,
    handleSessionFailure,
    registerNavigationGuard,
  };

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#5C5140] flex flex-col lg:flex-row overflow-x-hidden">
      {/* Desktop Left Sidebar */}
      <aside
        aria-label="Seller sidebar"
        className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-[#FAF4E8] border-r border-[#E8E1D3]"
      >
        <SellerSidebarContent
          isProductsActive={isProductsActive}
          isOrdersActive={isOrdersActive}
          newOrdersCount={newOrdersCount}
          onNavigateLink={() => setMobileMenuOpen(false)}
          onGuardedLinkClick={handleGuardedLinkClick}
          onLogout={handleLogout}
        />
      </aside>

      {/* Mobile Compact Top Header */}
      <header className="lg:hidden sticky top-0 z-30 bg-[#FFF9EE]/95 backdrop-blur-sm border-b border-[#E8E1D3] px-4 py-3 flex items-center justify-between gap-3">
        <Link
          to="/"
          onClick={(e) => handleGuardedLinkClick(e, '/')}
          className="flex items-center gap-2.5 min-w-0"
        >
          <BrandLogo className="w-8 h-9 shrink-0" />
          <div className="min-w-0">
            <span className="block font-instrument text-xl leading-none text-[#3A332B] truncate">
              Coloured Corners
            </span>
            <span className="block font-inter text-[11px] font-semibold uppercase tracking-wider text-[#5C5140]">
              Seller Workspace
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-2 shrink-0">
          <nav aria-label="Quick Seller Navigation" className="hidden sm:flex items-center gap-1.5">
            <Link
              to="/seller/products"
              onClick={(e) => handleGuardedLinkClick(e, '/seller/products')}
              className={`px-3 py-1.5 rounded-lg font-inter text-xs font-medium transition-colors ${
                isProductsActive ? 'bg-[#5C5140] text-[#FFF9EE]' : 'text-[#3A332B] hover:bg-[#DBD0BC]/50'
              }`}
            >
              Products
            </Link>
            <Link
              to="/seller/orders"
              onClick={(e) => handleGuardedLinkClick(e, '/seller/orders')}
              className={`px-3 py-1.5 rounded-lg font-inter text-xs font-medium flex items-center gap-1.5 transition-colors ${
                isOrdersActive ? 'bg-[#5C5140] text-[#FFF9EE]' : 'text-[#3A332B] hover:bg-[#DBD0BC]/50'
              }`}
            >
              Orders
              {newOrdersCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#2F5233] text-[#FFF9EE] text-[10px] leading-none">
                  {newOrdersCount}
                </span>
              )}
            </Link>
          </nav>

          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-expanded={mobileMenuOpen}
            aria-controls="seller-mobile-drawer"
            aria-label={mobileMenuOpen ? 'Close seller menu' : 'Open seller menu'}
            className="p-2 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] hover:bg-[#FAF4E8] transition-colors cursor-pointer"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {mobileMenuOpen ? (
                <>
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </>
              ) : (
                <>
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </>
              )}
            </svg>
          </button>
        </div>
      </header>

      {/* Mobile Collapsible Navigation Drawer */}
      {mobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 z-40 bg-[#3A332B]/40 backdrop-blur-[1px]"
          onClick={() => setMobileMenuOpen(false)}
        >
          <aside
            id="seller-mobile-drawer"
            aria-label="Mobile seller navigation"
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[85vw] h-full bg-[#FAF4E8] border-r border-[#E8E1D3] shadow-xl"
          >
            <SellerSidebarContent
              isProductsActive={isProductsActive}
              isOrdersActive={isOrdersActive}
              newOrdersCount={newOrdersCount}
              onNavigateLink={() => setMobileMenuOpen(false)}
              onGuardedLinkClick={handleGuardedLinkClick}
              onLogout={handleLogout}
              onCloseMobile={() => setMobileMenuOpen(false)}
            />
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <main className="flex-1 min-w-0 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
        <div className="max-w-[1220px] mx-auto">
          <Outlet context={outletContext} />
        </div>
      </main>
    </div>
  );
}
