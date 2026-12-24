import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { SearchIcon, BrandIdentity } from './icons';
import {
  clearLocalSession,
  readSessionToken,
  subscribeSessionChanges,
} from '../utils/sessionManager';

export default function Navbar() {
  const { cart, setIsCartOpen, resetSessionCart } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  const routeKey = `${location.pathname}${location.search}`;

  const [openRouteKey, setOpenRouteKey] = useState(null);
  const [isLoggedIn, setIsLoggedIn] = useState(() => Boolean(readSessionToken()));
  const isAccountMenuOpen = openRouteKey === routeKey;

  const menuContainerRef = useRef(null);
  const accountButtonRef = useRef(null);
  const menuRef = useRef(null);

  useEffect(() => {
    const syncAuth = () => {
      setIsLoggedIn(Boolean(readSessionToken()));
    };
    const unsubscribe = subscribeSessionChanges(() => {
      syncAuth();
      setOpenRouteKey(null);
    });
    const handleStorage = (event) => {
      if (event.key === 'token' || event.key === null) {
        syncAuth();
        if (!readSessionToken()) {
          setOpenRouteKey(null);
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const totalItems = cart.reduce((sum, item) => sum + (item.qty || 0), 0);

  const closeAccountMenu = useCallback(() => {
    setOpenRouteKey(null);
  }, []);

  const handleLogout = () => {
    closeAccountMenu();
    clearLocalSession({ reason: 'signed_out' });
    if (resetSessionCart) {
      resetSessionCart();
    }
    window.location.href = '/signin';
  };

  useEffect(() => {
    if (!isAccountMenuOpen) return undefined;

    const handlePointerDown = (event) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target)) {
        closeAccountMenu();
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAccountMenu();
        accountButtonRef.current?.focus();
      }
    };

    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    const handleMediaChange = (event) => {
      if (event.matches) {
        closeAccountMenu();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener('change', handleMediaChange);
    } else {
      mediaQuery.addListener(handleMediaChange);
    }

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', handleMediaChange);
      } else {
        mediaQuery.removeListener(handleMediaChange);
      }
    };
  }, [isAccountMenuOpen, closeAccountMenu]);

  const focusMenuItem = (index) => {
    const items = menuRef.current?.querySelectorAll('[role="menuitem"]');
    if (!items || items.length === 0) return;
    const bounded = ((index % items.length) + items.length) % items.length;
    items[bounded].focus();
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isAccountMenuOpen) {
        setOpenRouteKey(routeKey);
      }
      requestAnimationFrame(() => focusMenuItem(0));
    } else if (event.key === 'ArrowUp' && isAccountMenuOpen) {
      event.preventDefault();
      focusMenuItem(-1);
    }
  };

  const handleMenuKeyDown = (event) => {
    const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]') || []);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem(currentIndex === -1 ? 0 : currentIndex + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem(currentIndex === -1 ? items.length - 1 : currentIndex - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusMenuItem(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusMenuItem(items.length - 1);
    } else if (event.key === 'Tab') {
      closeAccountMenu();
    }
  };

  return (
    <header className="sticky top-0 z-40 w-full bg-[#FFF9EE]/95 backdrop-blur-md border-b border-[#5C5140]/10">
      <nav aria-label="Main navigation" className="mx-auto flex h-[80px] max-w-[1440px] items-center justify-between gap-2 px-4 sm:px-8 lg:px-16">

        {/* --- LOGO + COMPANY NAME LOCKUP --- */}
        <Link
          to="/"
          onClick={closeAccountMenu}
          aria-label="Coloured Corners Home"
          className="flex items-center group shrink-0 min-w-0"
        >
          <BrandIdentity
            variant="compact"
            decorative
            iconClassName="w-[34px] h-[38px] sm:w-[39px] sm:h-[43px] transition-transform duration-300 group-hover:scale-105"
            wordmarkClassName="hidden min-[360px]:block w-[112px] min-[390px]:w-[140px] min-[430px]:w-[162px] sm:w-[174px] h-auto"
          />
        </Link>

        {/* --- NAV LINKS & ACTIONS --- */}
        <div className="flex items-center gap-3 lg:gap-6 text-sm font-medium text-[#5C5140] shrink-0">

          {/* Navigation Links (Desktop >= 1024px) */}
          <div className="hidden lg:flex items-center gap-3 shrink-0">
            <Link
              to="/dashboard"
              className="flex h-[35px] items-center justify-center rounded-[8px] bg-[#DBD0BC]/60 px-3.5 text-[#5C5140] transition-colors hover:bg-[#DBD0BC] active:scale-95 whitespace-nowrap"
            >
              Shop
            </Link>
            <Link
              to="/dashboard?category=Tableware"
              className="flex h-[35px] items-center justify-center rounded-[8px] px-3 text-[#5C5140]/80 transition-colors hover:text-[#3A332B] hover:bg-[#DBD0BC]/30 whitespace-nowrap"
            >
              Tableware
            </Link>
            <Link
              to="/dashboard?category=Beddings"
              className="flex h-[35px] items-center justify-center rounded-[8px] px-3 text-[#5C5140]/80 transition-colors hover:text-[#3A332B] hover:bg-[#DBD0BC]/30 whitespace-nowrap"
            >
              Beddings
            </Link>
          </div>

          {/* Action Icons & Auth */}
          <div className="flex items-center gap-2 sm:gap-3 lg:gap-4 shrink-0">

            {/* Search Button */}
            <button
              type="button"
              onClick={() => {
                closeAccountMenu();
                navigate('/dashboard');
              }}
              className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-white/70 border border-[#E8E1D3] text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all shadow-2xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
              title="Search Collection"
              aria-label="Search Collection"
            >
              <SearchIcon />
            </button>

            {/* Cart Button with Dynamic Badge */}
            <button
              type="button"
              onClick={() => {
                closeAccountMenu();
                setIsCartOpen(true);
              }}
              className="relative flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-white/70 border border-[#E8E1D3] text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all shadow-2xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
              title="View Basket"
              aria-label="View Basket"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="21" r="1"></circle>
                <circle cx="20" cy="21" r="1"></circle>
                <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path>
              </svg>

              {totalItems > 0 && (
                <span className="absolute -top-1.5 -right-1.5 bg-[#5F5444] text-[#FFF9EE] text-[10px] font-bold h-5 min-w-[20px] px-1 flex items-center justify-center rounded-full border-2 border-[#FFF9EE] shadow-xs animate-in zoom-in-50 duration-200">
                  {totalItems}
                </span>
              )}
            </button>

            {/* Auth / Profile Controls */}
            {isLoggedIn ? (
              <>
                {/* Compact Mobile & Tablet Account Dropdown (< 1024px) */}
                <div className="relative lg:hidden" ref={menuContainerRef}>
                  <button
                    ref={accountButtonRef}
                    type="button"
                    onClick={() => setOpenRouteKey((prev) => (prev === routeKey ? null : routeKey))}
                    onKeyDown={handleTriggerKeyDown}
                    aria-label="Account menu"
                    aria-expanded={isAccountMenuOpen}
                    aria-haspopup="menu"
                    aria-controls="mobile-account-menu"
                    title="Account"
                    className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full bg-white/70 border border-[#E8E1D3] text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all shadow-2xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                      <circle cx="12" cy="7" r="4"></circle>
                    </svg>
                  </button>

                  {isAccountMenuOpen && (
                    <div
                      id="mobile-account-menu"
                      ref={menuRef}
                      role="menu"
                      aria-label="Account options"
                      onKeyDown={handleMenuKeyDown}
                      className="absolute right-0 mt-2 w-48 max-w-[calc(100vw-2rem)] rounded-[12px] bg-[#FFF9EE] border border-[#DBD0BC] shadow-lg py-1.5 z-50"
                    >
                      <Link
                        to="/profile"
                        role="menuitem"
                        onClick={closeAccountMenu}
                        className="font-inter flex items-center w-full px-4 py-2.5 text-[14px] font-medium text-[#3A332B] hover:bg-[#FAF4E8] focus-visible:outline-none focus-visible:bg-[#FAF4E8] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5C5140] transition-colors"
                      >
                        My Account
                      </Link>
                      <Link
                        to="/orders/history"
                        role="menuitem"
                        onClick={closeAccountMenu}
                        className="font-inter flex items-center w-full px-4 py-2.5 text-[14px] font-medium text-[#3A332B] hover:bg-[#FAF4E8] focus-visible:outline-none focus-visible:bg-[#FAF4E8] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5C5140] transition-colors"
                      >
                        My Orders
                      </Link>
                      <div className="my-1 border-t border-[#E8E1D3]" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={handleLogout}
                        className="font-inter flex items-center w-full text-left px-4 py-2.5 text-[14px] font-medium text-[#5C5140] hover:bg-[#FAF4E8] hover:text-[#3A332B] focus-visible:outline-none focus-visible:bg-[#FAF4E8] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5C5140] transition-colors cursor-pointer"
                      >
                        Log out
                      </button>
                    </div>
                  )}
                </div>

                {/* Full Desktop Account + Logout (>= 1024px) */}
                <div className="hidden lg:flex items-center gap-2 shrink-0">
                  <Link
                    to="/profile"
                    className="flex h-[38px] items-center gap-1.5 rounded-full bg-white/70 border border-[#E8E1D3] px-3 text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all text-xs font-semibold shadow-2xs whitespace-nowrap shrink-0"
                    title="My Account"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                      <circle cx="12" cy="7" r="4"></circle>
                    </svg>
                    <span>Account</span>
                  </Link>

                  <button
                    type="button"
                    onClick={handleLogout}
                    className="flex h-[35px] items-center justify-center rounded-[8px] bg-[#5C5140] px-3 text-xs font-medium text-white transition-colors hover:bg-[#3A332B] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Log out
                  </button>
                </div>
              </>
            ) : (
              <Link
                to="/signin"
                onClick={closeAccountMenu}
                className="flex h-[35px] items-center justify-center rounded-[8px] bg-[#5C5140] px-3.5 sm:px-4 text-xs font-medium text-white transition-colors hover:bg-[#3A332B] active:scale-95 shadow-xs whitespace-nowrap shrink-0"
              >
                Log in
              </Link>
            )}

          </div>

        </div>

      </nav>
    </header>
  );
}
