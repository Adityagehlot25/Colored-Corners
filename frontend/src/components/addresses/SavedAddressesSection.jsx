import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DeliveryAddressForm from './DeliveryAddressForm';
import {
  classifyAddressApiError,
  createSavedAddress,
  deleteSavedAddress,
  listSavedAddresses,
  setDefaultSavedAddress,
  updateSavedAddress,
} from '../../utils/addressApi';
import {
  EMPTY_SHIPPING_ADDRESS,
  MAX_SAVED_ADDRESSES,
  buildSaveAddressPayload,
  formatAddressLabel,
  formatFullAddressLines,
  normalizeShippingFieldsForForm,
  pickPredictedDefaultAfterDelete,
  sortSavedAddresses,
  validateAddressLabelFields,
} from '../../utils/addressHelpers';
import { validateShippingAddressForm } from '../../utils/cartHelpers';
import {
  SESSION_EXPIRED_MESSAGE,
  captureAuthRequestContext,
  handleProtectedUnauthorized,
  isAuthContextCurrent,
} from '../../utils/sessionManager';

const ALL_TOUCHED = Object.freeze({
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

export default function SavedAddressesSection({ onSessionExpired, onAccountForbidden }) {
  const [addresses, setAddresses] = useState([]);
  const [maxAddresses, setMaxAddresses] = useState(MAX_SAVED_ADDRESSES);
  const [loadState, setLoadState] = useState('loading'); // 'loading' | 'ready' | 'error'
  const [loadError, setLoadError] = useState('');

  // Editor state: null | { mode: 'add' } | { mode: 'edit', id, version, isDefault }
  const [editor, setEditor] = useState(null);
  const [formValues, setFormValues] = useState({ ...EMPTY_SHIPPING_ADDRESS });
  const [labelType, setLabelType] = useState('HOME');
  const [customLabel, setCustomLabel] = useState('');
  const [makeDefaultDraft, setMakeDefaultDraft] = useState(false);
  const [touched, setTouched] = useState({});
  const [formError, setFormError] = useState('');
  const [uncertainSaveNotice, setUncertainSaveNotice] = useState(false);
  const [staleConflictAddress, setStaleConflictAddress] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  // Per-row action state
  const [pendingDefaultId, setPendingDefaultId] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [listError, setListError] = useState('');
  const [successNotice, setSuccessNotice] = useState('');

  const isMountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const mutationSeqRef = useRef(0);
  const loadAbortRef = useRef(null);
  const mutationAbortRef = useRef(null);
  const mutationBusyRef = useRef(false);

  const addButtonRef = useRef(null);
  const firstInputRef = useRef(null);
  const returnFocusTargetRef = useRef(null);
  const rowEditButtonRefs = useRef(new Map());
  const rowDeleteButtonRefs = useRef(new Map());

  const cancelLoad = useCallback(() => {
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
      loadAbortRef.current = null;
    }
  }, []);

  const cancelMutation = useCallback(() => {
    if (mutationAbortRef.current) {
      mutationAbortRef.current.abort();
      mutationAbortRef.current = null;
    }
  }, []);

  const handleAuthFailure = useCallback(
    (classified, authContext) => {
      if (classified.kind === 'unauthenticated') {
        const result = handleProtectedUnauthorized({
          requestToken: authContext.token,
          requestGeneration: authContext.generation,
          message: SESSION_EXPIRED_MESSAGE,
        });
        if (result.handled || result.alreadyExpired) {
          onSessionExpired?.(result.message || SESSION_EXPIRED_MESSAGE);
        }
        return true;
      }
      if (classified.kind === 'forbidden') {
        onAccountForbidden?.(classified.message);
        return true;
      }
      return false;
    },
    [onAccountForbidden, onSessionExpired]
  );

  const restoreFocus = useCallback((fallbackAdd = false) => {
    const target = returnFocusTargetRef.current;
    returnFocusTargetRef.current = null;
    setTimeout(() => {
      if (target && typeof target.focus === 'function' && target.isConnected) {
        target.focus();
      } else if (fallbackAdd && addButtonRef.current && addButtonRef.current.isConnected) {
        addButtonRef.current.focus();
      }
    }, 0);
  }, []);

  const fetchAddresses = useCallback(async ({ showLoading = true } = {}) => {
    const authContext = captureAuthRequestContext();
    if (!authContext.token) return null;

    cancelLoad();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    if (showLoading) {
      setLoadState('loading');
      setLoadError('');
    }

    try {
      const data = await listSavedAddresses({
        token: authContext.token,
        signal: controller.signal,
      });
      if (!isMountedRef.current || seq !== loadSeqRef.current || !isAuthContextCurrent(authContext)) {
        return null;
      }
      const sorted = sortSavedAddresses(data.addresses);
      setAddresses(sorted);
      setMaxAddresses(data.maxAddresses || MAX_SAVED_ADDRESSES);
      setLoadState('ready');
      setLoadError('');
      return sorted;
    } catch (err) {
      const classified = classifyAddressApiError(err, 'Could not load your saved addresses.');
      if (classified.kind === 'canceled') return null;
      if (!isMountedRef.current || seq !== loadSeqRef.current) return null;
      if (handleAuthFailure(classified, authContext)) return null;
      if (!isAuthContextCurrent(authContext)) return null;

      setLoadState('error');
      setLoadError(classified.message);
      return null;
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
    }
  }, [cancelLoad, handleAuthFailure]);

  useEffect(() => {
    isMountedRef.current = true;
    const timer = setTimeout(() => {
      void fetchAddresses({ showLoading: true });
    }, 0);
    return () => {
      isMountedRef.current = false;
      clearTimeout(timer);
      cancelLoad();
      cancelMutation();
    };
  }, [cancelLoad, cancelMutation, fetchAddresses]);

  const sortedAddresses = useMemo(() => sortSavedAddresses(addresses), [addresses]);
  const atLimit = sortedAddresses.length >= maxAddresses;

  const liveValidation = useMemo(() => {
    const ship = validateShippingAddressForm(formValues);
    const lbl = validateAddressLabelFields({ labelType, customLabel });
    return {
      isValid: ship.isValid && lbl.isValid,
      errors: { ...ship.errors, ...lbl.errors },
    };
  }, [customLabel, formValues, labelType]);

  const openAddEditor = (triggerEl = null) => {
    if (atLimit || mutationBusyRef.current) return;
    returnFocusTargetRef.current = triggerEl || addButtonRef.current;
    setEditor({ mode: 'add' });
    setFormValues({ ...EMPTY_SHIPPING_ADDRESS });
    setLabelType('HOME');
    setCustomLabel('');
    setMakeDefaultDraft(sortedAddresses.length === 0);
    setTouched({});
    setFormError('');
    setUncertainSaveNotice(false);
    setStaleConflictAddress(null);
    setListError('');
    setSuccessNotice('');
    setConfirmDeleteId(null);
    setTimeout(() => firstInputRef.current?.focus(), 0);
  };

  const openEditEditor = (entry) => {
    if (!entry || mutationBusyRef.current) return;
    returnFocusTargetRef.current = rowEditButtonRefs.current.get(entry.id) || addButtonRef.current;
    setEditor({
      mode: 'edit',
      id: entry.id,
      version: entry.version,
      isDefault: Boolean(entry.isDefault),
    });
    setFormValues(normalizeShippingFieldsForForm(entry.shippingAddress));
    setLabelType(entry.labelType || 'HOME');
    setCustomLabel(entry.labelType === 'OTHER' ? entry.customLabel || '' : '');
    setMakeDefaultDraft(false);
    setTouched({});
    setFormError('');
    setUncertainSaveNotice(false);
    setStaleConflictAddress(null);
    setListError('');
    setSuccessNotice('');
    setConfirmDeleteId(null);
    setTimeout(() => firstInputRef.current?.focus(), 0);
  };

  const closeEditor = ({ restore = true } = {}) => {
    mutationSeqRef.current += 1;
    cancelMutation();
    mutationBusyRef.current = false;
    setIsSaving(false);
    setEditor(null);
    setFormValues({ ...EMPTY_SHIPPING_ADDRESS });
    setLabelType('HOME');
    setCustomLabel('');
    setMakeDefaultDraft(false);
    setTouched({});
    setFormError('');
    setUncertainSaveNotice(false);
    setStaleConflictAddress(null);
    if (restore) {
      restoreFocus(true);
    }
  };

  const handleFieldChange = (field, nextVal) => {
    setFormValues((prev) => ({ ...prev, [field]: nextVal }));
    setTouched((prev) => ({ ...prev, [field]: true }));
    if (formError) setFormError('');
    if (uncertainSaveNotice) setUncertainSaveNotice(false);
  };

  const handleSaveAddress = async (event) => {
    event.preventDefault();
    if (!editor || mutationBusyRef.current) return;

    setTouched({ ...ALL_TOUCHED });
    setFormError('');
    setSuccessNotice('');

    const isUpdate = editor.mode === 'edit';
    const built = buildSaveAddressPayload({
      shippingAddress: formValues,
      labelType,
      customLabel,
      isDefault: isUpdate ? (makeDefaultDraft ? true : undefined) : makeDefaultDraft,
      expectedVersion: isUpdate ? editor.version : undefined,
      isUpdate,
    });

    if (!built.isValid) {
      return;
    }

    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      onSessionExpired?.(SESSION_EXPIRED_MESSAGE);
      return;
    }

    cancelMutation();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    const seq = ++mutationSeqRef.current;
    mutationBusyRef.current = true;
    setIsSaving(true);

    try {
      const data = isUpdate
        ? await updateSavedAddress({
            token: authContext.token,
            id: editor.id,
            payload: built.payload,
            signal: controller.signal,
          })
        : await createSavedAddress({
            token: authContext.token,
            payload: built.payload,
            signal: controller.signal,
          });

      if (
        !isMountedRef.current ||
        seq !== mutationSeqRef.current ||
        !isAuthContextCurrent(authContext)
      ) {
        return;
      }

      if (Array.isArray(data?.addresses)) {
        setAddresses(sortSavedAddresses(data.addresses));
      } else {
        await fetchAddresses({ showLoading: false });
      }
      if (data?.maxAddresses) {
        setMaxAddresses(Number(data.maxAddresses));
      }
      setLoadState('ready');
      setLoadError('');
      setEditor(null);
      setFormValues({ ...EMPTY_SHIPPING_ADDRESS });
      setCustomLabel('');
      setMakeDefaultDraft(false);
      setTouched({});
      setFormError('');
      setUncertainSaveNotice(false);
      setStaleConflictAddress(null);
      setSuccessNotice(isUpdate ? 'Saved address updated.' : 'Address saved to your account.');
      restoreFocus(true);
    } catch (err) {
      const classified = classifyAddressApiError(err, 'Could not save this address right now.');
      if (classified.kind === 'canceled') return;
      if (!isMountedRef.current || seq !== mutationSeqRef.current) return;
      if (handleAuthFailure(classified, authContext)) return;
      if (!isAuthContextCurrent(authContext)) return;

      if (classified.kind === 'conflict' && classified.code === 'ADDRESS_STALE' && classified.latestAddress) {
        setStaleConflictAddress(classified.latestAddress);
        setFormError(classified.message);
      } else if (classified.kind === 'conflict' && classified.code === 'ADDRESS_LIMIT_REACHED') {
        setFormError(classified.message);
        void fetchAddresses({ showLoading: false });
      } else if (classified.kind === 'not_found') {
        setFormError('This address was removed in another tab or session. Refreshing your list.');
        void fetchAddresses({ showLoading: false });
      } else if (classified.kind === 'network') {
        setUncertainSaveNotice(true);
        setFormError(
          'We could not confirm whether your address was saved due to a connection interruption. Refresh your list before retrying to avoid duplicates.'
        );
      } else {
        setFormError(classified.message);
      }
    } finally {
      if (mutationAbortRef.current === controller) {
        mutationAbortRef.current = null;
      }
      if (isMountedRef.current && seq === mutationSeqRef.current) {
        mutationBusyRef.current = false;
        setIsSaving(false);
      }
    }
  };

  const handleLoadLatestIntoEditor = () => {
    if (!staleConflictAddress) return;
    setEditor({
      mode: 'edit',
      id: staleConflictAddress.id,
      version: staleConflictAddress.version,
      isDefault: Boolean(staleConflictAddress.isDefault),
    });
    setFormValues(normalizeShippingFieldsForForm(staleConflictAddress.shippingAddress));
    setLabelType(staleConflictAddress.labelType || 'HOME');
    setCustomLabel(staleConflictAddress.labelType === 'OTHER' ? staleConflictAddress.customLabel || '' : '');
    setStaleConflictAddress(null);
    setFormError('');
    setTouched({});
    setAddresses((prev) =>
      sortSavedAddresses(
        prev.map((item) => (item.id === staleConflictAddress.id ? staleConflictAddress : item))
      )
    );
  };

  const handleMakeDefault = async (entry) => {
    if (!entry || entry.isDefault || mutationBusyRef.current) return;

    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      onSessionExpired?.(SESSION_EXPIRED_MESSAGE);
      return;
    }

    cancelMutation();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    const seq = ++mutationSeqRef.current;
    mutationBusyRef.current = true;
    setPendingDefaultId(entry.id);
    setListError('');
    setSuccessNotice('');

    try {
      const data = await setDefaultSavedAddress({
        token: authContext.token,
        id: entry.id,
        signal: controller.signal,
      });
      if (
        !isMountedRef.current ||
        seq !== mutationSeqRef.current ||
        !isAuthContextCurrent(authContext)
      ) {
        return;
      }
      if (Array.isArray(data?.addresses)) {
        setAddresses(sortSavedAddresses(data.addresses));
      } else {
        await fetchAddresses({ showLoading: false });
      }
      setSuccessNotice(`"${formatAddressLabel(entry)}" is now your default delivery address.`);
    } catch (err) {
      const classified = classifyAddressApiError(err, 'Could not update default address.');
      if (classified.kind === 'canceled') return;
      if (!isMountedRef.current || seq !== mutationSeqRef.current) return;
      if (handleAuthFailure(classified, authContext)) return;
      if (!isAuthContextCurrent(authContext)) return;
      setListError(classified.message);
      if (classified.kind === 'not_found') {
        void fetchAddresses({ showLoading: false });
      }
    } finally {
      if (mutationAbortRef.current === controller) {
        mutationAbortRef.current = null;
      }
      if (isMountedRef.current && seq === mutationSeqRef.current) {
        mutationBusyRef.current = false;
        setPendingDefaultId(null);
      }
    }
  };

  const handleConfirmDelete = async (entry) => {
    if (!entry || mutationBusyRef.current) return;

    const authContext = captureAuthRequestContext();
    if (!authContext.token) {
      onSessionExpired?.(SESSION_EXPIRED_MESSAGE);
      return;
    }

    cancelMutation();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    const seq = ++mutationSeqRef.current;
    mutationBusyRef.current = true;
    setDeletingId(entry.id);
    setListError('');
    setSuccessNotice('');

    try {
      const data = await deleteSavedAddress({
        token: authContext.token,
        id: entry.id,
        expectedVersion: entry.version,
        signal: controller.signal,
      });
      if (
        !isMountedRef.current ||
        seq !== mutationSeqRef.current ||
        !isAuthContextCurrent(authContext)
      ) {
        return;
      }
      const nextList = Array.isArray(data?.addresses)
        ? sortSavedAddresses(data.addresses)
        : sortedAddresses.filter((item) => item.id !== entry.id);
      setAddresses(nextList);
      setConfirmDeleteId(null);

      if (editor?.mode === 'edit' && editor.id === entry.id) {
        setEditor(null);
      }

      if (data?.promotedDefaultId) {
        const promoted = nextList.find((item) => item.id === data.promotedDefaultId);
        setSuccessNotice(
          promoted
            ? `Address removed. "${formatAddressLabel(promoted)}" is now your default address.`
            : 'Address removed and default updated.'
        );
      } else {
        setSuccessNotice('Saved address removed.');
      }

      setTimeout(() => {
        if (addButtonRef.current && addButtonRef.current.isConnected) {
          addButtonRef.current.focus();
        }
      }, 0);
    } catch (err) {
      const classified = classifyAddressApiError(err, 'Could not delete this saved address.');
      if (classified.kind === 'canceled') return;
      if (!isMountedRef.current || seq !== mutationSeqRef.current) return;
      if (handleAuthFailure(classified, authContext)) return;
      if (!isAuthContextCurrent(authContext)) return;

      setListError(classified.message);
      if (classified.kind === 'not_found' || classified.kind === 'conflict') {
        setConfirmDeleteId(null);
        void fetchAddresses({ showLoading: false });
      }
    } finally {
      if (mutationAbortRef.current === controller) {
        mutationAbortRef.current = null;
      }
      if (isMountedRef.current && seq === mutationSeqRef.current) {
        mutationBusyRef.current = false;
        setDeletingId(null);
      }
    }
  };

  const anyRowBusy = Boolean(pendingDefaultId || deletingId || isSaving);

  return (
    <section
      aria-labelledby="saved-addresses-heading"
      data-testid="saved-addresses-section"
      className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 shadow-2xs min-w-0"
    >
      <div className="border-b border-[#E8E1D3] pb-3.5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2
            id="saved-addresses-heading"
            className="font-instrument text-[24px] sm:text-[28px] text-[#3A332B] leading-snug"
          >
            Saved Addresses
          </h2>
          <p className="font-inter text-xs sm:text-sm text-[#5C5140]/85 mt-1">
            Store up to {maxAddresses} delivery addresses for faster checkout.
            {loadState === 'ready' && sortedAddresses.length > 0 && (
              <span className="ml-1 font-medium text-[#3A332B]">
                ({sortedAddresses.length} of {maxAddresses} saved)
              </span>
            )}
          </p>
        </div>

        {!editor && loadState === 'ready' && sortedAddresses.length > 0 && (
          <button
            ref={addButtonRef}
            type="button"
            disabled={atLimit || anyRowBusy}
            onClick={(e) => openAddEditor(e.currentTarget)}
            className="shrink-0 inline-flex items-center justify-center px-3.5 py-2 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
          >
            Add address
          </button>
        )}
      </div>

      {successNotice && !editor && (
        <div
          role="status"
          aria-live="polite"
          className="mt-4 rounded-xl border border-[#C6DEC8] bg-[#EEF5EE] px-4 py-2.5 font-inter text-sm text-[#2F5233]"
        >
          {successNotice}
        </div>
      )}

      {listError && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-[#E8BEB7] bg-[#FCECE9] px-4 py-3 font-inter text-sm text-[#9A3424]"
        >
          {listError}
        </div>
      )}

      {loadState === 'ready' && atLimit && !editor && (
        <div
          role="status"
          data-testid="address-limit-notice"
          className="mt-4 rounded-xl border border-[#E8D2A6] bg-[#FDF5E6] px-4 py-3 font-inter text-xs sm:text-sm text-[#6B4A00] leading-relaxed"
        >
          You have reached the maximum of {maxAddresses} saved addresses. Delete an existing address
          to free a slot. You can still edit existing addresses or use a one-time address at
          checkout.
        </div>
      )}

      {loadState === 'loading' && (
        <div
          role="status"
          aria-live="polite"
          aria-busy="true"
          className="mt-4 space-y-3"
        >
          <p className="font-inter text-xs text-[#5C5140]">Loading saved addresses...</p>
          <div className="h-24 rounded-xl bg-[#FAF4E8] border border-[#E8E1D3] animate-pulse" />
        </div>
      )}

      {loadState === 'error' && (
        <div
          role="alert"
          data-testid="addresses-load-error"
          className="mt-4 rounded-xl border border-[#E8BEB7] bg-[#FCECE9] px-4 py-4 space-y-3"
        >
          <p className="font-inter text-sm text-[#9A3424]">{loadError}</p>
          <button
            type="button"
            onClick={() => void fetchAddresses({ showLoading: true })}
            className="inline-flex items-center justify-center px-4 py-2 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
          >
            Retry
          </button>
        </div>
      )}

      {editor && (
        <form
          onSubmit={handleSaveAddress}
          noValidate
          aria-busy={isSaving}
          data-testid="profile-address-editor"
          className="mt-4 rounded-xl border border-[#DBD0BC] bg-[#FAF4E8]/40 p-4 sm:p-5 space-y-4 min-w-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-instrument text-xl text-[#3A332B]">
              {editor.mode === 'edit' ? 'Edit Saved Address' : 'Add a New Address'}
            </h3>
            {editor.mode === 'edit' && editor.isDefault && (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#C6DEC8] bg-[#EEF5EE] text-[#2F5233] font-inter text-xs font-medium">
                Default address
              </span>
            )}
          </div>

          <DeliveryAddressForm
            idPrefix="profile-addr"
            value={formValues}
            errors={liveValidation.errors}
            touched={touched}
            onChange={handleFieldChange}
            disabled={isSaving}
            showLabelFields
            labelType={labelType}
            customLabel={customLabel}
            onLabelTypeChange={(next) => {
              setLabelType(next);
              setTouched((prev) => ({ ...prev, labelType: true }));
              if (formError) setFormError('');
            }}
            onCustomLabelChange={(next) => {
              setCustomLabel(next);
              setTouched((prev) => ({ ...prev, customLabel: true }));
              if (formError) setFormError('');
            }}
            firstInputRef={firstInputRef}
            errorBanner={formError}
            middleSlot={
              staleConflictAddress ? (
                <div
                  role="status"
                  className="rounded-xl border border-[#E8D2A6] bg-[#FDF5E6] p-3.5 text-xs text-[#6B4A00] space-y-2"
                >
                  <p className="font-semibold">Latest saved version found:</p>
                  <p className="text-[#3A332B] [overflow-wrap:anywhere]">
                    <strong>{formatAddressLabel(staleConflictAddress)}</strong> —{' '}
                    {staleConflictAddress.shippingAddress.recipientName},{' '}
                    {formatFullAddressLines(staleConflictAddress.shippingAddress).fullText}, +91{' '}
                    {staleConflictAddress.shippingAddress.phone}
                  </p>
                  <button
                    type="button"
                    onClick={handleLoadLatestIntoEditor}
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border border-[#5C5140] bg-white text-[#3A332B] font-medium hover:bg-[#FAF4E8] cursor-pointer"
                  >
                    Load latest details
                  </button>
                </div>
              ) : uncertainSaveNotice ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const refreshed = await fetchAddresses({ showLoading: false });
                      if (refreshed) {
                        setUncertainSaveNotice(false);
                        setFormError(
                          'Address list refreshed. Check whether your address already appears below before saving again.'
                        );
                      }
                    }}
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border border-[#5C5140] bg-white text-[#3A332B] text-xs font-medium hover:bg-[#FAF4E8] cursor-pointer"
                  >
                    Refresh list first
                  </button>
                </div>
              ) : null
            }
            bottomSlot={
              editor.mode === 'add' ? (
                sortedAddresses.length === 0 ? (
                  <p className="text-xs text-[#5C5140] bg-[#FAF4E8] border border-[#E8E1D3] rounded-lg px-3 py-2">
                    Your first saved address will automatically become your default delivery address.
                  </p>
                ) : (
                  <label className="inline-flex items-start gap-2.5 text-sm text-[#3A332B] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={makeDefaultDraft}
                      disabled={isSaving}
                      onChange={(e) => setMakeDefaultDraft(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#5C5140] cursor-pointer"
                    />
                    <span>Make this my default delivery address</span>
                  </label>
                )
              ) : !editor.isDefault ? (
                <label className="inline-flex items-start gap-2.5 text-sm text-[#3A332B] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={makeDefaultDraft}
                    disabled={isSaving}
                    onChange={(e) => setMakeDefaultDraft(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[#5C5140] cursor-pointer"
                  />
                  <span>Also make this my default delivery address</span>
                </label>
              ) : (
                <p className="text-xs text-[#5C5140]/85">
                  Editing this address keeps it as your default delivery address.
                </p>
              )
            }
          />

          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[#E8E1D3]">
            <button
              type="submit"
              disabled={isSaving || uncertainSaveNotice || Boolean(staleConflictAddress)}
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
            >
              {isSaving ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => closeEditor({ restore: true })}
              disabled={isSaving}
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-sm font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {loadState === 'ready' && !editor && sortedAddresses.length === 0 && (
        <div
          data-testid="addresses-empty-state"
          className="mt-4 rounded-xl border border-dashed border-[#DBD0BC] bg-[#FAF4E8]/50 px-5 py-8 text-center space-y-3"
        >
          <p className="font-inter text-sm text-[#3A332B] font-medium">
            No saved addresses yet
          </p>
          <p className="font-inter text-xs sm:text-sm text-[#5C5140]/85 max-w-md mx-auto">
            Save your usual home or work delivery details so you can confirm them quickly at
            checkout.
          </p>
          <button
            ref={addButtonRef}
            type="button"
            onClick={(e) => openAddEditor(e.currentTarget)}
            className="mt-1 inline-flex items-center justify-center px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
          >
            Add address
          </button>
        </div>
      )}

      {loadState === 'ready' && sortedAddresses.length > 0 && (
        <ul className="mt-4 space-y-3 min-w-0" aria-label="Saved delivery addresses">
          {sortedAddresses.map((entry) => {
            const label = formatAddressLabel(entry);
            const lines = formatFullAddressLines(entry.shippingAddress);
            const isConfirmingDelete = confirmDeleteId === entry.id;
            const nextDefault = entry.isDefault
              ? pickPredictedDefaultAfterDelete(sortedAddresses, entry.id)
              : null;

            return (
              <li
                key={entry.id}
                data-testid="saved-address-card"
                className={`rounded-xl border p-4 min-w-0 transition-colors ${
                  entry.isDefault
                    ? 'border-[#5C5140]/50 bg-[#FAF4E8]/55'
                    : 'border-[#E8E1D3] bg-white'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 mb-1.5">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-xs font-semibold [overflow-wrap:anywhere]">
                    {label}
                  </span>
                  {entry.isDefault && (
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full border border-[#C6DEC8] bg-[#EEF5EE] text-[#2F5233] font-inter text-xs font-medium">
                      Default
                    </span>
                  )}
                </div>

                <div className="font-inter text-sm text-[#3A332B] space-y-0.5 min-w-0 [overflow-wrap:anywhere]">
                  <p className="font-semibold">{entry.shippingAddress.recipientName}</p>
                  <p className="text-[#5C5140]">{lines.streetLine}</p>
                  {lines.line2 && <p className="text-[#5C5140]">{lines.line2}</p>}
                  <p className="text-[#5C5140]">{lines.localityLine}</p>
                  <p className="text-[#5C5140]">{entry.shippingAddress.country || 'India'}</p>
                  <p className="text-[#3A332B] text-xs pt-0.5">
                    Phone: <span className="font-medium">+91 {entry.shippingAddress.phone}</span>
                  </p>
                </div>

                {isConfirmingDelete ? (
                  <div
                    role="alert"
                    data-testid="delete-address-confirmation"
                    className="mt-3 rounded-lg border border-[#E8BEB7] bg-[#FCECE9] p-3 space-y-2.5"
                  >
                    <p className="font-inter text-xs sm:text-sm text-[#9A3424] leading-relaxed">
                      Remove this <strong>{label}</strong> address for{' '}
                      <strong>{entry.shippingAddress.recipientName}</strong>?
                      {entry.isDefault && nextDefault && (
                        <>
                          {' '}
                          Because this is your default address,{' '}
                          <strong>
                            {formatAddressLabel(nextDefault)} ({nextDefault.shippingAddress.flat},{' '}
                            {nextDefault.shippingAddress.building})
                          </strong>{' '}
                          will automatically become your new default.
                        </>
                      )}
                      {entry.isDefault && !nextDefault && (
                        <> This is your last saved address, so your address book will be empty.</>
                      )}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={deletingId === entry.id}
                        onClick={() => void handleConfirmDelete(entry)}
                        className="inline-flex items-center px-3.5 py-1.5 rounded-lg bg-[#9A3424] text-white font-inter text-xs font-medium hover:opacity-90 cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9A3424]"
                      >
                        {deletingId === entry.id ? 'Removing...' : 'Confirm delete'}
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === entry.id}
                        onClick={() => {
                          setConfirmDeleteId(null);
                          setTimeout(() => {
                            rowDeleteButtonRefs.current.get(entry.id)?.focus();
                          }, 0);
                        }}
                        className="inline-flex items-center px-3.5 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-xs font-medium hover:bg-[#FAF4E8] cursor-pointer disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 pt-2.5 border-t border-[#E8E1D3] flex flex-wrap items-center gap-2">
                    <button
                      ref={(el) => {
                        if (el) rowEditButtonRefs.current.set(entry.id, el);
                        else rowEditButtonRefs.current.delete(entry.id);
                      }}
                      type="button"
                      disabled={anyRowBusy}
                      onClick={() => openEditEditor(entry)}
                      className="inline-flex items-center px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] font-inter text-xs font-medium hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
                    >
                      Edit
                    </button>

                    {!entry.isDefault && (
                      <button
                        type="button"
                        disabled={anyRowBusy}
                        onClick={() => void handleMakeDefault(entry)}
                        className="inline-flex items-center px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] font-inter text-xs font-medium hover:bg-[#EFE5D3] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
                      >
                        {pendingDefaultId === entry.id ? 'Updating...' : 'Make default'}
                      </button>
                    )}

                    <button
                      ref={(el) => {
                        if (el) rowDeleteButtonRefs.current.set(entry.id, el);
                        else rowDeleteButtonRefs.current.delete(entry.id);
                      }}
                      type="button"
                      disabled={anyRowBusy}
                      onClick={() => {
                        setListError('');
                        setSuccessNotice('');
                        setConfirmDeleteId(entry.id);
                      }}
                      className="inline-flex items-center px-3 py-1.5 rounded-lg border border-[#E8BEB7] bg-white text-[#9A3424] font-inter text-xs font-medium hover:bg-[#FCECE9] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#9A3424]"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
