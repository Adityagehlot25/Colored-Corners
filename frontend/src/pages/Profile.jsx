import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import PasswordField from '../components/common/PasswordField';
import SavedAddressesSection from '../components/addresses/SavedAddressesSection';
import { useCart } from '../context/CartContext';
import {
  changeAuthenticatedUserPassword,
  classifyAccountApiError,
  fetchAuthenticatedUser,
  updateAuthenticatedUserProfile,
} from '../utils/accountApi';
import {
  buildCustomerDisplayName,
  buildProfileNamePatch,
  canAccessSellerHub,
  extractProfileNames,
  formatAccountRoleLabel,
  formatEmailStatusPresentation,
  getCustomerInitials,
  shouldApplyAccountResponse,
} from '../utils/accountProfile';
import {
  MAX_PASSWORD_UTF8_BYTES,
  PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE,
  PASSWORD_POLICY_SUMMARY,
  isPasswordOverByteLimit,
  validateNewPassword,
} from '../utils/passwordPolicy';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  clearLocalSession,
  getSessionGeneration,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
  notifyExternalTokenChange,
  readSessionToken,
  subscribeSessionChanges,
} from '../utils/sessionManager';

const EMAIL_BADGE_CLASSES = {
  verified: 'bg-[#EEF5EE] text-[#2F5233] border-[#C6DEC8]',
  unverified: 'bg-[#FDF5E6] text-[#8A5A00] border-[#E8D2A6]',
  neutral: 'bg-[#FAF4E8] text-[#5C5140] border-[#DBD0BC]',
};

