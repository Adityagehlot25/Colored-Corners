import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import SizeSelector from '../components/SizeSelector';
import { useCart } from '../context/CartContext';
import toast from 'react-hot-toast';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

// Default mockup variant colors & sizes for Beddings if not provided by backend
const DEFAULT_BEDDINGS_COLORS = [
  { name: 'Purple', hex: '#8C7CFF' },
  { name: 'Pink', hex: '#D099B3' },
  { name: 'Green', hex: '#A4E575' },
];

const DEFAULT_BEDDINGS_SIZES = [
  'Single (90 × 100 in)',
  'Double (108 × 108 in)',
  'Queen (90 × 108 in)',
  'King (108 × 108 in)',
];

export default function ProductDetail() {
  const { id } = useParams();
  const cartCtx = useCart();
  const {
    cart,
    addToCart,
    updateQuantity,
    removeFromCart,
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

  // Local quantity fallback
  const [localQty, setLocalQty] = useState(0);

  // Reviews States
  const [reviews, setReviews] = useState([]);
  const [visibleCount, setVisibleCount] = useState(3);
  const [newRating, setNewRating] = useState(5);
  const [newComment, setNewComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  // 1. Fetch Product by ID
  useEffect(() => {
    let ignore = false;
    const fetchProduct = async () => {
      setLoading(true);
      try {
        const res = await axios.get(`${backendUrl}/products/${id}`);
        if (!ignore && res.data) {
          const data = res.data;
          setProduct(data);
          const firstImg = data.imgs?.[0] || data.image || '';
          setSelectedImage(firstImg);

          // Initialize color
          const colors = data.colors || data.facets?.colors || (data.category === 'Beddings' ? DEFAULT_BEDDINGS_COLORS : null);
          if (colors && colors.length > 0) {
            const firstColor = typeof colors[0] === 'object' ? colors[0].name : colors[0];
            setSelectedColor(firstColor);
          }

          // Initialize size
          const sizes = data.sizes || data.facets?.sizes || (data.category === 'Beddings' ? DEFAULT_BEDDINGS_SIZES : null);
          if (sizes && sizes.length > 0) {
            const firstSize = typeof sizes[0] === 'object' ? sizes[0].value || sizes[0].label : sizes[0];
            setSelectedSize(firstSize);
          }
        }
      } catch (err) {
        if (!ignore) {
          console.error('Error fetching product:', err);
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
  }, [id]);

  // 2. Fetch Reviews
  useEffect(() => {
    let ignore = false;
    const fetchReviews = async () => {
      try {
        const res = await axios.get(`${backendUrl}/reviews/${id}`);
        if (!ignore) {
          setReviews(res.data || []);
        }
      } catch (err) {
        if (!ignore) {
          console.error('Error fetching reviews:', err);
        }
      }
    };

    if (id) {
      fetchReviews();
    }

    return () => {
      ignore = true;
    };
  }, [id]);

  // Zoom on hover mouse handler
  const handleMouseMove = (e) => {
    const { left, top, width, height } = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(100, ((e.clientX - left) / width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - top) / height) * 100));
    setZoomPos({ x, y });
  };

  // Cart quantity sync
  const cartItem = cart?.find((item) => {
    const pId = item?.product?.id ?? item?.product?._id;
    return pId !== undefined && id !== undefined && String(pId) === String(id);
  });
  const contextQty = cartItem ? (cartItem.qty ?? cartItem.quantity ?? 0) : 0;
  const quantity = cartCtx !== undefined ? contextQty : localQty;

  const stock = product?.pStock ?? product?.stock ?? 999;
  const isOutOfStock = stock <= 0;

  // Cart Actions
  const handleAdd = () => {
    if (isOutOfStock) return;
    setLocalQty(1);
    if (addToCart && product) {
      const payload = {
        ...product,
        selectedColor,
        selectedSize,
      };
      addToCart(payload, 1);
    }
  };

  const handleIncrement = () => {
    if (quantity >= stock) return;
    const nextQty = quantity + 1;
    setLocalQty(nextQty);
    if (updateQuantity && product) {
      updateQuantity(product.id, nextQty);
    }
  };

  const handleDecrement = () => {
    if (quantity <= 0) return;
    const nextQty = quantity - 1;
    setLocalQty(nextQty);
    if (product) {
      if (nextQty <= 0) {
        if (removeFromCart) {
          removeFromCart(product.id);
        } else if (updateQuantity) {
          updateQuantity(product.id, 0);
        }
      } else if (updateQuantity) {
        updateQuantity(product.id, nextQty);
      }
    }
  };

  // Review submission
  const submitReview = async () => {
    if (newRating < 1 || newRating > 5) {
      toast.error('Please select a rating between 1 and 5');
      return;
    }

    setSubmittingReview(true);
    try {
      await axios.post(
        `${backendUrl}/reviews/${id}/add`,
        {
          rating: newRating,
          comment: newComment || null,
        },
        {
          headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
        }
      );
      toast.success('Review submitted successfully!');
      setNewRating(5);
      setNewComment('');

      const res = await axios.get(`${backendUrl}/reviews/${id}`);
      setReviews(res.data || []);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to submit review');
    } finally {
      setSubmittingReview(false);
    }
  };

  // Helper for star rating icons
  const renderStarIcons = (filledCount, max = 5) => {
    return (
      <div className="flex items-center gap-[4px]" aria-label={`${filledCount} out of ${max} stars`}>
        {Array.from({ length: max }).map((_, i) => (
          <svg
            key={i}
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill={i < filledCount ? '#F0B550' : '#CBCBCB'}
            xmlns="http://www.w3.org/2000/svg"
          >
            <path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" />
          </svg>
        ))}
      </div>
    );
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
              <div className="h-5 w-32 bg-[#DBD0BC]/30 rounded" />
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
          <p className="text-[rgba(0,0,0,0.54)] mb-6">The item you are looking for may have been removed or is unavailable.</p>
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

  // Images list
  const imageList = Array.isArray(product.imgs) && product.imgs.length > 0
    ? product.imgs
    : [product.image || 'https://via.placeholder.com/600'];

  // Color options
  const availableColors = product.colors || product.facets?.colors || (product.category === 'Beddings' ? DEFAULT_BEDDINGS_COLORS : null);

  // Size options
  const availableSizes = product.sizes || product.facets?.sizes || (product.category === 'Beddings' ? DEFAULT_BEDDINGS_SIZES : null);

  // Rating calculation
  const ratingValue = product.averageRating !== undefined && product.averageRating !== null
    ? Math.round(Number(product.averageRating))
    : product.rating !== undefined && product.rating !== null
      ? Math.round(Number(product.rating))
      : 0;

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
              src={selectedImage || imageList[0]}
              alt={product.name}
              className={`w-full h-full object-cover transition-transform duration-200 ease-out pointer-events-none ${
                isHovered ? 'scale-[1.85]' : 'scale-100'
              }`}
              style={{
                transformOrigin: `${zoomPos.x}% ${zoomPos.y}%`,
              }}
            />

            {/* Out of stock badge */}
            {isOutOfStock && (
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
                      src={imgSrc}
                      alt={`${product.name} thumbnail ${idx + 1}`}
                      className="w-full h-full object-cover rounded-[8px]"
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* --- RIGHT COLUMN: Details + CTA --- */}
        <div className="flex flex-col items-start flex-1 self-stretch">
          {/* Details Group (gap: 40px) */}
          <div className="flex flex-col items-start gap-[40px] self-stretch">
            {/* Name & Description Box (gap: 28px) */}
            <div className="flex flex-col items-start gap-[28px] self-stretch">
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

                {/* Ratings Row */}
                <div className="flex items-center gap-2">
                  {renderStarIcons(ratingValue)}
                  {product.totalReviews > 0 && (
                    <span className="font-['Inter_Display','Inter',sans-serif] text-[14px] text-[rgba(0,0,0,0.54)]">
                      ({product.totalReviews} {product.totalReviews === 1 ? 'review' : 'reviews'})
                    </span>
                  )}
                </div>
              </div>

              {/* Product Description */}
              <div className="flex flex-col self-stretch">
                <h3 className="self-stretch text-[#222222] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px]">
                  Product Description
                </h3>
                <p className="self-stretch text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] mt-2 leading-relaxed">
                  {product.description || product.desc || 'Bring comfort and charm to your home with our handcrafted collection, thoughtfully designed for everyday living.'}
                </p>
              </div>
            </div>

            {/* Price (40px below Description via Details gap) */}
            <div className="flex items-center gap-3 self-stretch">
              <span className="text-[#222222] font-['Inter_Tight',sans-serif] text-[28px] font-bold leading-[123%] tracking-[-0.84px]">
                ₹{Number(product.price || 0).toLocaleString('en-IN')}
              </span>
              {(product.originalPrice || product.mrp) && (
                <span className="text-[#0000008A] line-through font-['Inter_Tight',sans-serif] text-[22px] font-semibold leading-[123%] tracking-[-0.66px]">
                  ₹{Number(product.originalPrice || product.mrp).toLocaleString('en-IN')}
                </span>
              )}
            </div>

            {/* Available Colors / Variants */}
            {availableColors && availableColors.length > 0 && (
              <div className="flex flex-col gap-[14px] self-stretch">
                <div className="flex items-center gap-2">
                  <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[#222222]">
                    Colours:
                  </span>
                  <span className="font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-[rgba(0,0,0,0.54)] capitalize">
                    {selectedColor}
                  </span>
                </div>

                <div className="flex items-center gap-[12px] flex-wrap">
                  {availableColors.map((colorItem) => {
                    const colorName = typeof colorItem === 'object' ? colorItem.name : colorItem;
                    const colorHex = typeof colorItem === 'object' ? colorItem.hex : colorItem;
                    const isSelected = selectedColor === colorName;

                    return (
                      <button
                        key={colorName}
                        type="button"
                        onClick={() => setSelectedColor(colorName)}
                        title={colorName}
                        aria-label={`Select color ${colorName}`}
                        className={`w-[36px] h-[36px] rounded-[8px] cursor-pointer transition-all select-none relative ${
                          isSelected
                            ? 'ring-2 ring-offset-2 ring-[#5C5140] scale-105'
                            : 'hover:scale-105 opacity-90 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: colorHex }}
                      />
                    );
                  })}
                </div>
              </div>
            )}

            {/* Available Sizes */}
            {availableSizes && availableSizes.length > 0 && (
              <div className="flex flex-col gap-[14px] self-stretch">
                <span className="self-stretch text-[#222222] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px]">
                  Size
                </span>
                <SizeSelector
                  sizes={availableSizes}
                  selectedSize={selectedSize}
                  onSelectSize={(size) => setSelectedSize(size)}
                />
              </div>
            )}
          </div>

          {/* CTA Section (48px below Details Group) */}
          <div className="mt-[48px] self-stretch">
            <div className="relative h-[51px] w-full rounded-[12px] bg-[#5C5140] overflow-hidden select-none shadow-xs">
              {isOutOfStock ? (
                /* Disabled Out of Stock state */
                <button
                  type="button"
                  disabled
                  className="w-full h-full flex items-center justify-center bg-[#5C5140]/60 text-white/50 font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal tracking-[-0.48px] cursor-not-allowed select-none"
                >
                  Out of Stock
                </button>
              ) : (
                <>
                  {/* 1. Add to Cart View (Visible when qty === 0) */}
                  <button
                    type="button"
                    onClick={handleAdd}
                    className="absolute inset-0 w-full h-full flex items-center justify-center px-[24px] py-[16px] font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px] text-white hover:bg-[#4E4435] active:scale-[0.98] transition-all duration-300 ease-in-out cursor-pointer select-none"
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
                      className="w-[36px] h-[36px] rounded-[8px] flex items-center justify-center text-white hover:bg-white/15 active:scale-90 transition-all cursor-pointer font-medium text-[22px] select-none"
                    >
                      −
                    </button>

                    <span className="font-['Inter_Display','Inter',sans-serif] font-semibold text-[17px] leading-none text-white select-none min-w-[32px] text-center">
                      {quantity}
                    </span>

                    <button
                      type="button"
                      onClick={handleIncrement}
                      disabled={quantity >= stock}
                      title={quantity >= stock ? 'Max stock reached' : 'Increase quantity'}
                      aria-label="Increase quantity"
                      className={`w-[36px] h-[36px] rounded-[8px] flex items-center justify-center text-white transition-all select-none text-[22px] font-medium ${
                        quantity >= stock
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
        </div>
      </main>

      {/* Customer Reviews Section */}
      <section className="max-w-[1280px] w-full mx-auto px-4 xl:px-0 mb-[100px]">
        <div className="bg-white/60 p-8 sm:p-10 rounded-[16px] border border-[#DBD0BC]">
          <h2 className="text-[24px] font-serif font-bold text-[#222222] mb-6">
            Customer Reviews
          </h2>

          {/* Share Review Form */}
          <div className="mb-10 bg-[#FFF9EE] p-6 rounded-[12px] border border-[#DBD0BC]">
            <h3 className="text-[16px] font-semibold text-[#222222] mb-4">
              Share Your Experience
            </h3>

            {/* Rating selector */}
            <div className="mb-4">
              <label className="block text-[14px] text-[rgba(0,0,0,0.54)] mb-2">
                Your Rating
              </label>
              <div className="flex gap-1">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setNewRating(star)}
                    className="p-0 bg-transparent border-none cursor-pointer hover:scale-110 transition-transform"
                  >
                    <svg
                      width="24"
                      height="24"
                      viewBox="0 0 24 24"
                      fill={star <= newRating ? '#F0B550' : '#CBCBCB'}
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" />
                    </svg>
                  </button>
                ))}
              </div>
            </div>

            {/* Comment input */}
            <div className="mb-4">
              <label className="block text-[14px] text-[rgba(0,0,0,0.54)] mb-2">
                Comment (Optional)
              </label>
              <textarea
                value={newComment}
                onChange={(e) => setNewComment(e.target.value)}
                placeholder="Share your thoughts about this product..."
                className="w-full bg-[#FDFBF7] border border-[#DBD0BC] rounded-[8px] p-3 text-[#222222] placeholder-gray-400 focus:outline-none focus:border-[#5C5140] resize-none text-[15px]"
                rows="4"
              />
            </div>

            <button
              type="button"
              onClick={submitReview}
              disabled={submittingReview}
              className="bg-[#5C5140] text-white px-6 py-2.5 rounded-[8px] font-medium text-[15px] hover:bg-[#4E4435] transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {submittingReview ? 'Submitting...' : 'Submit Review'}
            </button>
          </div>

          {/* Reviews List */}
          <div className="space-y-4">
            {reviews.length === 0 ? (
              <p className="text-[rgba(0,0,0,0.54)] text-center py-8 text-[15px]">
                No reviews yet. Be the first to review!
              </p>
            ) : (
              <>
                {reviews.slice(0, visibleCount).map((review) => (
                  <div
                    key={review.id}
                    className="bg-[#FFF9EE] p-5 rounded-[12px] border border-[#DBD0BC]"
                  >
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="font-semibold text-[#222222] text-[15px]">
                          {review.user?.firstName || 'Verified'} {review.user?.lastName || 'Buyer'}
                        </p>
                        <p className="text-[rgba(0,0,0,0.45)] text-[13px]">
                          {new Date(review.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                      {renderStarIcons(review.rating)}
                    </div>
                    {review.comment && (
                      <p className="text-[#3A332B] mt-2 text-[15px] leading-relaxed">
                        {review.comment}
                      </p>
                    )}
                  </div>
                ))}

                {reviews.length > visibleCount && (
                  <button
                    type="button"
                    onClick={() => setVisibleCount((prev) => prev + 5)}
                    className="w-full mt-4 py-3 text-[#5C5140] hover:text-[#222222] transition-colors border border-[#DBD0BC] rounded-[8px] hover:bg-[#DBD0BC]/20 font-medium text-[14px] cursor-pointer"
                  >
                    Show More ({reviews.length - visibleCount} remaining)
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
