import { useEffect } from 'react';

export default function DeleteProductDialog({
  product,
  isDeleting,
  errorMessage,
  onCancel,
  onConfirm,
}) {
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isDeleting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDeleting, onCancel]);

  if (!product) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#3A332B]/45 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => {
        if (!isDeleting) onCancel();
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-product-title"
        aria-describedby="delete-product-desc"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[440px] rounded-2xl bg-[#FFF9EE] border border-[#DBD0BC] shadow-xl p-6 text-[#3A332B]"
      >
        <h2 id="delete-product-title" className="font-instrument text-3xl text-[#3A332B]">
          Delete Draft Product?
        </h2>

        <div id="delete-product-desc" className="mt-3 space-y-2.5 font-inter text-sm text-[#5C5140]">
          <p className="text-sm text-[#5C5140]">
            You are about to permanently delete{' '}
            <span className="font-semibold text-[#3A332B]">{product.name}</span>{' '}
            (<span className="font-mono text-xs">{product.sku}</span>).
          </p>
          <p className="text-xs text-[#5C5140]/85 leading-relaxed">
            This action cannot be undone. Attached images will be cleaned up by the server, and deletion will be refused if this product has protected order, cart, or review records.
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 p-3 rounded-xl bg-[#FCECE9] border border-[#E8BEB7] text-[#9A3424] font-inter text-xs"
          >
            {errorMessage}
          </div>
        )}

        <div className="flex items-center gap-3 mt-6">
          <button
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            className="flex-1 px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-transparent text-sm font-inter font-medium text-[#3A332B] hover:bg-[#DBD0BC]/40 transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              if (!isDeleting) onConfirm(product);
            }}
            disabled={isDeleting}
            className="flex-1 px-4 py-2.5 rounded-[10px] bg-[#9A3424] text-sm font-inter font-medium text-[#FFF9EE] hover:bg-[#7E291B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isDeleting ? 'Deleting...' : 'Delete Permanently'}
          </button>
        </div>
      </div>
    </div>
  );
}
