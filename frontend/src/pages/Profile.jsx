import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { useCart } from '../context/CartContext';
import { classifyAccountApiError, fetchAuthenticatedUser } from '../utils/accountApi';
import {
  buildCustomerDisplayName,
  canAccessSellerHub,
  extractProfileNames,
  formatAccountRoleLabel,
  formatEmailStatusPresentation,
  getCustomerInitials,
  shouldApplyAccountResponse,
} from '../utils/accountProfile';

const EMAIL_BADGE_CLASSES = {
  verified: 'bg-[#EEF5EE] text-[#2F5233] border-[#C6DEC8]',
  unverified: 'bg-[#FDF5E6] text-[#8A5A00] border-[#E8D2A6]',
  neutral: 'bg-[#FAF4E8] text-[#5C5140] border-[#DBD0BC]',
};

export default function Profile() {
  const navigate = useNavigate();
  const { resetSessionCart } = useCart() || {};

  const [viewState, setViewState] = useState(() =>
    localStorage.getItem('token') ? 'loading' : 'unauthenticated'
  );
  const [user, setUser] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');

  const isMountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef(null);

  const cancelInFlightRequest = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const loadProfile = useCallback(
    async ({ tokenOverride, showLoading = true } = {}) => {
      const token = tokenOverride ?? localStorage.getItem('token');
      if (!token) {
        sessionEpochRef.current += 1;
        cancelInFlightRequest();
        setUser(null);
        setErrorMessage('');
        setViewState('unauthenticated');
        navigate('/signin?redirect=%2Fprofile', { replace: true });
        return;
      }

      cancelInFlightRequest();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const requestEpoch = sessionEpochRef.current;
      const requestSeq = ++requestSeqRef.current;
      const requestToken = token;

      if (showLoading) {
        setViewState('loading');
        setErrorMessage('');
      }

      try {
        const fetchedUser = await fetchAuthenticatedUser({
          token: requestToken,
          signal: controller.signal,
        });

        if (
          !shouldApplyAccountResponse({
            requestSeq,
            latestSeq: requestSeqRef.current,
            requestEpoch,
            currentEpoch: sessionEpochRef.current,
            requestToken,
            currentToken: localStorage.getItem('token'),
            isMounted: isMountedRef.current,
          })
        ) {
          return;
        }

        setUser(fetchedUser);
        setErrorMessage('');
        setViewState('ready');
      } catch (err) {
        const classified = classifyAccountApiError(err);
        if (classified.kind === 'canceled') {
          return;
        }

        if (
          !shouldApplyAccountResponse({
            requestSeq,
            latestSeq: requestSeqRef.current,
            requestEpoch,
            currentEpoch: sessionEpochRef.current,
            requestToken,
            currentToken: localStorage.getItem('token'),
            isMounted: isMountedRef.current,
          })
        ) {
          return;
        }

        setUser(null);
        setErrorMessage(classified.message);

        if (classified.kind === 'unauthenticated') {
          sessionEpochRef.current += 1;
          localStorage.removeItem('token');
          if (resetSessionCart) {
            resetSessionCart();
          }
          setViewState('expired');
          return;
        }

        if (classified.kind === 'forbidden') {
          setViewState('suspended');
          return;
        }

        setViewState('error');
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [cancelInFlightRequest, navigate, resetSessionCart]
  );

  useEffect(() => {
    isMountedRef.current = true;
    const token = localStorage.getItem('token');

    if (!token) {
      navigate('/signin?redirect=%2Fprofile', { replace: true });
      return () => {
        isMountedRef.current = false;
        cancelInFlightRequest();
      };
    }

    const timer = setTimeout(() => {
      void loadProfile({ tokenOverride: token, showLoading: false });
    }, 0);

    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      sessionEpochRef.current += 1;
      cancelInFlightRequest();
    };
  }, [cancelInFlightRequest, loadProfile, navigate]);

  useEffect(() => {
    const handleStorageChange = (event) => {
      if (event.key !== 'token' && event.key !== null) {
        return;
      }

      sessionEpochRef.current += 1;
      cancelInFlightRequest();
      setUser(null);
      setErrorMessage('');

      const nextToken = localStorage.getItem('token');
      if (!nextToken) {
        if (resetSessionCart) {
          resetSessionCart();
        }
        setViewState('unauthenticated');
        navigate('/signin?redirect=%2Fprofile', { replace: true });
        return;
      }

      void loadProfile({ tokenOverride: nextToken, showLoading: true });
    };

    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, [cancelInFlightRequest, loadProfile, navigate, resetSessionCart]);

  const handleLogout = () => {
    sessionEpochRef.current += 1;
    cancelInFlightRequest();
    setUser(null);
    setErrorMessage('');
    localStorage.removeItem('token');
    if (resetSessionCart) {
      resetSessionCart();
    }
    navigate('/signin', { replace: true });
  };

  if (viewState === 'unauthenticated') {
    return null;
  }

  const displayName = user ? buildCustomerDisplayName(user) : '';
  const { firstName, lastName } = user ? extractProfileNames(user) : { firstName: null, lastName: null };
  const initials = user ? getCustomerInitials(user) : '';
  const emailPresentation = user ? formatEmailStatusPresentation(user.emailStatus) : null;
  const roleLabel = user ? formatAccountRoleLabel(user.role, user.isApprovedSeller) : '';
  const showSellerHub = canAccessSellerHub(user);

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#5C5140] font-inter flex flex-col">
      <Navbar />

      <main className="flex-1 w-full max-w-[960px] mx-auto px-4 sm:px-8 py-8 sm:py-12 min-w-0">
        {viewState === 'loading' && (
          <section
            role="status"
            aria-live="polite"
            aria-busy="true"
            className="rounded-2xl border border-[#E8E1D3] bg-white p-6 sm:p-8 shadow-2xs"
          >
            <div className="flex items-center gap-4">
              <div
                className="w-8 h-8 border-2 border-[#DBD0BC] border-t-[#5C5140] rounded-full animate-spin shrink-0"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <h1 className="font-instrument text-[28px] sm:text-[36px] text-[#3A332B] leading-tight">
                  My Account
                </h1>
                <p className="font-inter text-sm text-[#5C5140] mt-1">
                  Loading your account details...
                </p>
              </div>
            </div>
            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4" aria-hidden="true">
              <div className="h-24 rounded-xl bg-[#FAF4E8] animate-pulse border border-[#E8E1D3]" />
              <div className="h-24 rounded-xl bg-[#FAF4E8] animate-pulse border border-[#E8E1D3]" />
            </div>
          </section>
        )}

        {viewState === 'expired' && (
          <section
            role="alert"
            className="max-w-lg mx-auto rounded-2xl border border-[#DBD0BC] bg-white p-6 sm:p-8 text-center shadow-2xs"
          >
            <h1 className="font-instrument text-[32px] text-[#3A332B] leading-tight">
              Session Expired
            </h1>
            <p className="font-inter text-sm text-[#5C5140] mt-3 leading-relaxed">
              {errorMessage || 'Your authentication session has expired or is no longer valid.'}
            </p>
            <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
              <Link
                to="/signin?redirect=%2Fprofile"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                Sign In Again
              </Link>
              <Link
                to="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                Back to Shop
              </Link>
            </div>
          </section>
        )}

        {viewState === 'suspended' && (
          <section
            role="alert"
            className="max-w-lg mx-auto rounded-2xl border border-[#E8BEB7] bg-white p-6 sm:p-8 text-center shadow-2xs"
          >
            <span className="inline-block px-3 py-1 rounded-full bg-[#FCECE9] text-[#9A3424] font-inter text-xs font-semibold uppercase tracking-wider mb-3">
              Account Restricted
            </span>
            <h1 className="font-instrument text-[32px] text-[#3A332B] leading-tight">
              Account Suspended
            </h1>
            <p className="font-inter text-sm text-[#5C5140] mt-3 leading-relaxed">
              {errorMessage || 'Your account has been suspended by an Administrator.'}
            </p>
            <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                Sign out
              </button>
              <Link
                to="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                Back to Shop
              </Link>
            </div>
          </section>
        )}

        {viewState === 'error' && (
          <section
            role="alert"
            className="max-w-lg mx-auto rounded-2xl border border-[#DBD0BC] bg-white p-6 sm:p-8 text-center shadow-2xs"
          >
            <h1 className="font-instrument text-[32px] text-[#3A332B] leading-tight">
              Unable to Load Account
            </h1>
            <p className="font-inter text-sm text-[#5C5140] mt-3 leading-relaxed">
              {errorMessage || 'We could not load your account details right now. Please try again.'}
            </p>
            <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
              <button
                type="button"
                onClick={() => void loadProfile({ showLoading: true })}
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                Try Again
              </button>
              <Link
                to="/dashboard"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
              >
                Back to Shop
              </Link>
            </div>
          </section>
        )}

        {viewState === 'ready' && user && (
          <div className="space-y-6 sm:space-y-8 min-w-0">
            {/* Page Title */}
            <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-[#E8E1D3] pb-5">
              <div className="min-w-0">
                <p className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80">
                  Coloured Corners Account
                </p>
                <h1 className="font-instrument text-[36px] sm:text-[44px] text-[#3A332B] leading-tight mt-1">
                  My Account
                </h1>
              </div>

              <button
                type="button"
                onClick={handleLogout}
                className="self-start sm:self-auto inline-flex items-center justify-center px-4 py-2 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
              >
                Sign out
              </button>
            </header>

            {/* Identity Summary Banner */}
            <section
              aria-label="Account summary"
              className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-5 min-w-0"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div
                  aria-hidden="true"
                  className="w-14 h-14 sm:w-16 sm:h-16 rounded-full bg-[#FAF4E8] border border-[#DBD0BC] text-[#3A332B] font-instrument text-2xl sm:text-3xl flex items-center justify-center shrink-0 select-none"
                >
                  {initials}
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="font-instrument text-[24px] sm:text-[28px] text-[#3A332B] leading-snug [overflow-wrap:anywhere]">
                    {displayName}
                  </h2>
                  <p className="font-inter text-sm text-[#5C5140] mt-0.5 [overflow-wrap:anywhere]">
                    {user.email}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {emailPresentation && (
                  <span
                    className={`inline-flex items-center px-3 py-1 rounded-full border font-inter text-xs font-medium ${
                      EMAIL_BADGE_CLASSES[emailPresentation.tone] || EMAIL_BADGE_CLASSES.neutral
                    }`}
                  >
                    Email: {emailPresentation.label}
                  </span>
                )}
                <span className="inline-flex items-center px-3 py-1 rounded-full border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] font-inter text-xs font-medium">
                  {roleLabel}
                </span>
              </div>
            </section>

            {/* Account Sections */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start min-w-0">
              {/* 1. Personal Information */}
              <section
                aria-labelledby="personal-info-heading"
                className="lg:col-span-7 rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 shadow-2xs min-w-0"
              >
                <div className="border-b border-[#E8E1D3] pb-3.5">
                  <h2
                    id="personal-info-heading"
                    className="font-instrument text-[24px] sm:text-[28px] text-[#3A332B] leading-snug"
                  >
                    Personal Information
                  </h2>
                  <p className="font-inter text-xs sm:text-sm text-[#5C5140]/85 mt-1">
                    Verified identity details associated with your account.
                  </p>
                </div>

                <dl className="mt-2 divide-y divide-[#E8E1D3]">
                  <div className="py-3.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4 min-w-0">
                    <dt className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80 shrink-0">
                      Display Name
                    </dt>
                    <dd className="font-inter text-sm font-medium text-[#3A332B] sm:text-right min-w-0 [overflow-wrap:anywhere]">
                      {displayName}
                    </dd>
                  </div>

                  {firstName && (
                    <div className="py-3.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4 min-w-0">
                      <dt className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80 shrink-0">
                        First Name
                      </dt>
                      <dd className="font-inter text-sm text-[#3A332B] sm:text-right min-w-0 [overflow-wrap:anywhere]">
                        {firstName}
                      </dd>
                    </div>
                  )}

                  {lastName && (
                    <div className="py-3.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4 min-w-0">
                      <dt className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80 shrink-0">
                        Last Name
                      </dt>
                      <dd className="font-inter text-sm text-[#3A332B] sm:text-right min-w-0 [overflow-wrap:anywhere]">
                        {lastName}
                      </dd>
                    </div>
                  )}

                  <div className="py-3.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4 min-w-0">
                    <dt className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80 shrink-0">
                      Email Address
                    </dt>
                    <dd className="font-inter text-sm text-[#3A332B] sm:text-right min-w-0 [overflow-wrap:anywhere]">
                      {user.email}
                    </dd>
                  </div>

                  <div className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-4 min-w-0">
                    <dt className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80 shrink-0">
                      Verification Status
                    </dt>
                    <dd className="sm:text-right">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full border font-inter text-xs font-medium ${
                          EMAIL_BADGE_CLASSES[emailPresentation?.tone] || EMAIL_BADGE_CLASSES.neutral
                        }`}
                      >
                        {emailPresentation?.label}
                      </span>
                    </dd>
                  </div>

                  <div className="py-3.5 flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 sm:gap-4 min-w-0">
                    <dt className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80 shrink-0">
                      Account Type
                    </dt>
                    <dd className="font-inter text-sm text-[#3A332B] sm:text-right">
                      {roleLabel}
                    </dd>
                  </div>
                </dl>
              </section>

              {/* 2. Orders & 3. Seller Hub */}
              <div className="lg:col-span-5 flex flex-col gap-4 min-w-0">
                <section aria-labelledby="orders-section-heading" className="min-w-0">
                  <Link
                    to="/orders/history"
                    className="block rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 shadow-2xs hover:border-[#5C5140] hover:bg-[#FAF4E8]/60 transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80">
                          Orders
                        </p>
                        <h2
                          id="orders-section-heading"
                          className="font-instrument text-[24px] text-[#3A332B] leading-snug mt-1"
                        >
                          Order History
                        </h2>
                        <p className="font-inter text-sm text-[#5C5140] mt-1.5 leading-relaxed">
                          Track your packages, review payment confirmations, and view receipts.
                        </p>
                      </div>
                      <span
                        aria-hidden="true"
                        className="font-inter text-lg text-[#5C5140] group-hover:text-[#3A332B] group-hover:translate-x-1 transition-all shrink-0 mt-1"
                      >
                        →
                      </span>
                    </div>
                  </Link>
                </section>

                {showSellerHub && (
                  <section aria-labelledby="seller-hub-heading" className="min-w-0">
                    <Link
                      to="/seller-dashboard"
                      className="block rounded-2xl border border-[#DBD0BC] bg-[#FAF4E8] p-5 sm:p-6 shadow-2xs hover:border-[#5C5140] hover:bg-[#F5EBDA] transition-all group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <p className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]">
                            Internal Studio Access
                          </p>
                          <h2
                            id="seller-hub-heading"
                            className="font-instrument text-[24px] text-[#3A332B] leading-snug mt-1"
                          >
                            Seller Hub
                          </h2>
                          <p className="font-inter text-sm text-[#5C5140] mt-1.5 leading-relaxed">
                            Manage products, inventory availability, and order fulfillment.
                          </p>
                        </div>
                        <span
                          aria-hidden="true"
                          className="font-inter text-lg text-[#5C5140] group-hover:text-[#3A332B] group-hover:translate-x-1 transition-all shrink-0 mt-1"
                        >
                          →
                        </span>
                      </div>
                    </Link>
                  </section>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
}
