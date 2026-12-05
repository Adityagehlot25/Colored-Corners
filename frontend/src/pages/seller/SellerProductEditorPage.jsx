import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  classifySellerApiError,
  createSellerProduct,
  discardSellerProductImage,
  fetchSellerInventory,
  fetchSellerProductById,
  updateProductById,
} from '../../utils/sellerApi';
import {
  DETAIL_FACET_FIELDS,
  EDITOR_MODES,
  buildCreateProductPayload,
  buildUpdateProductPayload,
  computeEditorVariantSummary,
  computeRemovedVariantIds,
  createDraftSubmissionSnapshot,
  findMatchingPersistedProductForDraft,
  hydrateEditorStateFromProduct,
  validateEditorForm,
} from '../../utils/productEditor';
import { collectUnattachedUploadedIds } from '../../utils/galleryQueue';
import ProductBasicInfoSection from '../../components/seller/ProductBasicInfoSection';
import ProductImageManager from '../../components/seller/ProductImageManager';
import ProductVariantsSection from '../../components/seller/ProductVariantsSection';
import ProductAdditionalDetailsSection from '../../components/seller/ProductAdditionalDetailsSection';
import ProductCardPreview from '../../components/seller/ProductCardPreview';
import UnsavedChangesDialog from '../../components/seller/UnsavedChangesDialog';
import { ProductStatusBadge } from '../../components/seller/StatusBadge';

function createBlankEditorState() {
  return {
    name: '',
    category: '',
    desc: '',
    mode: EDITOR_MODES.SIMPLE,
    simple: {
      id: null,
      price: '',
      stock: '0',
      skuInput: '',
      existingSku: null,
      isActive: true,
    },
    colors: [],
    sizes: [],
    configurableRows: [],
    details: {
      material: '',
      dimensions: '',
      careInstructions: '',
      countryOfOrigin: '',
    },
    galleryItems: [],
    removedAttachedItems: [],
    legacyUrls: [],
    legacyGalleryAction: 'none',
    confirmLegacyReplace: false,
    confirmVariantRemovals: false,
  };
}

export default function SellerProductEditorPage() {
  const { id } = useParams();
  return <SellerProductEditorInner key={id || 'new'} id={id} />;
}

