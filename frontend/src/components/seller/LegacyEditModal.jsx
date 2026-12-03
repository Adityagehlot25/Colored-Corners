import { useEffect, useState } from 'react';
import {
  APPROVED_CATEGORIES,
  buildLegacyUpdatePayload,
  getProductCoverUrl,
} from '../../utils/sellerInventory';

export default function LegacyEditModal({
  product,
  isSaving,
  errorMessage,
  onClose,
  onSave,
}) {
  const [formData, setFormData] = useState(() => ({
    name: product?.name || '',
    sku: product?.sku || '',
    price: product?.price ?? '',
    pStock: product?.pStock ?? 0,
    category: product?.category || 'Tableware',
    status: product?.status || 'DRAFT',
    isPre: Boolean(product?.isPre),
    imgs: getProductCoverUrl(product),
  }));

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isSaving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSaving, onClose]);

  if (!product) return null;

  const isManagedGallery = product.imageMode === 'MANAGED';
  const categoryOptions =
    product.category && !APPROVED_CATEGORIES.includes(product.category)
      ? [product.category, ...APPROVED_CATEGORIES]
      : APPROVED_CATEGORIES;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (isSaving) return;
    const payload = buildLegacyUpdatePayload(product, formData);
    onSave(product.id, payload);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#3A332B]/45 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="legacy-edit-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[480px] rounded-2xl bg-[#FFF9EE] border border-[#DBD0BC] shadow-xl p-6 sm:p-7 text-[#3A332B]"
      >
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <h2
              id="legacy-edit-modal-title"
              className="font-instrument text-3xl text-[#3A332B] leading-tight"
            >
              Edit Legacy Product
            </h2>
            <p className="font-inter text-xs text-[#5C5140]/80 mt-1">
              Update pricing, stock, status, or legacy metadata for this listing.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            aria-label="Close edit modal"
            className="w-8 h-8 rounded-full flex items-center justify-center text-[#5C5140] hover:bg-[#DBD0BC]/50 hover:text-[#3A332B] transition-colors cursor-pointer disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        {errorMessage && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-xl bg-[#FCECE9] border border-[#E8BEB7] text-[#9A3424] font-inter text-xs"
          >
            {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
          <div>
            <label htmlFor="legacy-edit-name" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
              Product Name
            </label>
            <input
              id="legacy-edit-name"
              required
              maxLength={200}
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-inter text-[#3A332B] focus:outline-none focus:border-[#5C5140]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="legacy-edit-sku" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                SKU
              </label>
              <input
                id="legacy-edit-sku"
                required
                maxLength={64}
                value={formData.sku}
                onChange={(e) => setFormData({ ...formData, sku: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-mono text-[#3A332B] focus:outline-none focus:border-[#5C5140]"
              />
            </div>

            <div>
              <label htmlFor="legacy-edit-category" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                Category
              </label>
              <select
                id="legacy-edit-category"
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-inter text-[#3A332B] focus:outline-none focus:border-[#5C5140] cursor-pointer"
              >
                {categoryOptions.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="legacy-edit-price" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                Price (₹)
              </label>
              <input
                id="legacy-edit-price"
                required
                type="number"
                step="0.01"
                min="0.01"
                value={formData.price}
                onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-inter text-[#3A332B] focus:outline-none focus:border-[#5C5140]"
              />
            </div>

            <div>
              <label htmlFor="legacy-edit-stock" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                Stock Level
              </label>
              <input
                id="legacy-edit-stock"
                required
                type="number"
                step="1"
                min="0"
                value={formData.pStock}
                onChange={(e) => setFormData({ ...formData, pStock: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-inter text-[#3A332B] focus:outline-none focus:border-[#5C5140]"
              />
            </div>
          </div>

          {isManagedGallery ? (
            <div className="p-3 rounded-[10px] bg-[#FAF4E8] border border-[#E8E1D3] text-xs font-inter text-[#5C5140]">
              This listing uses a managed Cloudinary gallery ({Array.isArray(product.imgs) ? product.imgs.length : 0} images). Gallery images are preserved automatically; gallery editing arrives in Phase 3B.
            </div>
          ) : (
            <div>
              <label htmlFor="legacy-edit-image" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
                Primary Image URL or Static Path
              </label>
              <input
                id="legacy-edit-image"
                type="text"
                placeholder="https://... or /image.jpg"
                value={formData.imgs}
                onChange={(e) => setFormData({ ...formData, imgs: e.target.value })}
                className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-inter text-[#3A332B] focus:outline-none focus:border-[#5C5140]"
              />
              <p className="font-inter text-[11px] text-[#5C5140]/75 mt-1">
                Additional gallery images (if any) are preserved automatically.
              </p>
            </div>
          )}

          <div>
            <label htmlFor="legacy-edit-status" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
              Publishing Status
            </label>
            <select
              id="legacy-edit-status"
              value={formData.status}
              onChange={(e) => setFormData({ ...formData, status: e.target.value })}
              className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] text-sm font-inter text-[#3A332B] focus:outline-none focus:border-[#5C5140] cursor-pointer"
            >
              <option value="DRAFT">Draft (Unpublished)</option>
              <option value="ACTIVE">Active (Published)</option>
              <option value="OUT_OF_STOCK">Out of Stock</option>
            </select>
          </div>

          {product.isPre && (
            <label className="flex items-center gap-2 text-xs font-inter text-[#5C5140] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={formData.isPre}
                onChange={(e) => setFormData({ ...formData, isPre: e.target.checked })}
                className="w-4 h-4 accent-[#5C5140]"
              />
              Preserve legacy pre-order setting
            </label>
          )}

          <div className="flex items-center gap-3 pt-3 border-t border-[#E8E1D3] mt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="flex-1 px-4 py-2.5 rounded-[10px] border border-[#DBD0BC] bg-transparent text-sm font-inter font-medium text-[#3A332B] hover:bg-[#DBD0BC]/40 transition-colors cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="flex-1 px-4 py-2.5 rounded-[10px] bg-[#5C5140] text-sm font-inter font-medium text-[#FFF9EE] hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSaving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
