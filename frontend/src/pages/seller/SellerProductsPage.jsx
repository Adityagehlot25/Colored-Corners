import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  computeInventorySummary,
  filterSellerProducts,
  getCategoryFilterOptions,
  getProductCoverUrl,
  getVariantDisplayMetrics,
} from '../../utils/sellerInventory';
import { deleteProductById, updateProductById } from '../../utils/sellerApi';
import ProductThumbnail from '../../components/seller/ProductThumbnail';
import { InventoryModeBadge, ProductStatusBadge } from '../../components/seller/StatusBadge';
import VariantInspectionPanel from '../../components/seller/VariantInspectionPanel';
import LegacyEditModal from '../../components/seller/LegacyEditModal';
import DeleteProductDialog from '../../components/seller/DeleteProductDialog';

export default function SellerProductsPage() {
  const {
    inventory,
    setInventory,
    inventoryStatus,
    inventoryError,
    refreshInventory,
    getAuthEpoch,
    isWorkspaceSessionCurrent,
    handleSessionFailure,
  } = useOutletContext();

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [stockFilter, setStockFilter] = useState('ALL');

  const [expandedProductIds, setExpandedProductIds] = useState(() => new Set());

  const [editingProduct, setEditingProduct] = useState(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  const [deletingProduct, setDeletingProduct] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const [statusChangingId, setStatusChangingId] = useState(null);
  const [statusChangingTarget, setStatusChangingTarget] = useState(null);
  const mutationLockRef = useRef(false);
  const isMountedRef = useRef(true);
  const mutationGenRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    const mutGen = mutationGenRef;
    return () => {
      isMountedRef.current = false;
      mutGen.current += 1;
    };
  }, []);

  const summary = useMemo(() => computeInventorySummary(inventory), [inventory]);
  const categoryOptions = useMemo(() => getCategoryFilterOptions(inventory), [inventory]);

  const filteredProducts = useMemo(
    () =>
      filterSellerProducts(inventory, {
        query: searchQuery,
        category: categoryFilter,
        status: statusFilter,
        stockAvailability: stockFilter,
      }),
    [inventory, searchQuery, categoryFilter, statusFilter, stockFilter]
  );

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    categoryFilter !== 'ALL' ||
    statusFilter !== 'ALL' ||
    stockFilter !== 'ALL';

  const handleResetFilters = () => {
    setSearchQuery('');
    setCategoryFilter('ALL');
    setStatusFilter('ALL');
    setStockFilter('ALL');
  };

  const toggleVariantPanel = (productId) => {
    setExpandedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return next;
    });
  };

  const handleOpenLegacyEdit = (product) => {
    if (product.inventoryMode === 'VARIANT') {
      toast.error(
        'Variant-managed products cannot be edited in the legacy modal. Full editing arrives in Phase 3B.'
      );
      return;
    }
    setEditError('');
    setEditingProduct(product);
  };

  const handleSaveLegacyEdit = async (productId, payload) => {
    if (mutationLockRef.current) return;
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } }, 'Authentication required.', token);
      return;
    }

    const mutGen = ++mutationGenRef.current;
    const authEpoch = getAuthEpoch ? getAuthEpoch() : null;
    mutationLockRef.current = true;
    setIsSavingEdit(true);
    setEditError('');

    try {
      const updated = await updateProductById({ token, productId, payload });
      const stillCurrent = isWorkspaceSessionCurrent
        ? isWorkspaceSessionCurrent({ authEpoch, token })
        : token === localStorage.getItem('token');
      if (!isMountedRef.current || mutGen !== mutationGenRef.current || !stillCurrent) {
        return;
      }
      setInventory((prev) => prev.map((item) => (item.id === productId ? updated : item)));
      toast.success('Product updated successfully!');
      setEditingProduct(null);
    } catch (err) {
      if (!isMountedRef.current || mutGen !== mutationGenRef.current) return;
      const { handled, classified } = handleSessionFailure(err, 'Failed to save product.', token);
      if (handled) {
        setEditingProduct(null);
        toast.error(classified.message);
      } else {
        setEditError(classified.message);
        toast.error(classified.message);
      }
    } finally {
      if (isMountedRef.current && mutGen === mutationGenRef.current) {
        mutationLockRef.current = false;
        setIsSavingEdit(false);
      }
    }
  };

  const handleQuickStatusChange = async (product, targetStatus) => {
    if (mutationLockRef.current || !product || product.status === targetStatus) {
      return;
    }
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } }, 'Authentication required.', token);
      return;
    }

    const mutGen = ++mutationGenRef.current;
    const authEpoch = getAuthEpoch ? getAuthEpoch() : null;
    mutationLockRef.current = true;
    setStatusChangingId(product.id);
    setStatusChangingTarget(targetStatus);

    try {
      const payload = {
        status: targetStatus,
        ...(product.updatedAt ? { expectedUpdatedAt: product.updatedAt } : {}),
      };
      const updated = await updateProductById({ token, productId: product.id, payload });
      const stillCurrent = isWorkspaceSessionCurrent
        ? isWorkspaceSessionCurrent({ authEpoch, token })
        : token === localStorage.getItem('token');
      if (!isMountedRef.current || mutGen !== mutationGenRef.current || !stillCurrent) {
        return;
      }
      setInventory((prev) => prev.map((item) => (item.id === product.id ? updated : item)));
      refreshInventory?.({ expectedEpoch: authEpoch, expectedToken: token });
      toast.success(
        targetStatus === 'ACTIVE'
          ? `"${product.name}" published to storefront.`
          : `"${product.name}" moved to Draft.`
      );
    } catch (err) {
      if (!isMountedRef.current || mutGen !== mutationGenRef.current) return;
      const { handled, classified } = handleSessionFailure(
        err,
        targetStatus === 'ACTIVE' ? 'Failed to publish product.' : 'Failed to unpublish product.',
        token
      );
      toast.error(classified.message);
      if (!handled && classified.kind === 'conflict') {
        refreshInventory?.({ expectedEpoch: authEpoch, expectedToken: token });
      }
    } finally {
      if (isMountedRef.current && mutGen === mutationGenRef.current) {
        mutationLockRef.current = false;
        setStatusChangingId(null);
        setStatusChangingTarget(null);
      }
    }
  };

  const handleOpenDelete = (product) => {
    setDeleteError('');
    setDeletingProduct(product);
  };

  const handleConfirmDelete = async (product) => {
    if (mutationLockRef.current || !product) return;
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } }, 'Authentication required.', token);
      return;
    }

    const mutGen = ++mutationGenRef.current;
    const authEpoch = getAuthEpoch ? getAuthEpoch() : null;
    mutationLockRef.current = true;
    setIsDeleting(true);
    setDeleteError('');

    try {
      await deleteProductById({ token, productId: product.id });
      const stillCurrent = isWorkspaceSessionCurrent
        ? isWorkspaceSessionCurrent({ authEpoch, token })
        : token === localStorage.getItem('token');
      if (!isMountedRef.current || mutGen !== mutationGenRef.current || !stillCurrent) {
        return;
      }
      setInventory((prev) => prev.filter((item) => item.id !== product.id));
      setExpandedProductIds((prev) => {
        if (!prev.has(product.id)) return prev;
        const next = new Set(prev);
        next.delete(product.id);
        return next;
      });
      setDeletingProduct(null);
      toast.success('Product permanently deleted.');
    } catch (err) {
      if (!isMountedRef.current || mutGen !== mutationGenRef.current) return;
      const { handled, classified } = handleSessionFailure(err, 'Failed to delete product.', token);
      if (handled) {
        setDeletingProduct(null);
        toast.error(classified.message);
      } else {
        setDeleteError(classified.message);
        toast.error(classified.message);
      }
    } finally {
      if (isMountedRef.current && mutGen === mutationGenRef.current) {
        mutationLockRef.current = false;
        setIsDeleting(false);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#E8E1D3]">
        <div>
          <p className="font-inter text-xs font-semibold uppercase tracking-wider text-[#5C5140]/80">
            Inventory Management
          </p>
          <h1 className="font-instrument text-4xl sm:text-5xl text-[#3A332B] leading-tight mt-1">
            My Products
          </h1>
          <p className="font-inter text-sm text-[#5C5140] mt-1.5 max-w-2xl">
            Monitor stock availability, inspect product variants, safely unpublish listings, and manage eligible drafts.
          </p>
        </div>

        {/* Active Add Product CTA */}
        <div className="flex flex-col sm:items-end gap-1.5 shrink-0">
          <Link
            to="/seller/products/new"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors shadow-xs"
          >
            <span aria-hidden="true">+</span> Add Product
          </Link>
        </div>
      </div>

      {/* Whole-Inventory Summary Strip */}
      <section aria-label="Inventory summary">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="rounded-2xl bg-white/85 border border-[#E8E1D3] p-4 shadow-2xs">
            <p className="font-inter text-xs font-medium text-[#5C5140]/80">Total Products</p>
            <p className="font-instrument text-3xl text-[#3A332B] mt-1">
              {inventoryStatus === 'loading' ? '—' : summary.total}
            </p>
            <p className="font-inter text-[11px] text-[#5C5140]/70 mt-1">In your catalogue</p>
          </div>

          <div className="rounded-2xl bg-white/85 border border-[#E8E1D3] p-4 shadow-2xs">
            <p className="font-inter text-xs font-medium text-[#5C5140]/80">Draft Products</p>
            <p className="font-instrument text-3xl text-[#3A332B] mt-1">
              {inventoryStatus === 'loading' ? '—' : summary.draft}
            </p>
            <p className="font-inter text-[11px] text-[#5C5140]/70 mt-1">Private / unpublished</p>
          </div>

          <div className="rounded-2xl bg-white/85 border border-[#E8E1D3] p-4 shadow-2xs">
            <p className="font-inter text-xs font-medium text-[#5C5140]/80">Active Listings</p>
            <p className="font-instrument text-3xl text-[#2F5233] mt-1">
              {inventoryStatus === 'loading' ? '—' : summary.active}
            </p>
            <p className="font-inter text-[11px] text-[#5C5140]/70 mt-1">Live on storefront</p>
          </div>

          <div className="rounded-2xl bg-white/85 border border-[#E8E1D3] p-4 shadow-2xs">
            <p className="font-inter text-xs font-medium text-[#5C5140]/80">No Available Stock</p>
            <p className={`font-instrument text-3xl mt-1 ${summary.noAvailableStock > 0 ? 'text-[#9A3424]' : 'text-[#3A332B]'}`}>
              {inventoryStatus === 'loading' ? '—' : summary.noAvailableStock}
            </p>
            <p className="font-inter text-[11px] text-[#5C5140]/70 mt-1">Zero units or no enabled variants</p>
          </div>
        </div>
      </section>

      {/* Search & Filtering Controls */}
      <section
        aria-label="Search and filter inventory"
        className="rounded-2xl bg-[#FAF4E8] border border-[#E8E1D3] p-4 sm:p-5 space-y-3"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-[2fr_1fr_1fr_1fr] gap-3">
          <div>
            <label htmlFor="seller-inventory-search" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
              Search
            </label>
            <input
              id="seller-inventory-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Product name, parent SKU, or variant SKU..."
              className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] font-inter text-sm text-[#3A332B] placeholder:text-[#5C5140]/50 focus:outline-none focus:border-[#5C5140]"
            />
          </div>

          <div>
            <label htmlFor="seller-category-filter" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
              Category
            </label>
            <select
              id="seller-category-filter"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] font-inter text-sm text-[#3A332B] focus:outline-none focus:border-[#5C5140] cursor-pointer"
            >
              <option value="ALL">All Categories</option>
              {categoryOptions.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="seller-status-filter" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
              Status
            </label>
            <select
              id="seller-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] font-inter text-sm text-[#3A332B] focus:outline-none focus:border-[#5C5140] cursor-pointer"
            >
              <option value="ALL">All Statuses</option>
              <option value="DRAFT">Draft</option>
              <option value="ACTIVE">Active</option>
              <option value="OUT_OF_STOCK">Out of Stock</option>
            </select>
          </div>

          <div>
            <label htmlFor="seller-stock-filter" className="block font-inter text-xs font-semibold text-[#3A332B] mb-1">
              Stock Availability
            </label>
            <select
              id="seller-stock-filter"
              value={stockFilter}
              onChange={(e) => setStockFilter(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-[10px] bg-white border border-[#DBD0BC] font-inter text-sm text-[#3A332B] focus:outline-none focus:border-[#5C5140] cursor-pointer"
            >
              <option value="ALL">All Stock</option>
              <option value="IN_STOCK">In Stock</option>
              <option value="OUT_OF_STOCK">No Available Stock</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="font-inter text-xs text-[#5C5140]" aria-live="polite">
            {inventoryStatus === 'loading'
              ? 'Loading inventory...'
              : `Showing ${filteredProducts.length} of ${inventory.length} ${
                  inventory.length === 1 ? 'product' : 'products'
                }`}
          </p>

          <div className="flex items-center gap-2.5">
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white font-inter text-xs font-medium text-[#3A332B] hover:bg-[#DBD0BC]/40 transition-colors cursor-pointer"
              >
                Reset Filters
              </button>
            )}
            <button
              type="button"
              onClick={() => refreshInventory()}
              disabled={inventoryStatus === 'loading'}
              className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white font-inter text-xs font-medium text-[#5C5140] hover:text-[#3A332B] hover:bg-[#DBD0BC]/30 transition-colors cursor-pointer disabled:opacity-50"
            >
              {inventoryStatus === 'loading' ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>
      </section>

      {/* Inventory Content States */}
      {inventoryStatus === 'loading' && inventory.length === 0 ? (
        <div className="rounded-2xl border border-[#E8E1D3] bg-white p-10 text-center">
          <div
            className="w-7 h-7 border-2 border-[#DBD0BC] border-t-[#5C5140] rounded-full animate-spin mx-auto mb-3"
            aria-hidden="true"
          />
          <p className="font-inter text-sm text-[#5C5140]">Loading your product inventory...</p>
        </div>
      ) : inventoryStatus === 'error' ? (
        <div
          role="alert"
          className="rounded-2xl border border-[#E8BEB7] bg-white p-8 text-center space-y-3"
        >
          <h2 className="font-instrument text-3xl text-[#3A332B]">Could Not Load Inventory</h2>
          <p className="font-inter text-sm text-[#5C5140] max-w-md mx-auto">
            {inventoryError || 'An unexpected error occurred while retrieving your products.'}
          </p>
          <button
            type="button"
            onClick={() => refreshInventory()}
            className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer"
          >
            Retry Loading Inventory
          </button>
        </div>
      ) : inventory.length === 0 ? (
        <div className="rounded-2xl border border-[#E8E1D3] bg-white p-10 text-center space-y-4">
          <div className="space-y-2">
            <h2 className="font-instrument text-3xl text-[#3A332B]">No Products Yet</h2>
            <p className="font-inter text-sm text-[#5C5140] max-w-md mx-auto leading-relaxed">
              Your seller catalogue is currently empty. Create your first draft product with cloud images and optional variants.
            </p>
          </div>
          <Link
            to="/seller/products/new"
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors shadow-xs"
          >
            <span aria-hidden="true">+</span> Add Your First Product
          </Link>
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="rounded-2xl border border-[#E8E1D3] bg-white p-10 text-center space-y-3">
          <h2 className="font-instrument text-3xl text-[#3A332B]">No Matching Products</h2>
          <p className="font-inter text-sm text-[#5C5140] max-w-md mx-auto">
            No products match your current search query or filter selections.
          </p>
          <button
            type="button"
            onClick={handleResetFilters}
            className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] font-inter text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="rounded-2xl border border-[#E8E1D3] bg-white overflow-hidden shadow-2xs">
          {/* Desktop Structured Header */}
          <div className="hidden xl:grid xl:grid-cols-[2.2fr_1fr_1fr_1fr_0.9fr_1.4fr] gap-4 px-6 py-3 bg-[#FAF4E8] border-b border-[#E8E1D3] text-[11px] font-inter font-semibold uppercase tracking-wider text-[#5C5140]">
            <span>Product</span>
            <span>Category</span>
            <span>Price</span>
            <span>Availability</span>
            <span>Status</span>
            <span className="text-right">Actions</span>
          </div>

          <div className="divide-y divide-[#E8E1D3]">
            {filteredProducts.map((product) => {
              const metrics = getVariantDisplayMetrics(product);
              const coverUrl = getProductCoverUrl(product);
              const isExpanded = expandedProductIds.has(product.id);
              const isDraft = product.status === 'DRAFT';

              return (
                <article key={product.id} className="bg-white">
                  <div className="p-4 sm:p-5 xl:px-6 xl:py-4 flex flex-col gap-4 xl:grid xl:grid-cols-[2.2fr_1fr_1fr_1fr_0.9fr_1.4fr] xl:items-center xl:gap-4">
                    {/* Thumbnail + Name + SKU + Mode */}
                    <div className="flex items-start gap-3.5 min-w-0">
                      <ProductThumbnail coverUrl={coverUrl} productName={product.name} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-inter text-base font-semibold text-[#3A332B] leading-snug break-words">
                            {product.name}
                          </h3>
                          <InventoryModeBadge inventoryMode={product.inventoryMode} />
                        </div>
                        <p className="font-mono text-xs text-[#5C5140]/85 mt-1 break-all">
                          {metrics.isVariantManaged ? 'Ref SKU: ' : 'SKU: '}
                          {product.sku}
                        </p>
                      </div>
                    </div>

                    {/* Category */}
                    <div className="flex items-center justify-between xl:block text-sm font-inter">
                      <span className="text-xs font-medium text-[#5C5140]/75 xl:hidden">Category</span>
                      <span className="text-sm font-medium text-[#3A332B]">{product.category}</span>
                    </div>

                    {/* Price / Range */}
                    <div className="flex items-center justify-between xl:block text-sm font-inter">
                      <span className="text-xs font-medium text-[#5C5140]/75 xl:hidden">Price</span>
                      <div>
                        <span className="text-sm font-semibold text-[#3A332B]">{metrics.priceText}</span>
                        {metrics.isVariantManaged && metrics.minPricePaise !== metrics.maxPricePaise && (
                          <span className="block text-[11px] text-[#5C5140]/75">Across variants</span>
                        )}
                      </div>
                    </div>

                    {/* Stock & Variant Summary */}
                    <div className="flex items-center justify-between xl:block text-sm font-inter">
                      <span className="text-xs font-medium text-[#5C5140]/75 xl:hidden">Availability</span>
                      <div>
                        {metrics.isVariantManaged && !metrics.hasEnabledVariants ? (
                          <span className="block text-sm font-semibold text-[#9A3424]">
                            0 available
                          </span>
                        ) : (
                          <span
                            className={`block text-sm font-semibold ${
                              metrics.availableStock > 0 ? 'text-[#2F5233]' : 'text-[#9A3424]'
                            }`}
                          >
                            {metrics.availableStock} available
                          </span>
                        )}

                        {metrics.reservedStock > 0 && (
                          <span className="block text-[11px] text-[#7D4E1D] mt-0.5">
                            Physical: {metrics.physicalStock} · Reserved: {metrics.reservedStock}
                          </span>
                        )}

                        {metrics.isVariantManaged ? (
                          <span className="block text-[11px] text-[#5C5140]/80 mt-0.5">
                            {metrics.isDefaultVariantOnly
                              ? '1 default variant'
                              : `${metrics.totalVariantCount} variants`}
                            {!metrics.hasEnabledVariants
                              ? ' (all disabled)'
                              : metrics.disabledVariantCount > 0
                                ? ` (${metrics.disabledVariantCount} disabled)`
                                : ''}
                          </span>
                        ) : (
                          <span className="block text-[11px] text-[#5C5140]/75 mt-0.5">
                            Legacy listing
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Status */}
                    <div className="flex items-center justify-between xl:block">
                      <span className="text-xs font-inter font-medium text-[#5C5140]/75 xl:hidden">
                        Status
                      </span>
                      <ProductStatusBadge status={product.status} />
                    </div>

                    {/* Management Actions */}
                    <div className="flex flex-wrap items-center gap-2 xl:justify-end pt-2 border-t border-[#E8E1D3] xl:border-t-0 xl:pt-0">
                      {metrics.isVariantManaged ? (
                        <>
                          <button
                            type="button"
                            onClick={() => toggleVariantPanel(product.id)}
                            aria-expanded={isExpanded}
                            className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-[#FAF4E8] text-xs font-inter font-medium text-[#3A332B] hover:bg-[#DBD0BC]/60 transition-colors cursor-pointer"
                          >
                            {isExpanded
                              ? 'Hide Variants'
                              : metrics.isDefaultVariantOnly
                                ? 'Inspect Variant'
                                : `Inspect (${metrics.totalVariantCount})`}
                          </button>

                          <Link
                            to={`/seller/products/${product.id}/edit`}
                            className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-xs font-inter font-medium text-[#3A332B] hover:bg-[#FAF4E8] transition-colors"
                          >
                            Edit
                          </Link>

                          {isDraft ? (
                            <button
                              type="button"
                              onClick={() => handleQuickStatusChange(product, 'ACTIVE')}
                              disabled={statusChangingId === product.id}
                              className="px-3 py-1.5 rounded-lg border border-[#C2D4B8] bg-[#E8EFE3] text-xs font-inter font-medium text-[#2F5233] hover:bg-[#DAE6D3] transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {statusChangingId === product.id && statusChangingTarget === 'ACTIVE'
                                ? 'Publishing...'
                                : 'Publish'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleQuickStatusChange(product, 'DRAFT')}
                              disabled={statusChangingId === product.id}
                              className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-xs font-inter font-medium text-[#5C5140] hover:bg-[#FAF4E8] hover:text-[#3A332B] transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {statusChangingId === product.id && statusChangingTarget === 'DRAFT'
                                ? 'Unpublishing...'
                                : 'Unpublish'}
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenLegacyEdit(product)}
                            className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-[#FAF4E8] text-xs font-inter font-medium text-[#3A332B] hover:bg-[#DBD0BC]/60 transition-colors cursor-pointer"
                          >
                            Edit
                          </button>

                          {isDraft ? (
                            <button
                              type="button"
                              onClick={() => handleQuickStatusChange(product, 'ACTIVE')}
                              disabled={statusChangingId === product.id}
                              className="px-3 py-1.5 rounded-lg border border-[#C2D4B8] bg-[#E8EFE3] text-xs font-inter font-medium text-[#2F5233] hover:bg-[#DAE6D3] transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {statusChangingId === product.id && statusChangingTarget === 'ACTIVE'
                                ? 'Publishing...'
                                : 'Publish'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleQuickStatusChange(product, 'DRAFT')}
                              disabled={statusChangingId === product.id}
                              className="px-3 py-1.5 rounded-lg border border-[#DBD0BC] bg-white text-xs font-inter font-medium text-[#5C5140] hover:bg-[#FAF4E8] hover:text-[#3A332B] transition-colors cursor-pointer disabled:opacity-50"
                            >
                              {statusChangingId === product.id && statusChangingTarget === 'DRAFT'
                                ? 'Unpublishing...'
                                : 'Unpublish'}
                            </button>
                          )}
                        </>
                      )}

                      {isDraft && (
                        <button
                          type="button"
                          onClick={() => handleOpenDelete(product)}
                          className="px-3 py-1.5 rounded-lg border border-[#E8BEB7] bg-[#FCECE9]/70 text-xs font-inter font-medium text-[#9A3424] hover:bg-[#FCECE9] transition-colors cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Read-only Variant Inspection Drawer */}
                  {metrics.isVariantManaged && isExpanded && (
                    <VariantInspectionPanel product={product} metrics={metrics} />
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* Legacy Product Edit Modal */}
      {editingProduct && (
        <LegacyEditModal
          key={editingProduct.id}
          product={editingProduct}
          isSaving={isSavingEdit}
          errorMessage={editError}
          onClose={() => {
            if (!isSavingEdit) {
              setEditingProduct(null);
              setEditError('');
            }
          }}
          onSave={handleSaveLegacyEdit}
        />
      )}

      {/* Safe Draft Deletion Confirmation Dialog */}
      {deletingProduct && (
        <DeleteProductDialog
          product={deletingProduct}
          isDeleting={isDeleting}
          errorMessage={deleteError}
          onCancel={() => {
            if (!isDeleting) {
              setDeletingProduct(null);
              setDeleteError('');
            }
          }}
          onConfirm={handleConfirmDelete}
        />
      )}
    </div>
  );
}
