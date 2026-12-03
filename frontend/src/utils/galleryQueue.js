import {
  MAX_IMAGES_PER_PRODUCT,
  validateImageFileForUpload,
} from './productEditor.js';

let localSeq = 0;
function nextLocalId() {
  localSeq += 1;
  return `local_img_${Date.now()}_${localSeq}`;
}

export function prepareFilesForGallery({
  existingCount = 0,
  files = [],
  maxImages = MAX_IMAGES_PER_PRODUCT,
  createObjectUrl = (file) => (typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(file) : ''),
} = {}) {
  const acceptedItems = [];
  const rejectedMessages = [];
  let remainingSlots = Math.max(0, maxImages - existingCount);
  let excessCount = 0;

  for (const file of Array.from(files || [])) {
    const check = validateImageFileForUpload(file);
    if (!check.ok) {
      rejectedMessages.push(check.message);
      continue;
    }

    if (remainingSlots <= 0) {
      excessCount += 1;
      continue;
    }

    remainingSlots -= 1;
    const objectUrl = createObjectUrl(file);
    acceptedItems.push({
      localId: nextLocalId(),
      kind: 'LOCAL',
      file,
      fileName: file.name || 'image',
      fileSize: file.size,
      objectUrl,
      previewUrl: objectUrl,
      assetId: null,
      secureUrl: null,
      deliveryUrls: null,
      status: 'queued', // 'queued' | 'uploading' | 'uploaded' | 'failed' | 'removing'
      progress: 0,
      errorMessage: '',
    });
  }

  if (excessCount > 0) {
    rejectedMessages.push(
      `Maximum ${maxImages} images allowed per product. ${excessCount} extra file${excessCount === 1 ? '' : 's'} not added.`
    );
  }

  return { acceptedItems, rejectedMessages };
}

export function reorderGalleryItems(items, fromIndex, toIndex) {
  if (!Array.isArray(items)) return [];
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return items;
  }

  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export function makeCoverGalleryItem(items, index) {
  return reorderGalleryItems(items, index, 0);
}

export function removeOrStageGalleryItem(items, localId) {
  const target = (Array.isArray(items) ? items : []).find((i) => i.localId === localId);
  if (!target) {
    return {
      items,
      stagedAttached: null,
      unattachedToDiscard: null,
      objectUrlToRevoke: null,
    };
  }

  if (target.kind === 'ATTACHED') {
    return {
      items: items.filter((i) => i.localId !== localId),
      stagedAttached: target,
      unattachedToDiscard: null,
      objectUrlToRevoke: null,
    };
  }

  if (target.kind === 'UPLOADED') {
    return {
      items: items.map((i) => (i.localId === localId ? { ...i, status: 'removing', errorMessage: '' } : i)),
      stagedAttached: null,
      unattachedToDiscard: target,
      objectUrlToRevoke: null,
    };
  }

  return {
    items: items.filter((i) => i.localId !== localId),
    stagedAttached: null,
    unattachedToDiscard: null,
    objectUrlToRevoke: target.objectUrl || null,
  };
}

export function collectUnattachedUploadedIds(items) {
  return (Array.isArray(items) ? items : [])
    .filter((i) => i.kind === 'UPLOADED' && i.status === 'uploaded' && i.assetId)
    .map((i) => i.assetId);
}

/**
 * Bounded concurrent task scheduler ensuring at most `maxConcurrent` upload requests
 * execute simultaneously, with explicit cancellation support.
 */
export function createBoundedUploadRunner({ maxConcurrent = 2 } = {}) {
  const queue = [];
  let activeCount = 0;
  let disposed = false;

  const pump = () => {
    if (disposed) return;
    while (activeCount < maxConcurrent && queue.length > 0) {
      const task = queue.shift();
      if (!task || task.cancelled) continue;
      activeCount += 1;
      Promise.resolve()
        .then(() => task.run())
        .then(task.resolve, task.reject)
        .finally(() => {
          activeCount -= 1;
          pump();
        });
    }
  };

  const enqueue = (runFn) => {
    if (disposed) {
      return {
        promise: Promise.reject(new Error('Upload runner disposed')),
        cancel: () => {},
      };
    }

    let taskRef;
    const promise = new Promise((resolve, reject) => {
      taskRef = {
        run: runFn,
        resolve,
        reject,
        cancelled: false,
      };
      queue.push(taskRef);
      pump();
    });

    const cancel = () => {
      if (taskRef) {
        taskRef.cancelled = true;
      }
    };

    return { promise, cancel };
  };

  const dispose = () => {
    disposed = true;
    while (queue.length > 0) {
      const task = queue.shift();
      if (task) task.cancelled = true;
    }
  };

  const getStats = () => ({ activeCount, queuedCount: queue.length, disposed });

  return { enqueue, dispose, getStats };
}