export default function Profile() {
  const navigate = useNavigate();
  const { resetSessionCart } = useCart() || {};

  const [viewState, setViewState] = useState(() =>
    readSessionToken() ? 'loading' : 'unauthenticated'
  );
  const [user, setUser] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [addressSessionGeneration, setAddressSessionGeneration] = useState(() =>
    getSessionGeneration()
  );

  // Profile name editing state
  const [isEditingName, setIsEditingName] = useState(false);
  const [firstNameDraft, setFirstNameDraft] = useState('');
  const [lastNameDraft, setLastNameDraft] = useState('');
  const [nameFieldErrors, setNameFieldErrors] = useState({});
  const [nameFormError, setNameFormError] = useState('');
  const [nameSuccessMessage, setNameSuccessMessage] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);

  // Password change state (kept strictly in memory, never persisted or logged)
  const [isEditingPassword, setIsEditingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordFieldErrors, setPasswordFieldErrors] = useState({});
  const [passwordFormError, setPasswordFormError] = useState('');
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  const isMountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
  const requestSeqRef = useRef(0);
  const nameSaveSeqRef = useRef(0);
  const passwordSaveSeqRef = useRef(0);
  const abortControllerRef = useRef(null);
  const nameAbortControllerRef = useRef(null);
  const passwordAbortControllerRef = useRef(null);
  const savingNameRef = useRef(false);
  const savingPasswordRef = useRef(false);

  const editNameButtonRef = useRef(null);
  const firstNameInputRef = useRef(null);
  const lastNameInputRef = useRef(null);
  const changePasswordButtonRef = useRef(null);
  const currentPasswordInputRef = useRef(null);
  const newPasswordInputRef = useRef(null);
  const confirmPasswordInputRef = useRef(null);

  const cancelInFlightRequests = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (nameAbortControllerRef.current) {
      nameAbortControllerRef.current.abort();
      nameAbortControllerRef.current = null;
    }
    if (passwordAbortControllerRef.current) {
      passwordAbortControllerRef.current.abort();
      passwordAbortControllerRef.current = null;
    }
  }, []);

  const resetTransientForms = useCallback(() => {
    nameSaveSeqRef.current += 1;
    passwordSaveSeqRef.current += 1;
    savingNameRef.current = false;
    savingPasswordRef.current = false;
    if (nameAbortControllerRef.current) {
      nameAbortControllerRef.current.abort();
      nameAbortControllerRef.current = null;
    }
    if (passwordAbortControllerRef.current) {
      passwordAbortControllerRef.current.abort();
      passwordAbortControllerRef.current = null;
    }
    setIsEditingName(false);
    setFirstNameDraft('');
    setLastNameDraft('');
    setNameFieldErrors({});
    setNameFormError('');
    setNameSuccessMessage('');
    setIsSavingName(false);

    setIsEditingPassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordFieldErrors({});
    setPasswordFormError('');
    setIsSavingPassword(false);
  }, []);

  const expireActiveSession = useCallback(
    (message = SESSION_EXPIRED_MESSAGE, { requestToken, requestGeneration } = {}) => {
      const tokenToExpire = requestToken ?? readSessionToken();
      if (tokenToExpire) {
        const result = handleProtectedUnauthorized({
          requestToken: tokenToExpire,
          requestGeneration,
          message: message || SESSION_EXPIRED_MESSAGE,
        });
        if (!result.handled && !result.alreadyExpired) {
          return false;
        }
      }

      sessionEpochRef.current += 1;
      cancelInFlightRequests();
      resetTransientForms();
      if (resetSessionCart) {
        resetSessionCart();
      }
      setUser(null);
      setErrorMessage(message || SESSION_EXPIRED_MESSAGE);
      setViewState('expired');
      return true;
    },
    [cancelInFlightRequests, resetSessionCart, resetTransientForms]
  );

  const loadProfile = useCallback(
    async ({ tokenOverride, showLoading = true } = {}) => {
      const authContext = captureAuthRequestContext(tokenOverride);
      const token = authContext.token;
      if (!token) {
        sessionEpochRef.current += 1;
        cancelInFlightRequests();
        resetTransientForms();
        setUser(null);
        setErrorMessage('');
        setViewState('unauthenticated');
        navigate('/signin?redirect=%2Fprofile', { replace: true });
        return;
      }

      cancelInFlightRequests();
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
          !isAuthContextCurrent(authContext) ||
          !shouldApplyAccountResponse({
            requestSeq,
            latestSeq: requestSeqRef.current,
            requestEpoch,
            currentEpoch: sessionEpochRef.current,
            requestToken,
            currentToken: readSessionToken(),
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
          !isAuthContextCurrent(authContext) ||
          !shouldApplyAccountResponse({
            requestSeq,
            latestSeq: requestSeqRef.current,
            requestEpoch,
            currentEpoch: sessionEpochRef.current,
            requestToken,
            currentToken: readSessionToken(),
            isMounted: isMountedRef.current,
          })
        ) {
          return;
        }

        if (classified.kind === 'unauthenticated') {
          expireActiveSession(classified.message, {
            requestToken: authContext.token,
            requestGeneration: authContext.generation,
          });
          return;
        }

        setUser(null);
        setErrorMessage(classified.message);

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
    [cancelInFlightRequests, expireActiveSession, navigate, resetTransientForms]
  );

  useEffect(() => {
    isMountedRef.current = true;
    const token = readSessionToken();

    if (!token) {
      navigate('/signin?redirect=%2Fprofile', { replace: true });
      return () => {
        isMountedRef.current = false;
        cancelInFlightRequests();
      };
    }

    const timer = setTimeout(() => {
      void loadProfile({ tokenOverride: token, showLoading: false });
    }, 0);

    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      sessionEpochRef.current += 1;
      cancelInFlightRequests();
    };
  }, [cancelInFlightRequests, loadProfile, navigate]);

  useEffect(() => {
    const unsubscribe = subscribeSessionChanges((event) => {
      if (event.type === 'expired') {
        sessionEpochRef.current += 1;
        cancelInFlightRequests();
        resetTransientForms();
        setUser(null);
        setErrorMessage(event.message || SESSION_EXPIRED_MESSAGE);
        setViewState('expired');
        return;
      }

      if (event.type === 'signed_out') {
        sessionEpochRef.current += 1;
        cancelInFlightRequests();
        resetTransientForms();
        setUser(null);
        setErrorMessage('');
        setAddressSessionGeneration(event.generation ?? getSessionGeneration());
        setViewState('unauthenticated');
        navigate('/signin?redirect=%2Fprofile', { replace: true });
        return;
      }

      if (event.type === 'changed') {
        sessionEpochRef.current += 1;
        cancelInFlightRequests();
        resetTransientForms();
        setUser(null);
        setErrorMessage('');
        setAddressSessionGeneration(event.generation ?? getSessionGeneration());
        const nextToken = event.token || readSessionToken();
        if (!nextToken) {
          setViewState('unauthenticated');
          navigate('/signin?redirect=%2Fprofile', { replace: true });
          return;
        }
        void loadProfile({ tokenOverride: nextToken, showLoading: true });
      }
    });

    const handleStorageChange = (event) => {
      if (event.key !== 'token' && event.key !== null) {
        return;
      }
      notifyExternalTokenChange(readSessionToken(), { dedupe: true });
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [cancelInFlightRequests, loadProfile, navigate, resetSessionCart, resetTransientForms]);

  const handleLogout = () => {
    sessionEpochRef.current += 1;
    cancelInFlightRequests();
    resetTransientForms();
    setUser(null);
    setErrorMessage('');
    clearLocalSession({ reason: 'signed_out' });
    if (resetSessionCart) {
      resetSessionCart();
    }
    navigate('/signin', { replace: true });
  };

  // --- Personal Information Edit Handlers ---
  const handleStartEditName = () => {
    if (!user) return;
    const names = extractProfileNames(user);
    setFirstNameDraft(names.firstName || '');
    setLastNameDraft(names.lastName || '');
    setNameFieldErrors({});
    setNameFormError('');
    setNameSuccessMessage('');
    setIsEditingName(true);
    setTimeout(() => {
      firstNameInputRef.current?.focus();
    }, 0);
  };

  const handleCancelEditName = () => {
    nameSaveSeqRef.current += 1;
    savingNameRef.current = false;
    if (nameAbortControllerRef.current) {
      nameAbortControllerRef.current.abort();
      nameAbortControllerRef.current = null;
    }
    setIsSavingName(false);
    setIsEditingName(false);
    setFirstNameDraft('');
    setLastNameDraft('');
    setNameFieldErrors({});
    setNameFormError('');
    setTimeout(() => {
      editNameButtonRef.current?.focus();
    }, 0);
  };

  const handleSaveName = async (event) => {
    event.preventDefault();
    if (!user || savingNameRef.current) return;

    setNameFieldErrors({});
    setNameFormError('');
    setNameSuccessMessage('');

    const patchCheck = buildProfileNamePatch({
      originalUser: user,
      firstNameInput: firstNameDraft,
      lastNameInput: lastNameDraft,
    });

    if (!patchCheck.ok) {
      setNameFieldErrors(patchCheck.errors);
      if (patchCheck.errors.firstName) {
        firstNameInputRef.current?.focus();
      } else if (patchCheck.errors.lastName) {
        lastNameInputRef.current?.focus();
      }
      return;
    }

    if (!patchCheck.changed) {
      setNameFormError('No changes to save.');
      return;
    }

    const authContext = captureAuthRequestContext();
    const requestToken = authContext.token;
    if (!requestToken) {
      expireActiveSession(SESSION_EXPIRED_MESSAGE);
      return;
    }

    if (nameAbortControllerRef.current) {
      nameAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    nameAbortControllerRef.current = controller;

    const requestEpoch = sessionEpochRef.current;
    const requestSeq = ++nameSaveSeqRef.current;
    savingNameRef.current = true;
    setIsSavingName(true);

    try {
      const updatedUser = await updateAuthenticatedUserProfile({
        token: requestToken,
        payload: patchCheck.payload,
        signal: controller.signal,
      });

      if (
        !isAuthContextCurrent(authContext) ||
        !shouldApplyAccountResponse({
          requestSeq,
          latestSeq: nameSaveSeqRef.current,
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestToken,
          currentToken: readSessionToken(),
          isMounted: isMountedRef.current,
        })
      ) {
        return;
      }

      setUser(updatedUser);
      setIsEditingName(false);
      setFirstNameDraft('');
      setLastNameDraft('');
      setNameFieldErrors({});
      setNameFormError('');
      setNameSuccessMessage('Your name has been updated.');
      setTimeout(() => {
        editNameButtonRef.current?.focus();
      }, 0);
    } catch (err) {
      const classified = classifyAccountApiError(
        err,
        'We could not save your name right now. Please try again.'
      );
      if (classified.kind === 'canceled') {
        return;
      }

      if (
        !isAuthContextCurrent(authContext) ||
        !shouldApplyAccountResponse({
          requestSeq,
          latestSeq: nameSaveSeqRef.current,
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestToken,
          currentToken: readSessionToken(),
          isMounted: isMountedRef.current,
        })
      ) {
        return;
      }

      if (classified.kind === 'unauthenticated') {
        expireActiveSession(classified.message, {
          requestToken: authContext.token,
          requestGeneration: authContext.generation,
        });
        return;
      }

      // Preserve unsaved edits and valid session on validation, 403 form error, 429, 5xx, or network error
      setNameFormError(classified.message);
    } finally {
      if (nameAbortControllerRef.current === controller) {
        nameAbortControllerRef.current = null;
      }
      if (
        requestEpoch === sessionEpochRef.current &&
        requestSeq === nameSaveSeqRef.current &&
        isMountedRef.current
      ) {
        savingNameRef.current = false;
        setIsSavingName(false);
      }
    }
  };

  // --- Password Change Handlers ---
  const handleStartChangePassword = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordFieldErrors({});
    setPasswordFormError('');
    setIsEditingPassword(true);
    setTimeout(() => {
      currentPasswordInputRef.current?.focus();
    }, 0);
  };

  const handleCancelChangePassword = () => {
    passwordSaveSeqRef.current += 1;
    savingPasswordRef.current = false;
    if (passwordAbortControllerRef.current) {
      passwordAbortControllerRef.current.abort();
      passwordAbortControllerRef.current = null;
    }
    setIsSavingPassword(false);
    setIsEditingPassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordFieldErrors({});
    setPasswordFormError('');
    setTimeout(() => {
      changePasswordButtonRef.current?.focus();
    }, 0);
  };

  const handleSavePassword = async (event) => {
    event.preventDefault();
    if (!user || !user.canChangePassword || savingPasswordRef.current) return;

    setPasswordFieldErrors({});
    setPasswordFormError('');

    const errors = {};
    if (currentPassword.length === 0) {
      errors.currentPassword = 'Please enter your current password.';
    } else if (isPasswordOverByteLimit(currentPassword)) {
      errors.currentPassword = PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE;
    }

    const policyCheck = validateNewPassword(newPassword, { email: user.email });
    if (!policyCheck.ok) {
      errors.newPassword = policyCheck.message;
    } else if (currentPassword.length > 0 && newPassword === currentPassword) {
      errors.newPassword = 'New password must be different from your current password.';
    }

    if (confirmPassword.length === 0) {
      errors.confirmPassword = 'Please confirm your new password.';
    } else if (confirmPassword !== newPassword) {
      errors.confirmPassword = 'New password and confirmation do not match.';
    }

    if (Object.keys(errors).length > 0) {
      setPasswordFieldErrors(errors);
      if (errors.currentPassword) {
        currentPasswordInputRef.current?.focus();
      } else if (errors.newPassword) {
        newPasswordInputRef.current?.focus();
      } else if (errors.confirmPassword) {
        confirmPasswordInputRef.current?.focus();
      }
      return;
    }

    const authContext = captureAuthRequestContext();
    const requestToken = authContext.token;
    if (!requestToken) {
      expireActiveSession(SESSION_EXPIRED_MESSAGE);
      return;
    }

    if (passwordAbortControllerRef.current) {
      passwordAbortControllerRef.current.abort();
    }
    const controller = new AbortController();
    passwordAbortControllerRef.current = controller;

    const requestEpoch = sessionEpochRef.current;
    const requestSeq = ++passwordSaveSeqRef.current;
    savingPasswordRef.current = true;
    setIsSavingPassword(true);

    try {
      await changeAuthenticatedUserPassword({
        token: requestToken,
        currentPassword,
        newPassword,
        signal: controller.signal,
      });

      if (
        !isAuthContextCurrent(authContext) ||
        !shouldApplyAccountResponse({
          requestSeq,
          latestSeq: passwordSaveSeqRef.current,
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestToken,
          currentToken: readSessionToken(),
          isMounted: isMountedRef.current,
        })
      ) {
        return;
      }

      // Sign out the matching local session and retain the server basket
      sessionEpochRef.current += 1;
      cancelInFlightRequests();
      resetTransientForms();
      setUser(null);
      clearLocalSession({ reason: 'signed_out', expectedToken: requestToken });
      if (resetSessionCart) {
        resetSessionCart();
      }
      navigate('/signin', {
        replace: true,
        state: {
          notice:
            'Your password has been updated and all sessions have been signed out. Please sign in with your new password.',
        },
      });
    } catch (err) {
      const classified = classifyAccountApiError(
        err,
        'We could not update your password right now. Please try again.'
      );
      if (classified.kind === 'canceled') {
        return;
      }

      if (
        !isAuthContextCurrent(authContext) ||
        !shouldApplyAccountResponse({
          requestSeq,
          latestSeq: passwordSaveSeqRef.current,
          requestEpoch,
          currentEpoch: sessionEpochRef.current,
          requestToken,
          currentToken: readSessionToken(),
          isMounted: isMountedRef.current,
        })
      ) {
        return;
      }

      if (classified.kind === 'unauthenticated') {
        expireActiveSession(classified.message, {
          requestToken: authContext.token,
          requestGeneration: authContext.generation,
        });
        return;
      }

      // Recoverable form errors (including wrong current password, 403 form error, 429, 5xx, network)
      // MUST preserve the active session and account view.
      if (classified.code === 'INVALID_CURRENT_PASSWORD') {
        setPasswordFieldErrors({ currentPassword: classified.message });
        currentPasswordInputRef.current?.focus();
      } else if (classified.code === 'PASSWORD_UNCHANGED') {
        setPasswordFieldErrors({ newPassword: classified.message });
        newPasswordInputRef.current?.focus();
      } else {
        setPasswordFormError(classified.message);
      }
    } finally {
      if (passwordAbortControllerRef.current === controller) {
        passwordAbortControllerRef.current = null;
      }
      if (
        requestEpoch === sessionEpochRef.current &&
        requestSeq === passwordSaveSeqRef.current &&
        isMountedRef.current
      ) {
        savingPasswordRef.current = false;
        setIsSavingPassword(false);
      }
    }
  };

  const handleAddressSessionExpired = useCallback(
    (msg) => {
      sessionEpochRef.current += 1;
      cancelInFlightRequests();
      resetTransientForms();
      if (resetSessionCart) {
        resetSessionCart();
      }
      setUser(null);
      setErrorMessage(msg || SESSION_EXPIRED_MESSAGE);
      setViewState('expired');
    },
    [cancelInFlightRequests, resetSessionCart, resetTransientForms]
  );

  const handleAddressAccountForbidden = useCallback(
    (msg) => {
      sessionEpochRef.current += 1;
      cancelInFlightRequests();
      resetTransientForms();
      setUser(null);
      setErrorMessage(msg || 'Your account has been suspended by an Administrator.');
      setViewState('suspended');
    },
    [cancelInFlightRequests, resetTransientForms]
  );

  if (viewState === 'unauthenticated') {
    return null;
  }

  const displayName = user ? buildCustomerDisplayName(user) : '';
  const { firstName, lastName } = user
    ? extractProfileNames(user)
    : { firstName: null, lastName: null };
  const initials = user ? getCustomerInitials(user) : '';
  const emailPresentation = user ? formatEmailStatusPresentation(user.emailStatus) : null;
  const roleLabel = user ? formatAccountRoleLabel(user.role, user.isApprovedSeller) : '';
  const showSellerHub = canAccessSellerHub(user);
  const isCurrentPasswordOverLimit = isPasswordOverByteLimit(currentPassword);

  const namePatchPreview = user
    ? buildProfileNamePatch({
        originalUser: user,
        firstNameInput: firstNameDraft,
        lastNameInput: lastNameDraft,
      })
    : { ok: false, changed: false };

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
              <div className="lg:col-span-7 flex flex-col gap-6 min-w-0">
                {/* 1. Personal Information */}
                <section
                  aria-labelledby="personal-info-heading"
                  className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 shadow-2xs min-w-0"
                >
                  <div className="border-b border-[#E8E1D3] pb-3.5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h2
                        id="personal-info-heading"
                        className="font-instrument text-[24px] sm:text-[28px] text-[#3A332B] leading-snug"
                      >
                        Personal Information
                      </h2>
                      <p className="font-inter text-xs sm:text-sm text-[#5C5140]/85 mt-1">
                        Manage your display name. Your email address cannot be edited here.
                      </p>
                    </div>
                    {!isEditingName && (
                      <button
                        ref={editNameButtonRef}
                        type="button"
                        onClick={handleStartEditName}
                        className="shrink-0 inline-flex items-center justify-center px-3.5 py-2 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                      >
                        Edit
                      </button>
                    )}
                  </div>

                  {nameSuccessMessage && !isEditingName && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="mt-4 rounded-xl border border-[#C6DEC8] bg-[#EEF5EE] px-4 py-2.5 font-inter text-sm text-[#2F5233]"
                    >
                      {nameSuccessMessage}
                    </div>
                  )}

                  {isEditingName ? (
                    <form
                      onSubmit={handleSaveName}
                      noValidate
                      aria-busy={isSavingName}
                      className="mt-4 space-y-4 min-w-0"
                    >
                      {nameFormError && (
                        <div
                          role="alert"
                          className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] px-4 py-3 font-inter text-sm text-[#9A3424]"
                        >
                          {nameFormError}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 min-w-0">
                        <div className="flex flex-col gap-1.5 min-w-0">
                          <label
                            htmlFor="profile-first-name"
                            className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]"
                          >
                            First Name
                          </label>
                          <input
                            ref={firstNameInputRef}
                            id="profile-first-name"
                            name="firstName"
                            type="text"
                            autoComplete="given-name"
                            disabled={isSavingName}
                            value={firstNameDraft}
                            onChange={(e) => {
                              setFirstNameDraft(e.target.value);
                              if (nameFieldErrors.firstName) {
                                setNameFieldErrors((prev) => ({ ...prev, firstName: '' }));
                              }
                            }}
                            aria-invalid={nameFieldErrors.firstName ? 'true' : undefined}
                            aria-describedby={
                              nameFieldErrors.firstName ? 'profile-first-name-error' : undefined
                            }
                            placeholder="Optional"
                            className={`h-[46px] w-full px-3.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] placeholder:text-[#5C5140]/50 outline-none focus:border-[#5C5140] focus:ring-2 focus:ring-[#5C5140]/20 disabled:opacity-70 ${
                              nameFieldErrors.firstName ? 'border-[#9A3424]' : 'border-[#E8E1D3]'
                            }`}
                          />
                          {nameFieldErrors.firstName && (
                            <p
                              id="profile-first-name-error"
                              role="alert"
                              className="font-inter text-xs text-[#9A3424]"
                            >
                              {nameFieldErrors.firstName}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-col gap-1.5 min-w-0">
                          <label
                            htmlFor="profile-last-name"
                            className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]"
                          >
                            Last Name
                          </label>
                          <input
                            ref={lastNameInputRef}
                            id="profile-last-name"
                            name="lastName"
                            type="text"
                            autoComplete="family-name"
                            disabled={isSavingName}
                            value={lastNameDraft}
                            onChange={(e) => {
                              setLastNameDraft(e.target.value);
                              if (nameFieldErrors.lastName) {
                                setNameFieldErrors((prev) => ({ ...prev, lastName: '' }));
                              }
                            }}
                            aria-invalid={nameFieldErrors.lastName ? 'true' : undefined}
                            aria-describedby={
                              nameFieldErrors.lastName ? 'profile-last-name-error' : undefined
                            }
                            placeholder="Optional"
                            className={`h-[46px] w-full px-3.5 rounded-[10px] bg-white border font-inter text-sm text-[#3A332B] placeholder:text-[#5C5140]/50 outline-none focus:border-[#5C5140] focus:ring-2 focus:ring-[#5C5140]/20 disabled:opacity-70 ${
                              nameFieldErrors.lastName ? 'border-[#9A3424]' : 'border-[#E8E1D3]'
                            }`}
                          />
                          {nameFieldErrors.lastName && (
                            <p
                              id="profile-last-name-error"
                              role="alert"
                              className="font-inter text-xs text-[#9A3424]"
                            >
                              {nameFieldErrors.lastName}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl border border-[#E8E1D3] bg-[#FAF4E8]/70 px-3.5 py-2.5 min-w-0">
                        <p className="font-inter text-[11px] font-semibold uppercase tracking-wider text-[#5C5140]/80">
                          Email Address (Read-only)
                        </p>
                        <p className="font-inter text-sm text-[#3A332B] mt-0.5 [overflow-wrap:anywhere]">
                          {user.email}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <button
                          type="submit"
                          disabled={isSavingName || (namePatchPreview.ok && !namePatchPreview.changed)}
                          className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                        >
                          {isSavingName ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelEditName}
                          disabled={isSavingName}
                          className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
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
                              EMAIL_BADGE_CLASSES[emailPresentation?.tone] ||
                              EMAIL_BADGE_CLASSES.neutral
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
                  )}
                </section>

                {/* 2. Saved Addresses */}
                <SavedAddressesSection
                  key={`${addressSessionGeneration}:${user.id}`}
                  onSessionExpired={handleAddressSessionExpired}
                  onAccountForbidden={handleAddressAccountForbidden}
                />

                {/* 3. Password & Sign-In */}
                <section
                  aria-labelledby="password-security-heading"
                  className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 shadow-2xs min-w-0"
                >
                  <div className="border-b border-[#E8E1D3] pb-3.5 flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h2
                        id="password-security-heading"
                        className="font-instrument text-[24px] sm:text-[28px] text-[#3A332B] leading-snug"
                      >
                        Password &amp; Sign-In
                      </h2>
                      <p className="font-inter text-xs sm:text-sm text-[#5C5140]/85 mt-1">
                        {user.canChangePassword
                          ? 'Changing your password signs you out of every Coloured Corners session.'
                          : 'Manage how you sign in to your Coloured Corners account.'}
                      </p>
                    </div>
                    {user.canChangePassword && !isEditingPassword && (
                      <button
                        ref={changePasswordButtonRef}
                        type="button"
                        onClick={handleStartChangePassword}
                        className="shrink-0 inline-flex items-center justify-center px-3.5 py-2 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                      >
                        Change Password
                      </button>
                    )}
                  </div>

                  {!user.canChangePassword ? (
                    <div className="mt-4 rounded-xl border border-[#DBD0BC] bg-[#FAF4E8] px-4 py-3.5">
                      <p className="font-inter text-sm font-medium text-[#3A332B]">
                        You sign in with Google
                      </p>
                      <p className="font-inter text-xs text-[#5C5140] mt-1 leading-relaxed">
                        Password changes and password reset links are not enabled for Google-only
                        accounts. Continue signing in with your linked Google account.
                      </p>
                    </div>
                  ) : isEditingPassword ? (
                    <form
                      onSubmit={handleSavePassword}
                      noValidate
                      aria-busy={isSavingPassword}
                      className="mt-4 space-y-4 min-w-0"
                    >
                      {passwordFormError && (
                        <div
                          role="alert"
                          className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] px-4 py-3 font-inter text-sm text-[#9A3424]"
                        >
                          {passwordFormError}
                        </div>
                      )}

                      <PasswordField
                        ref={currentPasswordInputRef}
                        id="current-password"
                        name="currentPassword"
                        label="Current Password"
                        value={currentPassword}
                        onChange={(e) => {
                          setCurrentPassword(e.target.value);
                          if (passwordFieldErrors.currentPassword) {
                            setPasswordFieldErrors((prev) => ({ ...prev, currentPassword: '' }));
                          }
                        }}
                        autoComplete="current-password"
                        placeholder="Enter your current password"
                        required
                        disabled={isSavingPassword}
                        error={passwordFieldErrors.currentPassword}
                      />

                      {(isCurrentPasswordOverLimit ||
                        passwordFieldErrors.currentPassword ===
                          PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE) && (
                        <div
                          role="status"
                          className="rounded-xl border border-[#E8D2A6] bg-[#FDF5E6] px-4 py-3 font-inter text-xs text-[#6B4A00] leading-relaxed"
                        >
                          <p>
                            {passwordFieldErrors.currentPassword ===
                            PASSWORD_OVER_LIMIT_RECOVERY_MESSAGE ? (
                              <>
                                Need help resetting a legacy password over {MAX_PASSWORD_UTF8_BYTES}{' '}
                                bytes? Choose{' '}
                              </>
                            ) : (
                              <>
                                This password exceeds the {MAX_PASSWORD_UTF8_BYTES}-byte limit. If
                                you used it before, choose{' '}
                              </>
                            )}
                            <Link
                              to="/forgot-password"
                              className="font-semibold underline underline-offset-2 text-[#3A332B] hover:text-[#5C5140]"
                            >
                              Forgot password
                            </Link>{' '}
                            to set a new one. Your current session stays signed in until you reset.
                          </p>
                        </div>
                      )}

                      <PasswordField
                        ref={newPasswordInputRef}
                        id="new-password"
                        name="newPassword"
                        label="New Password"
                        value={newPassword}
                        onChange={(e) => {
                          setNewPassword(e.target.value);
                          if (passwordFieldErrors.newPassword) {
                            setPasswordFieldErrors((prev) => ({ ...prev, newPassword: '' }));
                          }
                        }}
                        autoComplete="new-password"
                        placeholder="Create a new passphrase"
                        required
                        disabled={isSavingPassword}
                        hint={PASSWORD_POLICY_SUMMARY}
                        error={passwordFieldErrors.newPassword}
                      />

                      <PasswordField
                        ref={confirmPasswordInputRef}
                        id="confirm-new-password"
                        name="confirmNewPassword"
                        label="Confirm New Password"
                        value={confirmPassword}
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          if (passwordFieldErrors.confirmPassword) {
                            setPasswordFieldErrors((prev) => ({ ...prev, confirmPassword: '' }));
                          }
                        }}
                        autoComplete="new-password"
                        placeholder="Re-enter your new password"
                        required
                        disabled={isSavingPassword}
                        error={passwordFieldErrors.confirmPassword}
                      />

                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <button
                          type="submit"
                          disabled={isSavingPassword}
                          className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                        >
                          {isSavingPassword ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelChangePassword}
                          disabled={isSavingPassword}
                          className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="mt-4 font-inter text-sm text-[#5C5140] leading-relaxed">
                      Update your password regularly. After saving a new password, you will be
                      redirected to sign in again and your saved basket will stay intact.
                    </p>
                  )}
                </section>
              </div>

              {/* 3. Orders & 4. Seller Hub */}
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
