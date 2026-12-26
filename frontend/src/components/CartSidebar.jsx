import { useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { buildOptimizedImageUrl } from '../utils/mediaDelivery';
import {
  calculateCartTotalsPaise,
  formatPaiseToInr,
  formatVariantLabel,
  priceToPaise,
} from '../utils/cartHelpers';
import { getCartDrawerViewState } from '../utils/storefrontState';

export default function CartSidebar() {
  const {
    isCartOpen,
    setIsCartOpen,
    closeCart,
    cart,
    cartSummary,
    cartError,
    isSessionExpired,
    isCartLoading,
    hasCartLoaded = true,
    fetchCart,
    updateQuantity,
    removeFromCart,
  } = useCart();
  const navigate = useNavigate();
  const location = useLocation();
  const currentRedirect = `${location.pathname}${location.search}`;
  const signInHref = `/signin?redirect=${encodeURIComponent(
    currentRedirect.startsWith('/') ? currentRedirect : '/dashboard'
  )}`;

  const summary = cartSummary || calculateCartTotalsPaise(cart);
  const totalItems = summary.totalItems;
  const hasUnavailableItems = summary.hasUnavailableItems;
  const drawerView = getCartDrawerViewState({
    items: cart,
    isLoading: isCartLoading,
    hasLoaded: hasCartLoaded,
    error: cartError,
    isSessionExpired,
  });

  // Close on Escape key press
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isCartOpen) {
        setIsCartOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCartOpen, setIsCartOpen]);

  // Prevent background scrolling when cart is open
  useEffect(() => {
    if (isCartOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isCartOpen]);

  const handleCheckout = () => {
    if (hasUnavailableItems || !drawerView.canProceedToCheckout) return;
    setIsCartOpen(false);
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/signin?redirect=/checkout');
    } else {
      navigate('/checkout');
    }
  };

  const handleRetryCart = () => {
    if (isCartLoading || !fetchCart) return;
    void fetchCart();
  };

  const handleExplore = () => {
    setIsCartOpen(false);
    navigate('/dashboard');
  };

  return (
    <>
      {/* Backdrop */}
      <div
        onClick={closeCart}
        className={`fixed inset-0 bg-black/50 backdrop-blur-xs z-50 transition-opacity duration-300 ease-in-out ${
          isCartOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        aria-hidden={!isCartOpen}
      />

      {/* Drawer Container */}
      <aside
        className={`fixed top-0 right-0 h-full w-full max-w-[420px] bg-[#FFF9EE] text-[#5C5140] z-50 shadow-2xl flex flex-col transform transition-transform duration-300 ease-in-out ${
          isCartOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
        role="dialog"
        aria-label="Shopping Cart"
      >
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-[#5C5140]/15 bg-[#FFF9EE]">
          <div className="flex items-center gap-3">
            <h2 className="text-[22px] font-serif font-bold text-[#3A332B] tracking-tight">
              Your Basket
            </h2>
            {(drawerView.showItems || drawerView.showEmpty) && (
              <span className="bg-[#5C5140]/10 text-[#5C5140] text-[13px] font-semibold px-2.5 py-0.5 rounded-full">
                {totalItems} {totalItems === 1 ? 'item' : 'items'}
              </span>
            )}
          </div>

          <button
            onClick={closeCart}
            aria-label="Close cart"
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[#E8E1D3] text-[#5C5140] hover:text-[#3A332B] transition-colors cursor-pointer"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 flex flex-col gap-4">
          {drawerView.showErrorBanner && (
            <div
              role="alert"
              data-testid="cart-error-banner"
              className="rounded-lg border border-[#E8BEB7] bg-[#FCECE9] px-3.5 py-2.5 text-[13px] text-[#9A3424] flex items-center justify-between gap-3"
            >
              <span className="leading-snug">{cartError}</span>
              {drawerView.recoveryAction === 'sign_in' ? (
                <Link
                  to={signInHref}
                  onClick={closeCart}
                  className="shrink-0 rounded-md bg-[#5C5140] px-3 py-1.5 text-[12px] font-medium text-[#FFF9EE] hover:bg-[#3A332B] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-1"
                >
                  Sign in again
                </Link>
              ) : (
                <button
                  type="button"
                  disabled={isCartLoading}
                  onClick={handleRetryCart}
                  className="shrink-0 rounded-md border border-[#9A3424]/40 bg-white px-2.5 py-1 text-[12px] font-medium text-[#9A3424] hover:bg-[#FAF4E8] disabled:opacity-60 cursor-pointer"
                >
                  {isCartLoading ? 'Retrying...' : 'Retry'}
                </button>
              )}
            </div>
          )}

          {drawerView.itemsUnconfirmed && (
            <div
              role="status"
              aria-live="polite"
              data-testid="cart-unconfirmed-notice"
              className="rounded-lg border border-[#E8D2A6] bg-[#FDF5E6] px-3.5 py-2 text-[12px] text-[#6B4A00]"
            >
              {isCartLoading
                ? 'Refreshing your basket — displayed items are not yet confirmed.'
                : 'Displayed items are unconfirmed until your basket refreshes successfully.'}
            </div>
          )}

          {drawerView.showLoading ? (
            <div
              role="status"
              aria-live="polite"
              data-testid="cart-loading-state"
              className="flex flex-col items-center justify-center h-full text-center py-12 gap-3"
            >
              <div className="w-8 h-8 rounded-full border-2 border-[#DBD0BC] border-t-[#5C5140] animate-spin" />
              <p className="text-[14px] text-[#5C5140]">Loading your basket...</p>
            </div>
          ) : drawerView.showEmpty ? (
            <div
              data-testid="cart-empty-state"
              className="flex flex-col items-center justify-center h-full text-center py-12"
            >
              <div className="w-16 h-16 rounded-full bg-[#E8E1D3]/50 flex items-center justify-center text-[#5C5140] mb-4">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="9" cy="21" r="1"></circle>
                  <circle cx="20" cy="21" r="1"></circle>
                  <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path>
                </svg>
              </div>
              <h3 className="font-serif text-[20px] font-semibold text-[#3A332B] mb-1">
                Your basket is empty
              </h3>
              <p className="text-[14px] text-[#5C5140]/70 max-w-[240px] mb-6">
                Discover handcrafted treasures from talented artisans across India.
              </p>
              <button
                onClick={handleExplore}
                className="px-6 py-3 bg-[#5C5140] text-[#FFF9EE] rounded-[10px] text-[14px] font-medium hover:bg-[#3A332B] transition-colors cursor-pointer active:scale-95 shadow-xs"
              >
                Shop the Collection →
              </button>
            </div>
          ) : drawerView.showItems ? (
            cart.map((item) => {
              const product = item.product || {};
              const productId = item.productId || product.id;
              const lineKey = item.cartItemId || item.id;
              const unitPaise = Number.isInteger(item.unitPricePaise)
                ? item.unitPricePaise
                : priceToPaise(item.unitPrice ?? product.price);
              const linePaise = Number.isInteger(item.lineTotalPaise)
                ? item.lineTotalPaise
                : unitPaise * item.qty;
              const variantLabel = formatVariantLabel(item.variant);
              const isAvailable = item.isAvailable !== false;
              const maxStock = Number.isInteger(item.availableStock)
                ? item.availableStock
                : Number(product.pStock ?? 0);
              const isLegacyPreorder =
                product.inventoryMode === 'LEGACY' && Boolean(product.isPre);
              const canIncrement =
                isAvailable &&
                item.qty < 1000 &&
                (isLegacyPreorder || item.qty < maxStock);

              const handleDecrement = () => {
                if (!isAvailable && maxStock > 0 && item.qty > maxStock) {
                  updateQuantity(lineKey, Math.min(item.qty - 1, maxStock), item.variantId);
                  return;
                }
                updateQuantity(lineKey, item.qty - 1, item.variantId);
              };

              return (
                <div
                  key={lineKey}
                  data-testid={`cart-line-${lineKey}`}
                  className={`flex gap-4 p-3.5 bg-white rounded-xl border shadow-xs transition-all ${
                    isAvailable
                      ? 'border-[#E8E1D3] hover:border-[#5C5140]/30'
                      : 'border-[#9A3424]/35 bg-[#FDF5F3]'
                  }`}
                >
                  {/* Thumbnail */}
                  <Link
                    to={productId ? `/product/${productId}` : '/dashboard'}
                    onClick={closeCart}
                    className="w-20 h-20 rounded-lg overflow-hidden bg-[#FFF9EE] shrink-0 border border-[#E8E1D3]"
                  >
                    <img
                      src={
                        buildOptimizedImageUrl(product.imgs?.[0], 'INVENTORY_THUMBNAIL') ||
                        'https://via.placeholder.com/150'
                      }
                      alt={product.name || 'Product'}
                      className={`w-full h-full object-cover hover:scale-105 transition-transform duration-300 ${
                        !isAvailable ? 'opacity-65 grayscale-[25%]' : ''
                      }`}
                    />
                  </Link>

                  {/* Info + Controls */}
                  <div className="flex-1 flex flex-col justify-between min-w-0">
                    <div>
                      <Link
                        to={productId ? `/product/${productId}` : '/dashboard'}
                        onClick={closeCart}
                        className="font-medium text-[#3A332B] text-[14px] line-clamp-2 hover:underline leading-snug"
                      >
                        {product.name || 'Handmade Item'}
                      </Link>
                      {variantLabel && (
                        <p className="text-[12px] font-medium text-[#5C5140] mt-0.5">
                          {variantLabel}
                        </p>
                      )}
                      <p className="text-[12px] text-[#5C5140]/70 mt-0.5">
                        {formatPaiseToInr(unitPaise)} each
                      </p>
                      {!isAvailable && (
                        <p className="text-[11px] font-medium text-[#9A3424] bg-[#9A3424]/10 border border-[#9A3424]/20 rounded-md px-2 py-1 mt-1.5">
                          {item.unavailableReason || 'Currently unavailable. Please remove this item.'}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between mt-3 pt-2 border-t border-gray-100">
                      {/* Quantity Controls */}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleDecrement}
                          className="w-6 h-6 rounded-md border border-[#E8E1D3] bg-[#FDFBF7] flex items-center justify-center text-[#5C5140] hover:bg-[#E8E1D3] transition-colors font-bold text-[14px] leading-none cursor-pointer"
                          aria-label="Decrease quantity"
                        >
                          −
                        </button>
                        <span className="text-[13px] font-semibold text-[#3A332B] w-5 text-center">
                          {item.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQuantity(lineKey, item.qty + 1, item.variantId)}
                          disabled={!canIncrement}
                          title={!canIncrement ? 'Maximum available quantity reached' : 'Increase quantity'}
                          className={`w-6 h-6 rounded-md border border-[#E8E1D3] bg-[#FDFBF7] flex items-center justify-center text-[#5C5140] transition-colors font-bold text-[14px] leading-none ${
                            canIncrement
                              ? 'hover:bg-[#E8E1D3] cursor-pointer'
                              : 'opacity-35 cursor-not-allowed'
                          }`}
                          aria-label="Increase quantity"
                        >
                          +
                        </button>
                      </div>

                      {/* Total & Remove */}
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-[#3A332B] text-[14px]">
                          {formatPaiseToInr(linePaise)}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeFromCart(lineKey, item.variantId)}
                          className="text-[12px] text-red-500 hover:text-red-700 hover:underline transition-colors cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          ) : null}
        </div>

        {/* Drawer Footer */}
        {drawerView.showItems && (
          <div className="p-6 border-t border-[#5C5140]/15 bg-white flex flex-col gap-3">
            <div className="flex justify-between items-center text-[15px]">
              <span className="text-[#5C5140]/80">Subtotal</span>
              <span className="font-bold text-[#3A332B] text-[20px] font-serif">
                {summary.subtotalFormatted}
              </span>
            </div>
            <p className="text-[11px] text-[#5C5140]/70 -mt-1">
              ₹50 flat shipping calculated at checkout.
            </p>

            {hasUnavailableItems && (
              <div className="text-[12px] text-[#9A3424] bg-[#9A3424]/10 border border-[#9A3424]/20 rounded-lg px-3 py-2">
                Please remove or adjust unavailable items in your basket before proceeding to checkout.
              </div>
            )}

            <button
              type="button"
              data-testid="cart-checkout-button"
              onClick={handleCheckout}
              disabled={hasUnavailableItems || !drawerView.canProceedToCheckout}
              className={`w-full mt-2 py-3.5 rounded-[10px] font-medium text-[15px] flex items-center justify-center gap-2 transition-all shadow-md ${
                hasUnavailableItems || !drawerView.canProceedToCheckout
                  ? 'bg-[#DBD0BC] text-[#5C5140]/60 cursor-not-allowed'
                  : 'bg-[#5F5444] hover:bg-[#3A332B] text-[#FFF9EE] active:scale-[0.98] cursor-pointer'
              }`}
            >
              <span>
                {isCartLoading
                  ? 'Refreshing Basket...'
                  : drawerView.itemsUnconfirmed
                    ? 'Retry Basket to Continue'
                    : 'Proceed to Checkout'}
              </span>
              {drawerView.canProceedToCheckout && !hasUnavailableItems && (
                <span className="text-lg leading-none">→</span>
              )}
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
