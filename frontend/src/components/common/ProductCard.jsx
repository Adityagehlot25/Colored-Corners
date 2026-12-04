import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCart } from '../../context/CartContext';
import { buildOptimizedImageUrl } from '../../utils/mediaDelivery';
import { getCardDisplayState } from '../../utils/storefrontVariants';

/**
 * ProductCard
 *
 * Boutique product card component matching Figma specifications:
 * - Outer card: 300px × 463px, gap: 16px, sits on #FFF9EE background
 * - Product image container: 300px × 300px, rounded-[12px], border: 1px solid #DBD0BC
 * - Details container: 300px × 147px, gap: 36px
 * - CTA button: 300px × 51px, rounded-[12px], bg: #DBD0BC
 * - Supports legacy items, simple variant-managed items (defaultVariantId),
 *   configurable variant items (Select Options -> ProductDetail), and sold-out states.
 */
export default function ProductCard({
  product,
  id: propId,
  _id: propUnderscoreId,
  name: propName,
  title: propTitle,
  price: propPrice,
  originalPrice: propOriginalPrice,
  mrp: propMrp,
  image: propImage,
  imgs: propImgs,
  pStock: propStock,
  stock: propStockAlt,
  cartQuantity,
  onAddToCart,
  onIncrement,
  onDecrement,
  onUpdateQuantity,
  onClick,
  className = '',
}) {
  const navigate = useNavigate();

  // Safely hook into CartContext
  const cartCtx = useCart();

  const {
    cart,
    addToCart: ctxAddToCart,
    updateQuantity: ctxUpdateQuantity,
    removeFromCart: ctxRemoveFromCart,
  } = cartCtx || {};

  // Resolve product fields for backwards compatibility with any prop format
  const resolvedProduct = product || {};
  const id = resolvedProduct.id ?? resolvedProduct._id ?? propId ?? propUnderscoreId;
  const name = resolvedProduct.name ?? resolvedProduct.title ?? propName ?? propTitle ?? 'Handcrafted Item';
  const price = resolvedProduct.price ?? propPrice ?? 0;
  const originalPrice =
    resolvedProduct.inventoryMode === 'VARIANT'
      ? undefined
      : resolvedProduct.originalPrice ?? resolvedProduct.mrp ?? propOriginalPrice ?? propMrp;

  // Resolve thumbnail image with safe fallback
  const rawImgs = resolvedProduct.imgs ?? propImgs;
  const rawImg = resolvedProduct.image ?? propImage;
  const displayImage = Array.isArray(rawImgs) && rawImgs.length > 0
    ? rawImgs[0]
    : typeof rawImg === 'string' && rawImg
      ? rawImg
      : 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=600&q=80';

  const productPayload = {
    id,
    _id: id,
    name,
    price,
    originalPrice,
    mrp: originalPrice,
    image: displayImage,
    imgs: Array.isArray(rawImgs) ? rawImgs : [displayImage],
    pStock: resolvedProduct.pStock ?? propStock ?? propStockAlt,
    stock: resolvedProduct.stock ?? propStockAlt ?? propStock,
    ...resolvedProduct,
  };

  const cardState = getCardDisplayState(productPayload, cart || []);
  const {
    priceDisplay,
    stock,
    isOutOfStock,
    actionMode,
    defaultVariantId,
    matchingCartLine,
  } = cardState;
  const isLegacyPreorder =
    productPayload.inventoryMode !== 'VARIANT' && Boolean(productPayload.isPre);

  // Local fallback state if used outside CartProvider and without controlled props
  const [localQty, setLocalQty] = useState(0);
  const contextQty = matchingCartLine ? (matchingCartLine.qty ?? matchingCartLine.quantity ?? 0) : 0;

  // Controlled prop > Context qty > Local state fallback
  const quantity = typeof cartQuantity === 'number'
    ? cartQuantity
    : cartCtx !== undefined
      ? contextQty
      : localQty;

  // Card click navigates to /product/:id unless custom onClick is provided
  const handleCardClick = (e) => {
    if (onClick) {
      onClick(e, productPayload);
    } else if (id) {
      navigate(`/product/${id}`);
    }
  };

  const handleSelectOptions = (e) => {
    e.stopPropagation();
    handleCardClick(e);
  };

  // Cart actions: stopPropagation guarantees clicking buttons never navigates
  const handleAdd = (e) => {
    e.stopPropagation();
    if (isOutOfStock || actionMode !== 'DIRECT_ADD') return;

    const nextQty = 1;
    setLocalQty(nextQty);

    if (onAddToCart) {
      onAddToCart(productPayload, defaultVariantId);
    } else if (onUpdateQuantity) {
      onUpdateQuantity(id, nextQty, defaultVariantId);
    } else if (onIncrement) {
      onIncrement(productPayload, defaultVariantId);
    } else if (ctxAddToCart) {
      ctxAddToCart(productPayload, 1, defaultVariantId);
    }
  };

  const handleIncrement = (e) => {
    e.stopPropagation();
    if (!isLegacyPreorder && quantity >= stock) return;

    const nextQty = quantity + 1;
    setLocalQty(nextQty);
    const lineTarget = matchingCartLine?.cartItemId || id;

    if (onIncrement) {
      onIncrement(productPayload, defaultVariantId);
    } else if (onUpdateQuantity) {
      onUpdateQuantity(lineTarget, nextQty, defaultVariantId);
    } else if (ctxUpdateQuantity) {
      ctxUpdateQuantity(lineTarget, nextQty, defaultVariantId);
    }
  };

  const handleDecrement = (e) => {
    e.stopPropagation();
    if (quantity <= 0) return;

    const nextQty = quantity - 1;
    setLocalQty(nextQty);
    const lineTarget = matchingCartLine?.cartItemId || id;

    if (onDecrement) {
      onDecrement(productPayload, defaultVariantId);
    } else if (onUpdateQuantity) {
      onUpdateQuantity(lineTarget, nextQty, defaultVariantId);
    } else if (cartCtx) {
      if (nextQty <= 0) {
        if (ctxRemoveFromCart) {
          ctxRemoveFromCart(lineTarget, defaultVariantId);
        } else if (ctxUpdateQuantity) {
          ctxUpdateQuantity(lineTarget, 0, defaultVariantId);
        }
      } else if (ctxUpdateQuantity) {
        ctxUpdateQuantity(lineTarget, nextQty, defaultVariantId);
      }
    }
  };

  const maxReached = !isLegacyPreorder && quantity >= stock;

  return (
    <div
      role="group"
      aria-label={name}
      onClick={handleCardClick}
      className={`flex flex-col gap-[16px] w-[300px] h-[463px] shrink-0 cursor-pointer group select-none ${className}`}
    >
      {/* 1.1 Product Image Container (300px × 300px) */}
      <div className="relative w-[300px] h-[300px] rounded-[12px] border border-[#DBD0BC] bg-[#E1E1D7] pt-[8px] pr-[10px] pb-[8px] pl-[10px] overflow-hidden flex items-center justify-center shrink-0">
        <img
          src={buildOptimizedImageUrl(displayImage, 'CATALOGUE_CARD')}
          alt={name}
          className={`w-full h-full object-cover rounded-[8px] transition-transform duration-500 group-hover:scale-[1.03] ${
            isOutOfStock ? 'opacity-70 grayscale-[30%]' : ''
          }`}
          onError={(e) => {
            e.currentTarget.src =
              'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=600&q=80';
          }}
          loading="lazy"
        />

        {/* Out-of-Stock Sold Out Badge */}
        {isOutOfStock && (
          <span className="absolute top-3 right-3 bg-[#5C5140] text-[#FFF9EE] text-[11px] font-inter font-semibold tracking-wider uppercase px-2.5 py-1 rounded-[6px] shadow-sm select-none pointer-events-none z-10">
            Sold Out
          </span>
        )}
      </div>

      {/* 1.2 Details Container (300px × 147px, gap: 36px) */}
      <div className="flex flex-col justify-between w-[300px] h-[147px] shrink-0">
        {/* 1.2.1 Text Container (300px × 60px, gap: 12px) */}
        <div className="flex flex-col justify-between w-[300px] h-[60px]">
          {/* Product Name */}
          <h3
            className="w-full font-inter font-semibold text-[20px] leading-none tracking-[-0.03em] text-[#222222] truncate m-0 p-0 antialiased group-hover:text-[#5C5140] transition-colors"
            title={name}
          >
            {name}
          </h3>

          {/* Price Row */}
          <div className="flex items-center gap-[12px] w-full h-[24px]">
            <span className="font-inter font-semibold text-[20px] leading-none tracking-[-0.03em] text-[#222222] antialiased">
              {priceDisplay}
            </span>

            {originalPrice !== undefined && originalPrice !== null && (
              <span className="font-inter font-semibold text-[20px] leading-none tracking-[-0.03em] text-[#0000008A] line-through antialiased">
                ₹{Number(originalPrice).toLocaleString('en-IN')}
              </span>
            )}
          </div>
        </div>

        {/* 1.2.2 CTA Container (300px × 51px, 36px below text container) */}
        <div
          className="relative w-[300px] h-[51px] rounded-[12px] bg-[#DBD0BC] overflow-hidden shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {actionMode === 'SOLD_OUT' ? (
            <button
              type="button"
              disabled
              className="w-full h-full flex items-center justify-center bg-[#DBD0BC]/70 text-[#222222]/50 font-['Inter_Display',_Inter,_sans-serif] text-[16px] font-normal tracking-[-0.03em] cursor-not-allowed select-none"
            >
              Out of Stock
            </button>
          ) : actionMode === 'SELECT_OPTIONS' ? (
            <button
              type="button"
              onClick={handleSelectOptions}
              className="w-full h-full flex items-center justify-center px-[24px] py-[16px] font-['Inter_Display',_Inter,_sans-serif] font-normal text-[16px] leading-none tracking-[-0.03em] text-[#222222] hover:bg-[#cabaa3] active:scale-[0.98] transition-all duration-200 cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5C5140]"
            >
              Select Options
            </button>
          ) : (
            <>
              {/* 1. Add to Cart View (Visible when qty === 0) */}
              <button
                type="button"
                onClick={handleAdd}
                className="absolute inset-0 w-full h-full flex items-center justify-center px-[24px] py-[16px] font-['Inter_Display',_Inter,_sans-serif] font-normal text-[16px] leading-none tracking-[-0.03em] text-[#222222] hover:bg-[#cabaa3] active:scale-[0.98] transition-all duration-300 ease-in-out cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#5C5140]"
                style={{
                  opacity: quantity === 0 ? 1 : 0,
                  transform: quantity === 0 ? 'scale(1)' : 'scale(0.95)',
                  pointerEvents: quantity === 0 ? 'auto' : 'none',
                }}
              >
                Add to Cart
              </button>

              {/* 2. Quantity Stepper View (- qty +) (Morphs in when qty > 0) */}
              <div
                className="absolute inset-0 w-full h-full flex items-center justify-between px-3 transition-all duration-300 ease-in-out"
                style={{
                  opacity: quantity > 0 ? 1 : 0,
                  transform: quantity > 0 ? 'scale(1)' : 'scale(0.95)',
                  pointerEvents: quantity > 0 ? 'auto' : 'none',
                }}
              >
                {/* Decrement Button */}
                <button
                  type="button"
                  onClick={handleDecrement}
                  aria-label="Decrease quantity"
                  className="w-[36px] h-[36px] rounded-[8px] flex items-center justify-center text-[#222222] hover:bg-[#cabaa3] active:scale-90 transition-all cursor-pointer font-medium text-[20px] select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140]"
                >
                  −
                </button>

                {/* Current Quantity */}
                <span className="font-inter font-semibold text-[17px] leading-none text-[#222222] select-none min-w-[32px] text-center">
                  {quantity}
                </span>

                {/* Increment Button (capped at stock) */}
                <button
                  type="button"
                  onClick={handleIncrement}
                  disabled={maxReached}
                  title={maxReached ? 'Max stock reached' : 'Increase quantity'}
                  aria-label="Increase quantity"
                  className={`w-[36px] h-[36px] rounded-[8px] flex items-center justify-center text-[#222222] transition-all select-none text-[20px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] ${
                    maxReached
                      ? 'opacity-30 cursor-not-allowed'
                      : 'hover:bg-[#cabaa3] active:scale-90 cursor-pointer'
                  }`}
                >
                  +
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export { ProductCard };