function SellerProductEditorInner({ id }) {
  const isEditMode = Boolean(id);
  const navigate = useNavigate();
  const {
    upsertInventoryProduct,
    refreshInventory,
    getAuthEpoch,
    isWorkspaceSessionCurrent,
    handleSessionFailure,
    registerNavigationGuard,
  } = useOutletContext();

  const [loadStatus, setLoadStatus] = useState(() => (isEditMode ? 'loading' : 'ready'));
  const [loadError, setLoadError] = useState('');
  const [initialProduct, setInitialProduct] = useState(null);
  const [formState, setFormState] = useState(() => createBlankEditorState());

  const [hasEdits, setHasEdits] = useState(false);
  const [validationResult, setValidationResult] = useState({
    fieldErrors: {},
    variantErrors: {},
    summaryErrors: [],
  });
  const [saveError, setSaveError] = useState({ kind: '', message: '' });
  const [isSaving, setIsSaving] = useState(false);
  const [savingIntent, setSavingIntent] = useState('save');
  const [uncertainOutcome, setUncertainOutcome] = useState(false);
  const [reconcileState, setReconcileState] = useState({
    status: 'idle',
    matchedProduct: null,
    message: '',
    checkedCount: 0,
    confirmNoMatchResume: false,
  });
  const [showConflictReloadConfirm, setShowConflictReloadConfirm] = useState(false);

  const [pendingLeaveTarget, setPendingLeaveTarget] = useState(null);
  const [isCleaningUpLeave, setIsCleaningUpLeave] = useState(false);

  const isMountedRef = useRef(true);
  const submitLockRef = useRef(false);
  const saveGenRef = useRef(0);
  const loadGenRef = useRef(0);
  const allowImmediateLeaveRef = useRef(false);
  const formStateRef = useRef(formState);
  const uncertainOutcomeRef = useRef(uncertainOutcome);
  const saveErrorKindRef = useRef(saveError.kind);
  const pendingCreationSnapshotRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    const saveGen = saveGenRef;
    const loadGen = loadGenRef;
    return () => {
      isMountedRef.current = false;
      saveGen.current += 1;
      loadGen.current += 1;
    };
  }, []);

  useEffect(() => {
    formStateRef.current = formState;
  }, [formState]);

  useEffect(() => {
    uncertainOutcomeRef.current = uncertainOutcome;
  }, [uncertainOutcome]);

  useEffect(() => {
    saveErrorKindRef.current = saveError.kind;
  }, [saveError.kind]);

  const loadProduct = useCallback(
    async ({ signal, discardUnattachedAfterConfirm = false } = {}) => {
      if (!id) return;
      const token = localStorage.getItem('token');
      if (!token) {
        handleSessionFailure({ response: { status: 401 } }, 'Authentication required.', token);
        return;
      }

      const shouldDiscardConfirmedUnattached =
        Boolean(discardUnattachedAfterConfirm) &&
        !uncertainOutcomeRef.current &&
        saveErrorKindRef.current === 'stale_conflict';
      const unattachedCandidateIds = shouldDiscardConfirmedUnattached
        ? collectUnattachedUploadedIds(formStateRef.current.galleryItems)
        : [];

      const reqGen = ++loadGenRef.current;
      const loadEpoch = getAuthEpoch ? getAuthEpoch() : null;
      setLoadStatus('loading');
      setLoadError('');
      setSaveError({ kind: '', message: '' });
      setUncertainOutcome(false);
      setReconcileState({
        status: 'idle',
        matchedProduct: null,
        message: '',
        checkedCount: 0,
        confirmNoMatchResume: false,
      });
      setShowConflictReloadConfirm(false);

      try {
        const product = await fetchSellerProductById({ token, productId: id, signal });
        const sessionStillCurrent = isWorkspaceSessionCurrent
          ? isWorkspaceSessionCurrent({ authEpoch: loadEpoch, token })
          : token === localStorage.getItem('token');
        if (!isMountedRef.current || reqGen !== loadGenRef.current || !sessionStillCurrent) {
          return;
        }

        if (product.inventoryMode === 'LEGACY') {
          setInitialProduct(product);
          setLoadStatus('legacy');
          return;
        }

        setInitialProduct(product);
        setFormState(hydrateEditorStateFromProduct(product));
        setHasEdits(false);
        setValidationResult({ fieldErrors: {}, variantErrors: {}, summaryErrors: [] });
        setLoadStatus('ready');

        if (unattachedCandidateIds.length > 0) {
          const attachedOnServerIds = new Set(
            (Array.isArray(product.images) ? product.images : [])
              .map((img) => img?.id)
              .filter(Boolean)
          );
          const confirmedUnattachedIds = unattachedCandidateIds.filter(
            (assetId) => assetId && !attachedOnServerIds.has(assetId)
          );
          if (confirmedUnattachedIds.length > 0) {
            void (async () => {
              for (const imageId of confirmedUnattachedIds) {
                const currentToken = localStorage.getItem('token');
                const stillValid = isWorkspaceSessionCurrent
                  ? isWorkspaceSessionCurrent({ authEpoch: loadEpoch, token: currentToken })
                  : Boolean(currentToken);
                if (!stillValid) break;
                try {
                  await discardSellerProductImage({ token: currentToken, imageId });
                } catch {
                  // Best-effort cleanup; backend ownership & media:cleanup handle rejections/leftovers
                }
              }
            })();
          }
        }
      } catch (err) {
        const preliminary = classifySellerApiError(err, 'Failed to load product.');
        if (
          !isMountedRef.current ||
          preliminary.kind === 'canceled' ||
          reqGen !== loadGenRef.current ||
          (loadEpoch !== null && getAuthEpoch && getAuthEpoch() !== loadEpoch) ||
          token !== localStorage.getItem('token')
        ) {
          return;
        }
        const { handled, classified } = handleSessionFailure(err, 'Failed to load product.', token);
        if (handled) return;
        setLoadStatus('error');
        setLoadError(classified.message);
      }
    },
    [getAuthEpoch, handleSessionFailure, id, isWorkspaceSessionCurrent]
  );

  useEffect(() => {
    if (!isEditMode) {
      return undefined;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      loadProduct({ signal: controller.signal });
    }, 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isEditMode, loadProduct]);

  const unattachedUploadIds = useMemo(
    () => collectUnattachedUploadedIds(formState.galleryItems),
    [formState.galleryItems]
  );

  const isDirty = (hasEdits || unattachedUploadIds.length > 0) && loadStatus === 'ready';

  useEffect(() => {
    if (!isDirty && !isSaving) return;
    const handleBeforeUnload = (e) => {
      if (allowImmediateLeaveRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty, isSaving]);

  const performDiscardAndNavigate = useCallback(
    async (targetPath) => {
      if (submitLockRef.current || isSaving || uncertainOutcomeRef.current) return;
      const idsToDiscard = collectUnattachedUploadedIds(formStateRef.current.galleryItems);
      const token = localStorage.getItem('token');

      if (idsToDiscard.length > 0 && token) {
        setIsCleaningUpLeave(true);
        for (const imageId of idsToDiscard) {
          try {
            await discardSellerProductImage({ token, imageId });
          } catch {
            // Best-effort cleanup; backend maintenance handles leftover READY assets
          }
        }
        if (!isMountedRef.current) return;
        setIsCleaningUpLeave(false);
      }

      allowImmediateLeaveRef.current = true;
      setPendingLeaveTarget(null);
      if (targetPath === '/signin') {
        localStorage.removeItem('token');
        window.location.href = '/signin';
        return;
      }
      navigate(targetPath);
    },
    [isSaving, navigate]
  );

  const navigateWithoutDiscardingUploads = useCallback(
    (targetPath) => {
      const epoch = getAuthEpoch ? getAuthEpoch() : null;
      const token = localStorage.getItem('token');
      allowImmediateLeaveRef.current = true;
      setPendingLeaveTarget(null);
      refreshInventory?.({ expectedEpoch: epoch, expectedToken: token });
      navigate(targetPath);
    },
    [getAuthEpoch, navigate, refreshInventory]
  );

  const attemptNavigate = useCallback(
    (targetPath) => {
      if (submitLockRef.current || isSaving || isCleaningUpLeave) {
        toast('Save in progress — please wait before leaving this page.');
        return true;
      }
      if (uncertainOutcome) {
        return false;
      }
      if (isDirty && !allowImmediateLeaveRef.current) {
        setPendingLeaveTarget(targetPath);
        return true;
      }
      return false;
    },
    [isCleaningUpLeave, isDirty, isSaving, uncertainOutcome]
  );

  useEffect(() => {
    if (!registerNavigationGuard) return;
    return registerNavigationGuard((targetPath) => attemptNavigate(targetPath));
  }, [attemptNavigate, registerNavigationGuard]);

  const handleBackOrCancel = () => {
    if (submitLockRef.current || isSaving || isCleaningUpLeave) {
      toast('Save in progress — please wait before leaving this page.');
      return;
    }
    if (uncertainOutcome) {
      navigateWithoutDiscardingUploads('/seller/products');
      return;
    }
    if (!attemptNavigate('/seller/products')) {
      navigate('/seller/products');
    }
  };

  const patchFormState = useCallback((updater) => {
    setHasEdits(true);
    setSaveError({ kind: '', message: '' });
    setShowConflictReloadConfirm(false);
    setFormState((prev) => (typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }));
  }, []);

  const handleReconcileCreation = async () => {
    if (isEditMode || !uncertainOutcome || reconcileState.status === 'checking') return;
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } }, 'Authentication required.', token);
      return;
    }

    const reqEpoch = getAuthEpoch ? getAuthEpoch() : null;
    const reqGen = ++loadGenRef.current;

    setReconcileState({
      status: 'checking',
      matchedProduct: null,
      message: '',
      checkedCount: 0,
      confirmNoMatchResume: false,
    });

    try {
      const freshInventory = await fetchSellerInventory({ token });
      const sessionStillCurrent = isWorkspaceSessionCurrent
        ? isWorkspaceSessionCurrent({ authEpoch: reqEpoch, token })
        : token === localStorage.getItem('token');
      if (!isMountedRef.current || reqGen !== loadGenRef.current || !sessionStillCurrent) {
        return;
      }

      const match = findMatchingPersistedProductForDraft(
        freshInventory,
        pendingCreationSnapshotRef.current
      );

      if (match?.product) {
        upsertInventoryProduct?.(match.product, { expectedEpoch: reqEpoch, expectedToken: token });
        setReconcileState({
          status: 'matched',
          matchedProduct: match.product,
          checkedCount: freshInventory.length,
          confirmNoMatchResume: false,
          message: `Found saved draft "${match.product.name}" (${match.product.sku}) in your inventory. Open it to continue without creating a duplicate.`,
        });
      } else {
        refreshInventory?.({ expectedEpoch: reqEpoch, expectedToken: token });
        setReconcileState({
          status: 'not_found',
          matchedProduct: null,
          checkedCount: freshInventory.length,
          confirmNoMatchResume: false,
          message: `Checked ${freshInventory.length} product${freshInventory.length === 1 ? '' : 's'} in My Products: no matching draft was found yet. Note: creation requests do not use server-side idempotency keys, so confirm below before retrying.`,
        });
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        reqGen !== loadGenRef.current ||
        (reqEpoch !== null && getAuthEpoch && getAuthEpoch() !== reqEpoch)
      ) {
        return;
      }
      const { handled, classified } = handleSessionFailure(
        err,
        'Could not check your saved inventory right now.',
        token
      );
      if (handled) return;
      setReconcileState({
        status: 'error',
        matchedProduct: null,
        checkedCount: 0,
        confirmNoMatchResume: false,
        message: classified.message,
      });
    }
  };

  const summary = useMemo(
    () =>
      computeEditorVariantSummary({
        mode: formState.mode,
        simple: formState.simple,
        configurableRows: formState.configurableRows,
      }),
    [formState.mode, formState.simple, formState.configurableRows]
  );

  const removedVariantCount = useMemo(
    () => (isEditMode && initialProduct ? computeRemovedVariantIds(initialProduct, formState).length : 0),
    [isEditMode, initialProduct, formState]
  );

  const preservedUnknownFacetKeys = useMemo(() => {
    const raw = initialProduct?.facets;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const known = new Set(DETAIL_FACET_FIELDS.map((f) => f.key));
    return Object.keys(raw).filter((k) => !known.has(k));
  }, [initialProduct]);

  const coverPreviewUrl = useMemo(() => {
    const firstItem = formState.galleryItems[0];
    if (firstItem) {
      return firstItem.previewUrl || firstItem.secureUrl || '';
    }
    if (formState.legacyGalleryAction === 'keep' && formState.legacyUrls.length > 0) {
      return formState.legacyUrls[0];
    }
    return '';
  }, [formState.galleryItems, formState.legacyGalleryAction, formState.legacyUrls]);

  const executeSave = async ({ targetStatus = null, intent = 'save' } = {}) => {
    if (submitLockRef.current || isSaving || uncertainOutcome || isCleaningUpLeave) return;

    const validation = validateEditorForm({
      isEditMode,
      initialProduct,
      state: formState,
      intent,
    });
    setValidationResult(validation);

    if (!validation.ok) {
      setSaveError({
        kind: 'validation',
        message: validation.summaryErrors[0] || 'Please review the highlighted fields before saving.',
      });
      toast.error(validation.summaryErrors[0] || 'Please fix the highlighted errors.');
      return;
    }

    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } }, 'Authentication required.', token);
      return;
    }

    const saveGen = ++saveGenRef.current;
    const saveEpoch = getAuthEpoch ? getAuthEpoch() : null;
    submitLockRef.current = true;
    setIsSaving(true);
    setSavingIntent(intent);
    setSaveError({ kind: '', message: '' });
    setShowConflictReloadConfirm(false);

    try {
      let savedProduct;
      if (isEditMode) {
        savedProduct = await updateProductById({
          token,
          productId: id,
          payload: buildUpdateProductPayload({ initialProduct, state: formState, targetStatus }),
        });
      } else {
        const createPayload = buildCreateProductPayload(formState);
        pendingCreationSnapshotRef.current = createDraftSubmissionSnapshot({
          payload: createPayload,
          submittedAtMs: Date.now(),
        });
        savedProduct = await createSellerProduct({
          token,
          payload: createPayload,
        });
      }

      const sessionStillCurrent = isWorkspaceSessionCurrent
        ? isWorkspaceSessionCurrent({ authEpoch: saveEpoch, token })
        : token === localStorage.getItem('token');

      if (!isMountedRef.current || saveGen !== saveGenRef.current || !sessionStillCurrent) {
        return;
      }

      pendingCreationSnapshotRef.current = null;
      upsertInventoryProduct?.(savedProduct, { expectedEpoch: saveEpoch, expectedToken: token });
      refreshInventory?.({ expectedEpoch: saveEpoch, expectedToken: token });

      if (isEditMode && (intent === 'publish' || intent === 'unpublish')) {
        setInitialProduct(savedProduct);
        setFormState(hydrateEditorStateFromProduct(savedProduct));
        setHasEdits(false);
        setValidationResult({ fieldErrors: {}, variantErrors: {}, summaryErrors: [] });
        toast.success(
          intent === 'publish'
            ? 'Product published to the storefront!'
            : 'Product moved back to Draft.'
        );
      } else {
        allowImmediateLeaveRef.current = true;
        toast.success(isEditMode ? 'Product updated!' : 'Draft product created!');
        navigate('/seller/products');
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        saveGen !== saveGenRef.current ||
        (saveEpoch !== null && getAuthEpoch && getAuthEpoch() !== saveEpoch)
      ) {
        return;
      }
      const { handled, classified } = handleSessionFailure(
        err,
        isEditMode ? 'Failed to save changes.' : 'Failed to create product.',
        token
      );
      if (handled) {
        toast.error(classified.message);
        return;
      }

      if (classified.kind === 'uncertain' || classified.kind === 'server' || classified.committed) {
        setUncertainOutcome(true);
        setReconcileState({
          status: 'idle',
          matchedProduct: null,
          message: '',
          checkedCount: 0,
          confirmNoMatchResume: false,
        });
      }
      setSaveError({ kind: classified.kind, message: classified.message });
      toast.error(classified.message);
    } finally {
      if (isMountedRef.current && saveGen === saveGenRef.current) {
        submitLockRef.current = false;
        setIsSaving(false);
        setSavingIntent('save');
      }
    }
  };

  const handleSave = (e) => {
    e.preventDefault();
    void executeSave({ intent: 'save' });
  };

  if (loadStatus === 'loading') {
    return (
      <div className="rounded-2xl border border-[#E8E1D3] bg-white p-12 text-center">
        <div
          className="w-7 h-7 border-2 border-[#DBD0BC] border-t-[#5C5140] rounded-full animate-spin mx-auto mb-3"
          aria-hidden="true"
        />
        <p className="font-inter text-sm text-[#5C5140]">Loading product details...</p>
      </div>
    );
  }

  if (loadStatus === 'error') {
    return (
      <div role="alert" className="rounded-2xl border border-[#E8BEB7] bg-white p-10 text-center space-y-4">
        <h1 className="font-instrument text-4xl text-[#3A332B]">Unable to Load Product</h1>
        <p className="font-inter text-sm text-[#5C5140] max-w-md mx-auto">
          {loadError || 'This product could not be retrieved.'}
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => loadProduct()}
            className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] cursor-pointer"
          >
            Retry
          </button>
          <Link
            to="/seller/products"
            className="px-5 py-2.5 rounded-[10px] border border-[#DBD0BC] text-[#3A332B] font-inter text-sm font-medium hover:bg-[#DBD0BC]/30"
          >
            Back to My Products
          </Link>
        </div>
      </div>
    );
  }

  if (loadStatus === 'legacy' && initialProduct) {
    return (
      <div className="rounded-2xl border border-[#DBD0BC] bg-white p-10 text-center space-y-4">
        <h1 className="font-instrument text-4xl text-[#3A332B]">Legacy Product Listing</h1>
        <p className="font-inter text-sm text-[#5C5140] max-w-lg mx-auto leading-relaxed">
          <strong>{initialProduct.name}</strong> uses the legacy single-listing inventory mode and is not automatically converted to variant-managed mode. Use the Legacy Edit action on My Products to update it safely.
        </p>
        <Link
          to="/seller/products"
          className="inline-block px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B]"
        >
          Back to My Products
        </Link>
      </div>
    );
  }

  const hasActiveUploads = formState.galleryItems.some(
    (item) => item.status === 'queued' || item.status === 'uploading' || item.status === 'removing'
  );
  const isFormDisabled = isSaving || uncertainOutcome || isCleaningUpLeave;

  return (
    <div className="space-y-6">
      {/* Breadcrumb & Header */}
      <div className="space-y-2 pb-4 border-b border-[#E8E1D3]">
        <button
          type="button"
          onClick={handleBackOrCancel}
          disabled={isSaving || isCleaningUpLeave}
          className="inline-flex items-center gap-1.5 font-inter text-xs font-medium text-[#5C5140] hover:text-[#3A332B] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span aria-hidden="true">←</span> Back to My Products
        </button>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-instrument text-4xl sm:text-5xl text-[#3A332B] leading-tight">
              {isEditMode ? 'Edit Product' : 'New Product'}
            </h1>
            <p className="font-inter text-sm text-[#5C5140] mt-1">
              {isEditMode
                ? `Editing ${initialProduct?.status === 'DRAFT' ? 'private draft' : 'published listing'} (${initialProduct?.sku || 'Product'}).`
                : 'Create a new draft product with cloud photography and variant pricing.'}
            </p>
          </div>

          <ProductStatusBadge status={isEditMode ? initialProduct?.status || 'DRAFT' : 'DRAFT'} />
        </div>
      </div>

      {/* Main Single-Page 2-Column Layout */}
      <form onSubmit={handleSave} noValidate className="flex flex-col lg:flex-row items-start gap-6">
        {/* Left Main Form Column */}
        <div className="flex-1 min-w-0 w-full space-y-6">
          <ProductBasicInfoSection
            name={formState.name}
            category={formState.category}
            desc={formState.desc}
            fieldErrors={validationResult.fieldErrors}
            isDisabled={isFormDisabled}
            onChangeName={(name) => patchFormState({ name })}
            onChangeCategory={(category) => patchFormState({ category })}
            onChangeDesc={(desc) => patchFormState({ desc })}
          />

          <ProductImageManager
            galleryItems={formState.galleryItems}
            setGalleryItems={(updater) => {
              setSaveError({ kind: '', message: '' });
              setFormState((prev) => ({
                ...prev,
                galleryItems: typeof updater === 'function' ? updater(prev.galleryItems) : updater,
              }));
            }}
            removedAttachedItems={formState.removedAttachedItems}
            setRemovedAttachedItems={(updater) =>
              patchFormState((prev) => ({
                ...prev,
                removedAttachedItems:
                  typeof updater === 'function' ? updater(prev.removedAttachedItems) : updater,
              }))
            }
            legacyUrls={formState.legacyUrls}
            legacyGalleryAction={formState.legacyGalleryAction}
            setLegacyGalleryAction={(action) =>
              patchFormState({
                legacyGalleryAction: action,
                confirmLegacyReplace: false,
              })
            }
            confirmLegacyReplace={formState.confirmLegacyReplace}
            onToggleConfirmLegacyReplace={(checked) =>
              patchFormState({ confirmLegacyReplace: checked })
            }
            legacyReplaceError={validationResult.fieldErrors.confirmLegacyReplace}
            galleryError={validationResult.fieldErrors.gallery}
            isDisabled={isFormDisabled}
            getAuthEpoch={getAuthEpoch}
            isWorkspaceSessionCurrent={isWorkspaceSessionCurrent}
            onSessionFailure={handleSessionFailure}
            onAfterGalleryChange={() => setHasEdits(true)}
          />

          <ProductVariantsSection
            isEditMode={isEditMode}
            mode={formState.mode}
            simple={formState.simple}
            colors={formState.colors}
            sizes={formState.sizes}
            configurableRows={formState.configurableRows}
            removedVariantCount={removedVariantCount}
            confirmVariantRemovals={formState.confirmVariantRemovals}
            persistedVariants={initialProduct?.variants || []}
            fieldErrors={validationResult.fieldErrors}
            variantErrors={validationResult.variantErrors}
            isDisabled={isFormDisabled}
            onSwitchMode={(nextMode) =>
              patchFormState((prev) => ({
                ...prev,
                mode: nextMode,
                confirmVariantRemovals: false,
              }))
            }
            onChangeSimple={(nextSimple) => patchFormState({ simple: nextSimple })}
            onChangeConfigurable={({ colors, sizes, rows }) =>
              patchFormState({
                colors,
                sizes,
                configurableRows: rows,
                confirmVariantRemovals: false,
              })
            }
            onToggleConfirmRemovals={(checked) =>
              patchFormState({ confirmVariantRemovals: checked })
            }
          />

          <ProductAdditionalDetailsSection
            details={formState.details}
            fieldErrors={validationResult.fieldErrors}
            preservedUnknownFacetKeys={preservedUnknownFacetKeys}
            isDisabled={isFormDisabled}
            onChangeDetail={(key, value) =>
              patchFormState((prev) => ({
                ...prev,
                details: { ...prev.details, [key]: value },
              }))
            }
          />
        </div>

        {/* Right Sticky Secondary Column: 5. Product Status & Live Preview */}
        <aside
          aria-label="Product status and live preview"
          className="w-full lg:w-[340px] lg:shrink-0 lg:sticky lg:top-6 space-y-5"
        >
          {/* Status & Save Card */}
          <section
            aria-labelledby="section-status-save-title"
            className="rounded-2xl border border-[#E8E1D3] bg-white p-5 space-y-4 shadow-2xs"
          >
            <div className="border-b border-[#E8E1D3] pb-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 id="section-status-save-title" className="font-instrument text-2xl text-[#3A332B]">
                  5. Status & Save
                </h2>
                <ProductStatusBadge status={isEditMode ? initialProduct?.status || 'DRAFT' : 'DRAFT'} />
              </div>
              <p className="font-inter text-xs text-[#5C5140]/85 leading-relaxed">
                {!isEditMode
                  ? 'New products are always saved as private Drafts first. Once complete (description, saved photo, and available stock), you can publish from Edit.'
                  : initialProduct?.status === 'DRAFT'
                    ? 'Drafts are private. Publishing requires a description, at least 1 saved photograph, and at least 1 enabled variant with available stock.'
                    : 'Published listings automatically move to Out of Stock when enabled physical stock reaches 0, and return to Active when restocked.'}
              </p>
              {isEditMode && Number(initialProduct?.reservedStock || 0) > 0 && (
                <p className="font-inter text-[11px] text-[#7D4E1D] bg-[#FAF4E8] border border-[#E8E1D3] rounded-lg px-2.5 py-1.5">
                  Physical stock: <strong>{initialProduct?.physicalStock ?? initialProduct?.pStock ?? 0}</strong> · Active checkout holds:{' '}
                  <strong>{initialProduct?.reservedStock}</strong> · Available:{' '}
                  <strong>{initialProduct?.availableStock ?? 0}</strong>
                </p>
              )}
            </div>

            {saveError.message && (
              <div
                role="alert"
                className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] p-3 text-xs font-inter text-[#9A3424] space-y-2.5"
              >
                <p className="font-medium leading-relaxed">{saveError.message}</p>

                {saveError.kind === 'stale_conflict' && isEditMode && (
                  <div className="space-y-2">
                    {!showConflictReloadConfirm ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (isDirty) {
                            setShowConflictReloadConfirm(true);
                          } else {
                            loadProduct();
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg border border-[#9A3424]/40 bg-white text-[#9A3424] font-semibold hover:bg-[#FCECE9]/60 cursor-pointer"
                      >
                        Reload Latest Product
                      </button>
                    ) : (
                      <div className="rounded-lg border border-[#9A3424]/30 bg-white p-2.5 space-y-2 text-[#3A332B]">
                        <p className="text-[11px] leading-relaxed">
                          Reloading the latest saved product will discard your unsaved edits on this page (any newly uploaded unattached images will be cleaned up). Continue?
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => loadProduct({ discardUnattachedAfterConfirm: true })}
                            className="px-2.5 py-1 rounded-md bg-[#9A3424] text-white font-semibold hover:opacity-90 cursor-pointer"
                          >
                            Discard Edits & Reload
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowConflictReloadConfirm(false)}
                            className="px-2.5 py-1 rounded-md border border-[#DBD0BC] bg-white text-[#3A332B] hover:bg-[#FAF4E8] cursor-pointer"
                          >
                            Keep Editing
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {uncertainOutcome && (
                  <div className="space-y-2.5 pt-0.5">
                    <p className="text-[11px] text-[#3A332B] leading-relaxed">
                      Submission is locked to prevent duplicate writes until you reconcile against persisted backend state. Any uploaded images remain preserved.
                    </p>

                    {isEditMode ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => loadProduct()}
                          className="px-3 py-1.5 rounded-lg border border-[#9A3424]/40 bg-white text-[#9A3424] font-semibold hover:bg-[#FCECE9]/60 cursor-pointer"
                        >
                          Reload Authoritative Product
                        </button>
                        <button
                          type="button"
                          onClick={() => navigateWithoutDiscardingUploads('/seller/products')}
                          className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] font-semibold hover:bg-[#FAF4E8] cursor-pointer"
                        >
                          Check My Products
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={reconcileState.status === 'checking'}
                            onClick={handleReconcileCreation}
                            className="px-3 py-1.5 rounded-lg border border-[#9A3424]/40 bg-white text-[#9A3424] font-semibold hover:bg-[#FCECE9]/60 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                          >
                            {reconcileState.status === 'checking'
                              ? 'Checking Saved Inventory...'
                              : 'Reconcile Against Saved Inventory'}
                          </button>
                          <button
                            type="button"
                            onClick={() => navigateWithoutDiscardingUploads('/seller/products')}
                            className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-[#3A332B] font-semibold hover:bg-[#FAF4E8] cursor-pointer"
                          >
                            Check My Products
                          </button>
                        </div>

                        {reconcileState.status === 'matched' && reconcileState.matchedProduct && (
                          <div className="rounded-lg border border-[#C2D4B8] bg-[#E8EFE3]/80 p-2.5 space-y-2 text-[#2F5233]">
                            <p className="text-[11px] font-medium leading-relaxed">
                              {reconcileState.message}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  navigateWithoutDiscardingUploads(
                                    `/seller/products/${reconcileState.matchedProduct.id}/edit`
                                  )
                                }
                                className="px-2.5 py-1 rounded-md bg-[#2F5233] text-white font-semibold hover:opacity-90 cursor-pointer"
                              >
                                Edit Saved Draft
                              </button>
                              <button
                                type="button"
                                onClick={() => navigateWithoutDiscardingUploads('/seller/products')}
                                className="px-2.5 py-1 rounded-md border border-[#C2D4B8] bg-white text-[#2F5233] font-medium hover:bg-[#FAF4E8] cursor-pointer"
                              >
                                Open My Products
                              </button>
                            </div>
                          </div>
                        )}

                        {reconcileState.status === 'not_found' && (
                          <div className="rounded-lg border border-[#DBD0BC] bg-white p-2.5 space-y-2 text-[#3A332B]">
                            <p className="text-[11px] leading-relaxed">
                              {reconcileState.message}
                            </p>
                            <label className="inline-flex items-start gap-2 text-[11px] text-[#3A332B] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={reconcileState.confirmNoMatchResume}
                                onChange={(e) =>
                                  setReconcileState((prev) => ({
                                    ...prev,
                                    confirmNoMatchResume: e.target.checked,
                                  }))
                                }
                                className="mt-0.5 accent-[#5C5140]"
                              />
                              <span>
                                I verified My Products and confirm this draft was not created yet.
                              </span>
                            </label>
                            <button
                              type="button"
                              disabled={!reconcileState.confirmNoMatchResume}
                              onClick={() => {
                                setUncertainOutcome(false);
                                setSaveError({ kind: '', message: '' });
                                setReconcileState({
                                  status: 'idle',
                                  matchedProduct: null,
                                  message: '',
                                  checkedCount: 0,
                                  confirmNoMatchResume: false,
                                });
                              }}
                              className="px-2.5 py-1 rounded-md border border-[#DBD0BC] bg-[#FAF4E8] text-[#3A332B] font-semibold hover:bg-[#DBD0BC]/50 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              Resume Editing Draft
                            </button>
                          </div>
                        )}

                        {reconcileState.status === 'error' && reconcileState.message && (
                          <p className="text-[11px] text-[#9A3424] font-medium">
                            {reconcileState.message}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2.5">
              <button
                type="submit"
                disabled={isSaving || hasActiveUploads || uncertainOutcome || isCleaningUpLeave}
                className="w-full px-4 py-3 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-semibold hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
              >
                {isSaving && savingIntent === 'save'
                  ? isEditMode
                    ? 'Saving Changes...'
                    : 'Saving Draft...'
                  : uncertainOutcome
                    ? 'Submission Locked — Verify Status Above'
                    : hasActiveUploads
                      ? 'Waiting for Uploads...'
                      : isEditMode
                        ? initialProduct?.status === 'DRAFT'
                          ? 'Save Draft Changes'
                          : 'Save Changes'
                        : 'Save Draft'}
              </button>

              {isEditMode && initialProduct?.status === 'DRAFT' && (
                <button
                  type="button"
                  onClick={() => executeSave({ targetStatus: 'ACTIVE', intent: 'publish' })}
                  disabled={isSaving || hasActiveUploads || uncertainOutcome || isCleaningUpLeave}
                  className="w-full px-4 py-2.5 rounded-[10px] border border-[#C2D4B8] bg-[#E8EFE3] text-[#2F5233] font-inter text-sm font-semibold hover:bg-[#DAE6D3] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isSaving && savingIntent === 'publish' ? 'Publishing...' : 'Publish Listing'}
                </button>
              )}

              {isEditMode &&
                (initialProduct?.status === 'ACTIVE' || initialProduct?.status === 'OUT_OF_STOCK') && (
                  <button
                    type="button"
                    onClick={() => executeSave({ targetStatus: 'DRAFT', intent: 'unpublish' })}
                    disabled={isSaving || hasActiveUploads || uncertainOutcome || isCleaningUpLeave}
                    className="w-full px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-[#FAF4E8] text-[#5C5140] font-inter text-sm font-medium hover:bg-[#EFE6D6] hover:text-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    {isSaving && savingIntent === 'unpublish'
                      ? 'Unpublishing...'
                      : 'Unpublish to Draft'}
                  </button>
                )}

              <button
                type="button"
                onClick={handleBackOrCancel}
                disabled={isSaving || isCleaningUpLeave}
                className="w-full px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-transparent text-[#3A332B] font-inter text-sm font-medium hover:bg-[#DBD0BC]/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Cancel
              </button>
            </div>
          </section>

          {/* Live Product Card Preview */}
          <ProductCardPreview
            name={formState.name}
            category={formState.category}
            coverPreviewUrl={coverPreviewUrl}
            priceText={summary.priceRangeText}
            availableStock={summary.totalAvailableStock}
            allDisabled={summary.allDisabled}
          />
        </aside>
      </form>

      <UnsavedChangesDialog
        isOpen={Boolean(pendingLeaveTarget)}
        unattachedUploadCount={unattachedUploadIds.length}
        isCleaningUp={isCleaningUpLeave}
        onStay={() => setPendingLeaveTarget(null)}
        onLeave={() => performDiscardAndNavigate(pendingLeaveTarget || '/seller/products')}
      />
    </div>
  );
}
