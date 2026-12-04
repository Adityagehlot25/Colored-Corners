import { useCallback, useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import SizeSelector from '../components/SizeSelector';
import StarRating from '../components/StarRating';
import ProductReviews from '../components/ProductReviews';
import { useCart } from '../context/CartContext';
import { isProductReviewsEnabled } from '../config/featureFlags';
import { buildOptimizedImageUrl } from '../utils/mediaDelivery';
import { findCartLineForTarget, formatInrPrice } from '../utils/cartHelpers';
import {
  classifyStorefrontProduct,
  deriveVariantOptions,
  extractAdditionalProductDetails,
  findInitialVariantSelection,
  getOptionAvailabilityStatus,
  resolveSelectedVariant,
} from '../utils/storefrontVariants';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';
const reviewsEnabled = isProductReviewsEnabled();

export default function ProductDetail() {
  const { id } = useParams();
  const cartCtx = useCart();
  const {
    cart,
    addToCart,
    updateQuantity,
    removeFromCart,
    fetchCart,
  } = cartCtx || {};

  // Product & Image States
  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selectedImage, setSelectedImage] = useState('');

  // Zoom on hover state
  const [zoomPos, setZoomPos] = useState({ x: 50, y: 50 });
  const [isHovered, setIsHovered] = useState(false);

  // Variant selections
  const [selectedColor, setSelectedColor] = useState('');
  const [selectedSize, setSelectedSize] = useState('');

  // Local quantity fallback when rendered outside CartProvider
  const [localQtyByTarget, setLocalQtyByTarget] = useState({});

  // Live product stats (averageRating & totalReviews)
  const [productStats, setProductStats] = useState({
    averageRating: 0,
    totalReviews: 0,
  });

  // Always reset scroll to the very top when navigating to a product
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [id]);

  const applyFetchedProduct = useCallback((data, { preserveSelection = false } = {}) => {
    setProduct(data);
    const firstImg = data.imgs?.[0] || data.image || '';
    setSelectedImage((prev) =>
      preserveSelection && prev && Array.isArray(data.imgs) && data.imgs.includes(prev)
        ? prev
        : firstImg
    );

    if (reviewsEnabled) {
      const avg =
        data.averageRating !== undefined && data.averageRating !== null
          ? Number(data.averageRating)
          : data.average_rating !== undefined && data.average_rating !== null
            ? Number(data.average_rating)
            : 0;
      const count =
        data.totalReviews !== undefined && data.totalReviews !== null
          ? Number(data.totalReviews)
          : data.review_count !== undefined && data.review_count !== null
            ? Number(data.review_count)
            : 0;
      setProductStats({ averageRating: avg, totalReviews: count });
    }

    if (!preserveSelection) {
      const initial = findInitialVariantSelection(data);
      setSelectedColor(initial.selectedColor);
      setSelectedSize(initial.selectedSize);
    }
  }, []);

  const refreshAuthoritativeProduct = useCallback(async () => {
    if (!id) return;
    try {
      const res = await axios.get(`${backendUrl}/products/${id}`);
      if (res.data) {
        applyFetchedProduct(res.data, { preserveSelection: true });
      }
    } catch (err) {
      if (err.response?.status === 404) {
        setProduct(null);
      }
    }
  }, [id, applyFetchedProduct]);

  // 1. Fetch Product by ID
  useEffect(() => {
    let ignore = false;
    const fetchProduct = async () => {
      setLoading(true);
      setProduct(null);
      setSelectedColor('');
      setSelectedSize('');
      try {
        const res = await axios.get(`${backendUrl}/products/${id}`);
        if (!ignore && res.data) {
          applyFetchedProduct(res.data, { preserveSelection: false });
        }
      } catch (err) {
        if (!ignore) {
          console.error('Error fetching product:', err);
          setProduct(null);
        }
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    };

    if (id) {
      fetchProduct();
    }

    return () => {
      ignore = true;
    };
  }, [id, applyFetchedProduct]);

  // Zoom on hover mouse handler
  const handleMouseMove = (e) => {
    const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((e.clientX - left) / width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - top) / height) * 100));
    setZoomPos({ x, y });
  };

  // Derive variant options, resolved selection, price, availability, and cart sync
  const productType = classifyStorefrontProduct(product);
  const { colors: availableColors, sizes: availableSizes } = deriveVariantOptions(product);
  const selectionResolution = resolveSelectedVariant(product, {
    selectedColor,
    selectedSize,
  });
  const matchedVariant = selectionResolution.matchedVariant;
  const selectionStatus = selectionResolution.status;

  const isVariantProduct = productType !== 'LEGACY';
  const activeVariantId = isVariantProduct ? matchedVariant?.id ?? null : null;
  const targetKey = `${id || ''}::${activeVariantId || 'LEGACY'}`;

  const matchingCartLine =
    product && (productType === 'LEGACY' || matchedVariant)
      ? findCartLineForTarget(cart || [], {
          productId: product.id,
          variantId: activeVariantId,
        })
      : null;

  const contextQty = matchingCartLine ? (matchingCartLine.qty ?? matchingCartLine.quantity ?? 0) : 0;
  const localQty = localQtyByTarget[targetKey] || 0;
  const quantity = cartCtx !== undefined ? contextQty : localQty;

  const stock = isVariantProduct
    ? Number(matchedVariant?.availableStock ?? 0)
    : Number(product?.availableStock ?? product?.pStock ?? product?.stock ?? 0);
  const isLegacyPreorder = !isVariantProduct && Boolean(product?.isPre);

  const isProductSoldOut = isVariantProduct
    ? Boolean(product?.isSoldOut) ||
      product?.status === 'OUT_OF_STOCK' ||
      product?.hasEnabledVariants === false ||
      Number(product?.availableStock ?? 0) <= 0
    : Boolean(product?.isSoldOut) ||
      product?.status === 'OUT_OF_STOCK' ||
      (!isLegacyPreorder && stock <= 0);

  const canPurchaseSelected =
    selectionStatus === 'IN_STOCK' &&
    (!isVariantProduct || Boolean(matchedVariant));

  // Price display synchronized with variant selection
  let priceDisplayText = formatInrPrice(product?.price ?? 0);
  if (isVariantProduct && product) {
    if (matchedVariant) {
      priceDisplayText = formatInrPrice(matchedVariant.price);
    } else if (product.hasPriceRange) {
      priceDisplayText = `From ${formatInrPrice(product.minPrice)}`;
    } else {
      priceDisplayText = formatInrPrice(product.price);
    }
  }

  // Cart Actions
  const handleAdd = async () => {
    if (!product || !canPurchaseSelected) return;
    if (isVariantProduct && !matchedVariant) return;

    setLocalQtyByTarget((prev) => ({ ...prev, [targetKey]: 1 }));
    if (addToCart) {
      const res = await addToCart(product, 1, activeVariantId);
      if (res && res.ok === false) {
        await refreshAuthoritativeProduct();
      }
    }
  };

  const handleIncrement = async () => {
    if (!product || !canPurchaseSelected) return;
    if (!isLegacyPreorder && quantity >= stock) return;

    const nextQty = quantity + 1;
    setLocalQtyByTarget((prev) => ({ ...prev, [targetKey]: nextQty }));
    const lineTarget = matchingCartLine?.cartItemId || product.id;

    if (updateQuantity) {
      const res = await updateQuantity(lineTarget, nextQty, activeVariantId);
      if (res && res.ok === false) {
        await refreshAuthoritativeProduct();
      }
    }
  };

  const handleDecrement = async () => {
    if (!product || quantity <= 0) return;

    const nextQty = quantity - 1;
    setLocalQtyByTarget((prev) => ({ ...prev, [targetKey]: nextQty }));
    const lineTarget = matchingCartLine?.cartItemId || product.id;

    if (nextQty <= 0) {
      if (removeFromCart) {
        await removeFromCart(lineTarget, activeVariantId);
      } else if (updateQuantity) {
        await updateQuantity(lineTarget, 0, activeVariantId);
      }
    } else if (updateQuantity) {
      const res = await updateQuantity(lineTarget, nextQty, activeVariantId);
      if (res && res.ok === false && fetchCart) {
        await refreshAuthoritativeProduct();
      }
    }
  };

  // Loading State
  if (loading) {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#222222] font-sans flex flex-col">
        <Navbar />
        <div className="max-w-[1280px] w-full mx-auto px-4 xl:px-0 pt-[100px] pb-24">
          <div className="h-4 bg-[#DBD0BC]/40 rounded w-48 mb-[28px] animate-pulse" />
          <div className="flex flex-col lg:flex-row items-start gap-[54px]">
            <div className="w-full max-w-[584px] aspect-square rounded-[12px] bg-[#DBD0BC]/30 animate-pulse shrink-0" />
            <div className="flex-1 flex flex-col gap-6 w-full animate-pulse">
              <div className="h-6 w-24 rounded-full bg-[#DBD0BC]/40" />
              <div className="h-9 w-3/4 bg-[#DBD0BC]/40 rounded" />
              {reviewsEnabled && <div className="h-5 w-32 bg-[#DBD0BC]/30 rounded" />}
              <div className="h-8 w-28 bg-[#DBD0BC]/40 rounded mt-4" />
              <div className="space-y-3 mt-4">
                <div className="h-4 w-full bg-[#DBD0BC]/30 rounded" />
                <div className="h-4 w-5/6 bg-[#DBD0BC]/30 rounded" />
                <div className="h-4 w-4/6 bg-[#DBD0BC]/30 rounded" />
              </div>
              <div className="h-[51px] w-full rounded-[12px] bg-[#DBD0BC]/50 mt-8" />
            </div>
          </div>
        </div>
        <Footer />
      </div>
    );
  }

  // Not Found State
  if (!product) {
    return (
      <div className="min-h-screen bg-[#FFF9EE] text-[#222222] font-sans flex flex-col">
        <Navbar />
        <div className="flex-1 flex flex-col items-center justify-center text-center p-12">
          <h2 className="text-3xl font-serif mb-3 text-[#222222]">Product Not Found</h2>
          <p className="text-[rgba(0,0,0,0.54)] mb-6">
            The item you are looking for may have been removed or is unavailable.
          </p>
          <Link
            to="/dashboard"
            className="px-6 py-3 bg-[#5C5140] text-[#FFF9EE] rounded-[10px] text-[15px] font-medium hover:bg-[#4E4435] transition-colors"
          >
            Return to Marketplace
          </Link>
        </div>
        <Footer />
      </div>
    );
  }

  // Images list (shared parent gallery across all variants)
  const imageList =
    Array.isArray(product.imgs) && product.imgs.length > 0
      ? product.imgs
      : [product.image || 'https://via.placeholder.com/600'];

  const additionalDetails = extractAdditionalProductDetails(product);
  const maxQtyReached = !isLegacyPreorder && quantity >= stock;

  const disabledCtaLabel =
    selectionStatus === 'NONEXISTENT_COMBINATION'
      ? 'Unavailable Combination'
      : selectionStatus === 'ALL_DISABLED'
        ? 'Currently Unavailable'
        : selectionStatus === 'INCOMPLETE_SELECTION'
          ? 'Select Options'
          : 'Out of Stock';

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#222222] font-sans flex flex-col">
      <Navbar />

      {/* 1. Breadcrumbs (100px below Navbar) */}
      <nav
        aria-label="Breadcrumb"
        className="max-w-[1280px] w-full mx-auto px-4 xl:px-0 pt-[100px]"
      >
        <ol className="flex items-center gap-2 flex-wrap font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-none tracking-[-0.03em] text-[#0000008A]">
          <li>
            <Link to="/dashboard" className="hover:text-[#5C5140] transition-colors">
              Home
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          {product.category && (
            <>
              <li>
                <Link
                  to={`/dashboard?category=${encodeURIComponent(product.category)}`}
                  className="hover:text-[#5C5140] transition-colors capitalize"
                >
                  {product.category}
                </Link>
              </li>
              <li aria-hidden="true">/</li>
            </>
          )}
          <li className="text-[#222222] truncate max-w-[300px] sm:max-w-[500px]" aria-current="page">
            {product.name}
          </li>
        </ol>
      </nav>

      {/* 2. Main Product Details Container (28px below Breadcrumb) */}
      <main className="max-w-[1280px] w-full mx-auto px-4 xl:px-0 mt-[28px] mb-[100px] flex flex-col lg:flex-row items-start gap-[54px]">
        {/* --- LEFT COLUMN: Image Gallery + Zoom on Hover --- */}
        <div className="flex flex-col w-full lg:w-[584px] shrink-0">
          {/* Main Selected Image */}
          <div
            onMouseMove={handleMouseMove}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            className="w-full max-w-[584px] aspect-square lg:w-[584px] lg:h-[584px] rounded-[12px] overflow-hidden relative bg-[#EAE6DC] cursor-zoom-in shrink-0 border border-[#DBD0BC]"
          >
            <img
              src={buildOptimizedImageUrl(selectedImage || imageList[0], isHovered ? 'ZOOM' : 'MAIN_PRODUCT')}
              alt={product.name}
              className={`w-full h-full object-cover transition-transform duration-200 ease-out pointer-events-none ${
                isHovered ? 'scale-[1.85]' : 'scale-100'
              }`}
              style={{
                transformOrigin: `${zoomPos.x}% ${zoomPos.y}%`,
              }}
            />

            {/* Out of stock badge */}
            {(isProductSoldOut || selectionStatus === 'SOLD_OUT') && (
              <span className="absolute top-4 right-4 bg-[#5C5140] text-[#FFF9EE] text-[12px] font-inter font-semibold tracking-wider uppercase px-3 py-1 rounded-[6px] shadow-sm pointer-events-none select-none z-10">
                Sold Out
              </span>
            )}
          </div>

          {/* Thumbnail Strip (16px below main image) */}
          {imageList.length > 1 && (
            <div className="mt-[16px] flex items-center gap-[16px] flex-wrap min-h-[108px]">
              {imageList.map((imgSrc, idx) => {
                const isSelected = (selectedImage || imageList[0]) === imgSrc;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedImage(imgSrc)}
                    className={`w-[108px] h-[108px] rounded-[12px] overflow-hidden border-2 cursor-pointer transition-all bg-[#EAE6DC] p-1 ${
                      isSelected
                        ? 'border-[#5C5140] shadow-xs'
                        : 'border-[#22222240] hover:border-[#5C5140]'
                    }`}
                  >
                    <img
                      src={buildOptimizedImageUrl(imgSrc, 'GALLERY_THUMBNAIL')}
                      alt={`${product.name} thumbnail ${idx + 1}`}
                      className="w-full h-full object-cover rounded-[8px]"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* --- RIGHT COLUMN: Details + Variants + CTA --- */}
        <div className="flex flex-col items-start flex-1 self-stretch min-w-0">
          <div className="flex flex-col items-start gap-[36px] self-stretch">
            {/* Name & Description Box */}
            <div className="flex flex-col items-start gap-[24px] self-stretch">
              {/* Category Tag */}
              {product.category && (
                <div className="inline-flex items-center gap-[6px] px-[12px] py-[6px] rounded-full bg-[#DBD0BC]/40 border border-[#5C5140]/20 text-[#5C5140] text-[13px] font-medium leading-none">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#5C5140]" />
                  <span className="capitalize">{product.category}</span>
                </div>
              )}

              {/* Product Name + Ratings */}
              <div className="flex flex-col gap-2 self-stretch">
                <h1 className="self-stretch text-[#222222] font-['Inter_Tight',sans-serif] text-[28px] font-normal leading-[123%] tracking-[-0.84px]">
                  {product.name}
                </h1>

                {reviewsEnabled && (
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <StarRating rating={productStats.averageRating} size={18} />
                    {productStats.totalReviews > 0 ? (
                      <button
                        type="button"
                        onClick={() => {
                          const el = document.getElementById('product-reviews-section');
                          if (el) el.scrollIntoView({ behavior: 'smooth' });
                        }}
                        className="font-['Inter_Display','Inter',sans-serif] text-[14px] text-[rgba(0,0,0,0.65)] hover:text-[#5C5140] hover:underline transition-colors cursor-pointer"
                      >
                        {productStats.averageRating.toFixed(1)} ({productStats.totalReviews}{' '}
                        {productStats.totalReviews === 1 ? 'review' : 'reviews'})
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          const el = document.getElementById('product-reviews-section');
                          if (el) el.scrollIntoView({ behavior: 'smooth' });
                        }}
                        className="font-['Inter_Display','Inter',sans-serif] text-[14px] text-[rgba(0,0,0,0.54)] hover:text-[#5C5140] hover:underline transition-colors cursor-pointer"
                      >
                        No reviews yet
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Product Description */}
              <div className="flex flex-col self-stretch">
                <h3 className="self-stretch text-[#222222] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px]">
                  Product Description
                </h3>
                <p className="self-stretch text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-relaxed tracking-[-0.48px] mt-2 whitespace-pre-line">
                  {product.description ||
                    product.desc ||
                    'Bring comfort and charm to your home with our handcrafted collection, thoughtfully designed for everyday living.'}
                </p>
              </div>
            </div>

            {/* Price & Availability Row */}
            <div className="flex flex-col gap-2 self-stretch">
              <div className="flex items-center gap-3 flex-wrap">
                <span
                  data-testid="product-detail-price"
                  className="text-[#222222] font-['Inter_Tight',sans-serif] text-[28px] font-bold leading-[123%] tracking-[-0.84px]"
                >
                  {priceDisplayText}
                </span>
                {product.inventoryMode !== 'VARIANT' && (product.originalPrice || product.mrp) && (
                  <span className="text-[#0000008A] line-through font-['Inter_Tight',sans-serif] text-[22px] font-semibold leading-[123%] tracking-[-0.66px]">
                    ₹{Number(product.originalPrice || product.mrp).toLocaleString('en-IN')}
                  </span>
                )}
              </div>

              {/* Explicit Availability Feedback */}
              <p
                data-testid="product-detail-availability"
                className={`text-[14px] font-['Inter_Display','Inter',sans-serif] ${
                  selectionStatus === 'IN_STOCK'
                    ? 'text-[#2F5233] font-medium'
                    : 'text-[#9A3424] font-medium'
                }`}
              >
                {selectionStatus === 'IN_STOCK'
                  ? isLegacyPreorder
                    ? 'Available for pre-order'
                    : `In stock (${stock} available)`
                  : selectionStatus === 'SOLD_OUT'
                    ? 'This option is currently sold out.'
                    : selectionStatus === 'NONEXISTENT_COMBINATION'
                      ? 'This colour and size combination is not available. Please choose another option.'
                      : selectionStatus === 'ALL_DISABLED'
                        ? 'This product is currently unavailable.'
                        : 'Select options to check availability.'}
              </p>
            </div>

            {/* Available Colors (Text Labels from Authoritative Variants) */}
            {productType === 'CONFIGURABLE' && availableColors.length > 0 && (
              <div className="flex flex-col gap-[14px] self-stretch">
                <div className="flex items-center gap-2">
                  <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[#222222]">
                    Colour:
                  </span>
                  <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-medium leading-normal tracking-[-0.48px] text-[#5C5140]">
                    {selectedColor || 'Select a colour'}
                  </span>
                </div>

                <div
                  className="flex items-center gap-[12px] flex-wrap"
                  role="radiogroup"
                  aria-label="Select colour"
                >
                  {availableColors.map((colorName) => {
                    const isSelected = selectedColor === colorName;
                    const meta = getOptionAvailabilityStatus(product, {
                      axis: 'color',
                      value: colorName,
                      selectedColor,
                      selectedSize,
                    });
                    const isUnavailableCombo =
                      availableSizes.length > 0 && !meta.existsWithOtherSelection;
                    const isSoldOutOption =
                      !isUnavailableCombo &&
                      (availableSizes.length > 0
                        ? !meta.inStockWithOtherSelection
                        : !meta.anyInStockForOption);

                    return (
                      <button
                        key={colorName}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        aria-label={
                          isUnavailableCombo
                            ? `${colorName} (not available in selected size)`
                            : isSoldOutOption
                              ? `${colorName} (sold out)`
                              : colorName
                        }
                        onClick={() => setSelectedColor(colorName)}
                        className={`px-[16px] py-[10px] rounded-[12px] cursor-pointer transition-all select-none font-['Inter_Display','Inter',sans-serif] text-[15px] text-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-1 ${
                          isSelected
                            ? 'border-2 border-[#5C5140] bg-[rgba(219,208,188,0.45)] font-medium'
                            : isUnavailableCombo
                              ? 'border border-dashed border-[#22222230] opacity-60 hover:border-[#5C5140]'
                              : 'border border-[#22222240] bg-transparent hover:border-[#5C5140]'
                        }`}
                      >
                        <span className={isSoldOutOption ? 'line-through opacity-75' : ''}>
                          {colorName}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Available Sizes */}
            {productType === 'CONFIGURABLE' && availableSizes.length > 0 && (
              <div className="flex flex-col gap-[14px] self-stretch">
                <div className="flex items-center gap-2">
                  <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[#222222]">
                    Size:
                  </span>
                  <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-medium leading-normal tracking-[-0.48px] text-[#5C5140]">
                    {selectedSize || 'Select a size'}
                  </span>
                </div>
                <SizeSelector
                  sizes={availableSizes}
                  selectedSize={selectedSize}
                  onSelectSize={(size) => setSelectedSize(size)}
                  getOptionMeta={(sizeVal) =>
                    getOptionAvailabilityStatus(product, {
                      axis: 'size',
                      value: sizeVal,
                      selectedColor,
                      selectedSize,
                    })
                  }
                />
              </div>
            )}
          </div>

          {/* CTA Section */}
          <div className="mt-[40px] self-stretch">
            <div className="relative h-[51px] w-full rounded-[12px] bg-[#5C5140] overflow-hidden select-none shadow-xs">
              {!canPurchaseSelected ? (
                <button
                  type="button"
                  disabled
                  className="w-full h-full flex items-center justify-center bg-[#5C5140]/60 text-white/70 font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal tracking-[-0.48px] cursor-not-allowed select-none"
                >
                  {disabledCtaLabel}
                </button>
              ) : (
                <>
                  {/* 1. Add to Cart View (Visible when qty === 0) */}
                  <button
                    type="button"
                    onClick={handleAdd}
                    className="absolute inset-0 w-full h-full flex items-center justify-center px-[24px] py-[16px] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-white hover:bg-[#4E4435] active:scale-[0.98] transition-all duration-300 ease-in-out cursor-pointer select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#FFF9EE]"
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
                    className="absolute inset-0 w-full h-full flex items-center justify-between px-6 transition-all duration-300 ease-in-out text-white"
                    style={{
                      opacity: quantity > 0 ? 1 : 0,
                      transform: quantity > 0 ? 'scale(1)' : 'scale(0.95)',
                      pointerEvents: quantity > 0 ? 'auto' : 'none',
                    }}
                  >
                    <button
                      type="button"
                      onClick={handleDecrement}
                      aria-label="Decrease quantity"
                      className="w-[36px] h-[36px] rounded-[8px] flex items-center justify-center text-white hover:bg-white/15 active:scale-90 transition-all cursor-pointer font-medium text-[22px] select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFF9EE]"
                    >
                      −
                    </button>

                    <span className="font-['Inter_Display','Inter',sans-serif] font-semibold text-[17px] leading-none text-white select-none min-w-[32px] text-center">
                      {quantity}
                    </span>

                    <button
                      type="button"
                      onClick={handleIncrement}
                      disabled={maxQtyReached}
                      title={maxQtyReached ? 'Max stock reached' : 'Increase quantity'}
                      aria-label="Increase quantity"
                      className={`w-[36px] h-[36px] rounded-[8px] flex items-center justify-center text-white transition-all select-none text-[22px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#FFF9EE] ${
                        maxQtyReached
                          ? 'opacity-30 cursor-not-allowed'
                          : 'hover:bg-white/15 active:scale-90 cursor-pointer'
                      }`}
                    >
                      +
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Additional Product Details (Phase 3 optional facets) */}
          {additionalDetails.length > 0 && (
            <section
              aria-label="Additional Product Details"
              className="mt-[36px] w-full rounded-[12px] border border-[#E8E1D3] bg-[#FAF4E8] p-5"
            >
              <h3 className="font-['Inter_Display','Inter',sans-serif] text-[15px] font-semibold text-[#3A332B] mb-3">
                Product Details
              </h3>
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3">
                {additionalDetails.map((detail) => (
                  <div key={detail.key} className="min-w-0">
                    <dt className="text-[12px] font-medium uppercase tracking-wider text-[#5C5140]/75">
                      {detail.label}
                    </dt>
                    <dd className="text-[14px] text-[#222222] mt-0.5 break-words">
                      {detail.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      </main>

      {/* Customer Reviews Section */}
      {reviewsEnabled && (
        <ProductReviews
          productId={id}
          productName={product.name}
          initialAverageRating={productStats.averageRating}
          initialReviewCount={productStats.totalReviews}
          onStatsUpdate={(newStats) => {
            setProductStats({
              averageRating: Number(newStats.averageRating) || 0,
              totalReviews: Number(newStats.totalReviews) || 0,
            });
          }}
        />
      )}

      <Footer />
    </div>
  );
}
