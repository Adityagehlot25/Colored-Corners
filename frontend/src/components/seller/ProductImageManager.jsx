import { useCallback, useEffect, useRef, useState } from 'react';
import {
  classifySellerApiError,
  discardSellerProductImage,
  uploadSellerProductImage,
} from '../../utils/sellerApi';
import { MAX_IMAGES_PER_PRODUCT } from '../../utils/productEditor';
import {
  createBoundedUploadRunner,
  makeCoverGalleryItem,
  prepareFilesForGallery,
  removeOrStageGalleryItem,
  reorderGalleryItems,
} from '../../utils/galleryQueue';
import { buildOptimizedImageUrl } from '../../utils/mediaDelivery';

export default function ProductImageManager({
  galleryItems,
  setGalleryItems,
  removedAttachedItems = [],
  setRemovedAttachedItems,
  legacyUrls = [],
  legacyGalleryAction = 'none',
  setLegacyGalleryAction,
  galleryError = '',
  onSessionFailure,
  onAfterGalleryChange,
}) {
  const fileInputRef = useRef(null);
  const runnerRef = useRef(null);
  const controllersRef = useRef(new Map());
  const cancelledLocalIdsRef = useRef(new Set());
  const sessionGenRef = useRef(0);
  const galleryItemsRef = useRef(galleryItems);

  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [selectionErrors, setSelectionErrors] = useState([]);
  const [draggedIndex, setDraggedIndex] = useState(null);

  useEffect(() => {
    galleryItemsRef.current = galleryItems;
  }, [galleryItems]);

  const getRunner = useCallback(() => {
    if (runnerRef.current == null) {
      runnerRef.current = createBoundedUploadRunner({ maxConcurrent: 2 });
    }
    return runnerRef.current;
  }, []);

  useEffect(() => {
    const controllers = controllersRef.current;
    const runner = createBoundedUploadRunner({ maxConcurrent: 2 });
    runnerRef.current = runner;

    return () => {
      sessionGenRef.current += 1;
      runner.dispose();
      if (runnerRef.current === runner) {
        runnerRef.current = null;
      }
      for (const ctrl of controllers.values()) {
        ctrl.abort();
      }
      controllers.clear();
      for (const item of galleryItemsRef.current) {
        if (item.objectUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
          URL.revokeObjectURL(item.objectUrl);
        }
      }
    };
  }, []);

  const startUploadForItem = useCallback(
    (item) => {
      const gen = sessionGenRef.current;
      const token = localStorage.getItem('token');
      if (!token) {
        onSessionFailure?.({ response: { status: 401 } }, 'Authentication required.', token);
        return;
      }

      const abortController = new AbortController();
      controllersRef.current.set(item.localId, abortController);

      getRunner()
        .enqueue(async () => {
          if (gen !== sessionGenRef.current || cancelledLocalIdsRef.current.has(item.localId)) {
            return;
          }

          setGalleryItems((prev) =>
            prev.map((entry) =>
              entry.localId === item.localId
                ? { ...entry, status: 'uploading', progress: 0, errorMessage: '' }
                : entry
            )
          );

          const uploaded = await uploadSellerProductImage({
            token,
            file: item.file,
            signal: abortController.signal,
            onUploadProgress: (pct) => {
              if (gen !== sessionGenRef.current || cancelledLocalIdsRef.current.has(item.localId)) {
                return;
              }
              setGalleryItems((prev) =>
                prev.map((entry) =>
                  entry.localId === item.localId && entry.status === 'uploading'
                    ? { ...entry, progress: pct }
                    : entry
                )
              );
            },
          });

          if (gen !== sessionGenRef.current || cancelledLocalIdsRef.current.has(item.localId)) {
            // Item was removed or editor unmounted while upload completed; try best-effort discard
            if (uploaded?.id && token === localStorage.getItem('token')) {
              discardSellerProductImage({ token, imageId: uploaded.id }).catch(() => {});
            }
            return;
          }

          if (item.objectUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
            URL.revokeObjectURL(item.objectUrl);
          }

          setGalleryItems((prev) =>
            prev.map((entry) =>
              entry.localId === item.localId
                ? {
                    ...entry,
                    kind: 'UPLOADED',
                    assetId: uploaded.id,
                    secureUrl: uploaded.secureUrl,
                    deliveryUrls: uploaded.deliveryUrls || null,
                    previewUrl: uploaded.deliveryUrls?.galleryThumbnail || uploaded.secureUrl,
                    objectUrl: null,
                    file: null,
                    status: 'uploaded',
                    progress: 100,
                    errorMessage: '',
                  }
                : entry
            )
          );
          onAfterGalleryChange?.();
        })
        .promise.catch((err) => {
          controllersRef.current.delete(item.localId);
          if (gen !== sessionGenRef.current || cancelledLocalIdsRef.current.has(item.localId)) {
            return;
          }
          const preliminary = classifySellerApiError(err, 'Image upload failed.');
          if (preliminary.kind === 'canceled') return;

          if (onSessionFailure) {
            const { handled } = onSessionFailure(err, 'Image upload failed.', token);
            if (handled) return;
          }

          setGalleryItems((prev) =>
            prev.map((entry) =>
              entry.localId === item.localId
                ? {
                    ...entry,
                    status: 'failed',
                    progress: null,
                    errorMessage: preliminary.message,
                  }
                : entry
            )
          );
        })
        .finally(() => {
          controllersRef.current.delete(item.localId);
        });
    },
    [getRunner, onAfterGalleryChange, onSessionFailure, setGalleryItems]
  );

  const handleFilesAdded = (fileList) => {
    const currentCount = galleryItemsRef.current.length;
    const { acceptedItems, rejectedMessages } = prepareFilesForGallery({
      existingCount: currentCount,
      files: fileList,
      maxImages: MAX_IMAGES_PER_PRODUCT,
    });

    setSelectionErrors(rejectedMessages);
    if (acceptedItems.length === 0) return;

    setGalleryItems((prev) => [...prev, ...acceptedItems]);
    onAfterGalleryChange?.();
    for (const item of acceptedItems) {
      startUploadForItem(item);
    }
  };

  const handleRetryItem = (item) => {
    if (!item?.file) return;
    setSelectionErrors([]);
    setGalleryItems((prev) =>
      prev.map((entry) =>
        entry.localId === item.localId
          ? { ...entry, status: 'queued', progress: 0, errorMessage: '' }
          : entry
      )
    );
    startUploadForItem(item);
  };

  const handleRemoveItem = async (localId) => {
    const target = galleryItemsRef.current.find((i) => i.localId === localId);
    if (!target) return;

    if (target.status === 'queued' || target.status === 'uploading') {
      cancelledLocalIdsRef.current.add(localId);
      const ctrl = controllersRef.current.get(localId);
      if (ctrl) ctrl.abort();
      controllersRef.current.delete(localId);
    }

    const { items, stagedAttached, unattachedToDiscard, objectUrlToRevoke } =
      removeOrStageGalleryItem(galleryItemsRef.current, localId);

    if (objectUrlToRevoke && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      URL.revokeObjectURL(objectUrlToRevoke);
    }

    setGalleryItems(items);
    if (stagedAttached && setRemovedAttachedItems) {
      setRemovedAttachedItems((prev) => [...prev, stagedAttached]);
    }
    onAfterGalleryChange?.();

    if (unattachedToDiscard?.assetId) {
      const token = localStorage.getItem('token');
      try {
        await discardSellerProductImage({ token, imageId: unattachedToDiscard.assetId });
        setGalleryItems((prev) => prev.filter((i) => i.localId !== localId));
      } catch (err) {
        const preliminary = classifySellerApiError(err, 'Could not discard image.');
        if (onSessionFailure) {
          const { handled } = onSessionFailure(err, 'Could not discard image.', token);
          if (handled) return;
        }
        if (preliminary.kind === 'not_found') {
          setGalleryItems((prev) => prev.filter((i) => i.localId !== localId));
        } else {
          // Restore recoverable state if discard failed
          setGalleryItems((prev) =>
            prev.map((i) =>
              i.localId === localId
                ? { ...i, status: 'uploaded', errorMessage: `Discard retry needed: ${preliminary.message}` }
                : i
            )
          );
        }
      }
    }
  };

  const handleRestoreAttached = (stagedItem) => {
    if (galleryItemsRef.current.length >= MAX_IMAGES_PER_PRODUCT) {
      setSelectionErrors([`Cannot restore "${stagedItem.assetId}" — gallery already has ${MAX_IMAGES_PER_PRODUCT} images.`]);
      return;
    }
    setRemovedAttachedItems((prev) => prev.filter((i) => i.localId !== stagedItem.localId));
    setGalleryItems((prev) => [...prev, stagedItem]);
    onAfterGalleryChange?.();
  };

  const handleMove = (fromIndex, toIndex) => {
    setGalleryItems((prev) => reorderGalleryItems(prev, fromIndex, toIndex));
    onAfterGalleryChange?.();
  };

  const handleMakeCover = (index) => {
    setGalleryItems((prev) => makeCoverGalleryItem(prev, index));
    onAfterGalleryChange?.();
  };

  const hasLegacyUrls = Array.isArray(legacyUrls) && legacyUrls.length > 0;
  const remainingSlots = Math.max(0, MAX_IMAGES_PER_PRODUCT - galleryItems.length);

  return (
    <section
      aria-labelledby="section-images-title"
      className="rounded-2xl border border-[#E8E1D3] bg-white p-5 sm:p-6 space-y-4 shadow-2xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#E8E1D3] pb-3">
        <div>
          <h2 id="section-images-title" className="font-instrument text-2xl sm:text-3xl text-[#3A332B]">
            2. Product Images
          </h2>
          <p className="font-inter text-xs text-[#5C5140]/80 mt-0.5">
            Upload up to {MAX_IMAGES_PER_PRODUCT} images (JPEG, PNG, or WebP, max 5 MiB each). First image is the cover photo.
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-[#FAF4E8] border border-[#E8E1D3] font-inter text-xs font-medium text-[#3A332B]">
          {galleryItems.length}/{MAX_IMAGES_PER_PRODUCT} images
        </span>
      </div>

      {/* Legacy Gallery Preservation Banner (when editing a VARIANT product that still holds legacy URLs) */}
      {hasLegacyUrls && (
        <div className="rounded-xl border border-[#DBD0BC] bg-[#FAF4E8] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-inter text-xs font-semibold text-[#3A332B]">
              Existing Unmanaged Legacy Image URLs ({legacyUrls.length})
            </p>
            <span className="font-inter text-[11px] text-[#5C5140]/80">
              Legacy URLs cannot be reordered directly; upload managed images below to build a managed gallery.
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {legacyUrls.map((url, idx) => (
              <div
                key={`${url}_${idx}`}
                className="w-14 h-14 rounded-lg border border-[#DBD0BC] bg-[#E1E1D7] overflow-hidden"
                title={url}
              >
                <img src={url} alt={`Legacy reference ${idx + 1}`} className="w-full h-full object-cover" />
              </div>
            ))}
          </div>
          {setLegacyGalleryAction && (
            <div className="flex flex-col sm:flex-row gap-3 pt-1 font-inter text-xs text-[#3A332B]">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="legacyGalleryAction"
                  checked={legacyGalleryAction === 'keep'}
                  onChange={() => setLegacyGalleryAction('keep')}
                  className="accent-[#5C5140]"
                />
                Keep existing legacy image URLs
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="legacyGalleryAction"
                  checked={legacyGalleryAction === 'replace'}
                  onChange={() => setLegacyGalleryAction('replace')}
                  className="accent-[#5C5140]"
                />
                Replace legacy URLs with managed gallery on Save
              </label>
            </div>
          )}
        </div>
      )}

      {/* Upload Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (remainingSlots > 0) setIsDraggingOver(true);
        }}
        onDragLeave={() => setIsDraggingOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingOver(false);
          if (e.dataTransfer?.files?.length) {
            handleFilesAdded(e.dataTransfer.files);
          }
        }}
        className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
          isDraggingOver
            ? 'border-[#5C5140] bg-[#FAF4E8]'
            : 'border-[#DBD0BC] bg-[#FFF9EE]/60'
        }`}
      >
        <input
          ref={fileInputRef}
          id="product-image-file-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          disabled={remainingSlots === 0}
          onChange={(e) => {
            if (e.target.files?.length) {
              handleFilesAdded(e.target.files);
            }
            e.target.value = '';
          }}
          className="sr-only"
        />

        <p className="font-inter text-sm font-medium text-[#3A332B]">
          {remainingSlots === 0
            ? 'Gallery limit of 10 images reached'
            : 'Drag and drop images here, or browse from your device'}
        </p>
        <p className="font-inter text-xs text-[#5C5140]/75 mt-1">
          Uploads run securely through Coloured Corners (max 2 concurrent) with automatic EXIF cleanup.
        </p>
        <button
          type="button"
          disabled={remainingSlots === 0}
          onClick={() => fileInputRef.current?.click()}
          className="mt-3 px-4 py-2 rounded-[10px] border border-[#DBD0BC] bg-white font-inter text-xs font-semibold text-[#3A332B] hover:bg-[#FAF4E8] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Choose Images
        </button>
      </div>

      {/* Validation & Selection Errors */}
      {(selectionErrors.length > 0 || galleryError) && (
        <div
          role="alert"
          className="rounded-xl border border-[#E8BEB7] bg-[#FCECE9] p-3 text-xs font-inter text-[#9A3424] space-y-1"
        >
          {galleryError && <p className="font-medium">{galleryError}</p>}
          {selectionErrors.map((msg, idx) => (
            <p key={idx}>{msg}</p>
          ))}
        </div>
      )}

      {/* Ordered Gallery Grid */}
      {galleryItems.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {galleryItems.map((item, idx) => {
            const isCover = idx === 0;
            const thumbSrc =
              item.kind === 'LOCAL'
                ? item.previewUrl
                : buildOptimizedImageUrl(item.secureUrl || item.previewUrl, 'GALLERY_THUMBNAIL');
            const isBusy =
              item.status === 'queued' || item.status === 'uploading' || item.status === 'removing';

            return (
              <div
                key={item.localId}
                draggable={!isBusy}
                onDragStart={() => setDraggedIndex(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (draggedIndex !== null && draggedIndex !== idx) {
                    handleMove(draggedIndex, idx);
                  }
                  setDraggedIndex(null);
                }}
                onDragEnd={() => setDraggedIndex(null)}
                className={`rounded-xl border p-3 flex flex-col gap-2.5 bg-[#FFF9EE]/50 ${
                  item.status === 'failed' ? 'border-[#E8BEB7] bg-[#FCECE9]/35' : 'border-[#E8E1D3]'
                }`}
              >
                <div className="relative w-full aspect-square rounded-lg border border-[#DBD0BC] bg-[#E1E1D7] overflow-hidden flex items-center justify-center">
                  {thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={isCover ? 'Cover product image' : `Product gallery image ${idx + 1}`}
                      className={`w-full h-full object-cover ${isBusy ? 'opacity-65' : ''}`}
                    />
                  ) : (
                    <span className="font-inter text-xs text-[#5C5140]/70">Preview unavailable</span>
                  )}

                  {isCover && (
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-[#3A332B] text-[#FFF9EE] font-inter text-[10px] font-semibold uppercase tracking-wider">
                      Cover
                    </span>
                  )}

                  <span
                    className={`absolute top-2 right-2 px-2 py-0.5 rounded-full font-inter text-[10px] font-semibold ${
                      item.status === 'uploaded'
                        ? item.kind === 'ATTACHED'
                          ? 'bg-[#E8EFE3] text-[#2F5233]'
                          : 'bg-[#EFE6D6] text-[#3A332B]'
                        : item.status === 'failed'
                          ? 'bg-[#FCECE9] text-[#9A3424]'
                          : 'bg-white/90 text-[#3A332B]'
                    }`}
                  >
                    {item.status === 'queued' && 'Queued'}
                    {item.status === 'uploading' &&
                      (typeof item.progress === 'number' ? `Uploading ${item.progress}%` : 'Uploading...')}
                    {item.status === 'uploaded' && (item.kind === 'ATTACHED' ? 'Saved' : 'Uploaded')}
                    {item.status === 'failed' && 'Failed'}
                    {item.status === 'removing' && 'Removing...'}
                  </span>
                </div>

                {/* Progress Bar for active uploads */}
                {item.status === 'uploading' && (
                  <div className="w-full h-1.5 rounded-full bg-[#E8E1D3] overflow-hidden" aria-label="Upload progress">
                    {typeof item.progress === 'number' ? (
                      <div
                        className="h-full bg-[#5C5140] transition-all duration-150"
                        style={{ width: `${item.progress}%` }}
                      />
                    ) : (
                      <div className="h-full w-1/2 bg-[#5C5140] animate-pulse" />
                    )}
                  </div>
                )}

                {item.errorMessage && (
                  <p className="font-inter text-[11px] text-[#9A3424] leading-snug">
                    {item.errorMessage}
                  </p>
                )}

                {/* Accessible Controls */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {item.status === 'failed' && item.file && (
                    <button
                      type="button"
                      onClick={() => handleRetryItem(item)}
                      className="px-2.5 py-1 rounded-md border border-[#DBD0BC] bg-white font-inter text-[11px] font-medium text-[#3A332B] hover:bg-[#FAF4E8] cursor-pointer"
                    >
                      Retry
                    </button>
                  )}

                  {!isCover && item.status !== 'removing' && (
                    <button
                      type="button"
                      onClick={() => handleMakeCover(idx)}
                      className="px-2 py-1 rounded-md border border-[#DBD0BC] bg-white font-inter text-[11px] font-medium text-[#3A332B] hover:bg-[#FAF4E8] cursor-pointer"
                    >
                      Make Cover
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleMove(idx, idx - 1)}
                    disabled={idx === 0 || isBusy}
                    aria-label={`Move image ${idx + 1} earlier`}
                    className="px-2 py-1 rounded-md border border-[#E8E1D3] bg-white font-inter text-[11px] text-[#5C5140] hover:bg-[#FAF4E8] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    onClick={() => handleMove(idx, idx + 1)}
                    disabled={idx === galleryItems.length - 1 || isBusy}
                    aria-label={`Move image ${idx + 1} later`}
                    className="px-2 py-1 rounded-md border border-[#E8E1D3] bg-white font-inter text-[11px] text-[#5C5140] hover:bg-[#FAF4E8] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    →
                  </button>

                  <button
                    type="button"
                    onClick={() => handleRemoveItem(item.localId)}
                    disabled={item.status === 'removing'}
                    className="ml-auto px-2 py-1 rounded-md border border-[#E8BEB7] bg-[#FCECE9]/70 font-inter text-[11px] font-medium text-[#9A3424] hover:bg-[#FCECE9] cursor-pointer disabled:opacity-50"
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Staged Attached Image Removals (restorable until Save Changes) */}
      {removedAttachedItems.length > 0 && (
        <div className="rounded-xl border border-[#E8E1D3] bg-[#FAF4E8] p-3 space-y-2">
          <p className="font-inter text-xs font-medium text-[#3A332B]">
            Pending Gallery Removals ({removedAttachedItems.length} — applied only when you save):
          </p>
          <div className="flex flex-wrap gap-2">
            {removedAttachedItems.map((item) => (
              <button
                key={item.localId}
                type="button"
                onClick={() => handleRestoreAttached(item)}
                className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-[#DBD0BC] bg-white font-inter text-xs text-[#3A332B] hover:bg-[#DBD0BC]/30 cursor-pointer"
              >
                <span>Restore removed image</span>
                <span aria-hidden="true">↺</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
