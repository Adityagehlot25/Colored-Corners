import { useState, useEffect, useRef, useCallback } from 'react';
import { Link, useLocation } from 'react-router-dom';
import axios from 'axios';
import StarRating from './StarRating';
import { isProductReviewsEnabled } from '../config/featureFlags';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';
const reviewsEnabled = isProductReviewsEnabled();

/**
 * Safely decodes user id from JWT stored in localStorage
 */
function getCurrentUserId() {
  const token = localStorage.getItem('token');
  if (!token) return null;
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return payload?.id || null;
  } catch {
    return null;
  }
}

/**
 * ProductReviews Component
 * Matching Coloured Corners design language:
 * - Warm cream background #FFF9EE, earthy brown #5C5140, #222222, rgba(0,0,0,0.54)
 * - Stars #F0B550 / #CBCBCB
 * - Rating overview & breakdown progress bars
 * - Sort dropdown (Most Recent, Highest Rated, Lowest Rated)
 * - Top reviews with pagination ("Show More Reviews")
 * - Write / Edit review form with verified purchase detection, validation & instant stats refresh
 */
export default function ProductReviews({
  productId,
  productName = 'Product',
  initialAverageRating = 0,
  initialReviewCount = 0,
  onStatsUpdate,
}) {
  const location = useLocation();
  const currentUserId = getCurrentUserId();
  const isLoggedIn = Boolean(localStorage.getItem('token'));

  // Data states
  const [reviews, setReviews] = useState([]);
  const [summary, setSummary] = useState({
    averageRating: Number(initialAverageRating) || 0,
    totalReviews: Number(initialReviewCount) || 0,
    distribution: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
  });
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState('recent');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [userReview, setUserReview] = useState(null);

  // Form states
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editingReviewId, setEditingReviewId] = useState(null);
  const [ratingInput, setRatingInput] = useState(5);
  const [titleInput, setTitleInput] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  // Sort dropdown state
  const [isSortOpen, setIsSortOpen] = useState(false);
  const sortRef = useRef(null);

  // Re-fetch reviews from page 1 helper (called after submit or delete)
  const reloadReviews = useCallback(async () => {
    if (!reviewsEnabled || !productId) return;
    setLoading(true);
    try {
      const token = localStorage.getItem('token');
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      const res = await axios.get(
        `${backendUrl}/products/${productId}/reviews?page=1&limit=3&sort=${sortBy}`,
        { headers }
      );

      const data = res.data;
      setReviews(data.reviews || []);
      if (data.summary) {
        setSummary(data.summary);
        if (onStatsUpdate) {
          onStatsUpdate({
            averageRating: data.summary.averageRating,
            totalReviews: data.summary.totalReviews,
            average_rating: data.summary.averageRating,
            review_count: data.summary.totalReviews,
          });
        }
      }
      setHasMore(Boolean(data.hasMore));
      setPage(1);
      setUserReview(data.userReview || null);
    } catch (err) {
      console.error('Error fetching reviews:', err);
    } finally {
      setLoading(false);
    }
  }, [productId, sortBy, onStatsUpdate]);

  // Initial fetch on mount or when productId/sortBy changes
  useEffect(() => {
    if (!reviewsEnabled || !productId) return;
    let ignore = false;
    const fetchInitial = async () => {
      setLoading(true);
      try {
        const token = localStorage.getItem('token');
        const headers = token ? { Authorization: `Bearer ${token}` } : {};

        const res = await axios.get(
          `${backendUrl}/products/${productId}/reviews?page=1&limit=3&sort=${sortBy}`,
          { headers }
        );

        if (!ignore) {
          const data = res.data;
          setReviews(data.reviews || []);
          if (data.summary) {
            setSummary(data.summary);
          }
          setHasMore(Boolean(data.hasMore));
          setPage(1);
          setUserReview(data.userReview || null);
        }
      } catch (err) {
        if (!ignore) console.error('Error fetching reviews:', err);
      } finally {
        if (!ignore) setLoading(false);
      }
    };

    fetchInitial();
    return () => {
      ignore = true;
    };
  }, [productId, sortBy]);

  // Load more reviews
  const handleLoadMore = async () => {
    if (!reviewsEnabled || !productId || loadingMore) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const token = localStorage.getItem('token');
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      const res = await axios.get(
        `${backendUrl}/products/${productId}/reviews?page=${nextPage}&limit=3&sort=${sortBy}`,
        { headers }
      );

      const data = res.data;
      setReviews((prev) => [...prev, ...(data.reviews || [])]);
      if (data.summary) {
        setSummary(data.summary);
      }
      setHasMore(Boolean(data.hasMore));
      setPage(nextPage);
    } catch (err) {
      console.error('Error loading more reviews:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  // Close sort dropdown when clicking outside
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (sortRef.current && !sortRef.current.contains(e.target)) {
        setIsSortOpen(false);
      }
    };
    if (isSortOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [isSortOpen]);

  // Setup form for editing an existing review
  const handleStartEdit = (rev) => {
    setIsEditing(true);
    setEditingReviewId(rev.id);
    setRatingInput(rev.rating);
    setTitleInput(rev.title || '');
    setCommentInput(rev.comment || '');
    setFormError('');
    setIsFormOpen(true);
  };

  // Setup form for creating a new review
  const handleStartCreate = () => {
    setIsEditing(false);
    setEditingReviewId(null);
    setRatingInput(5);
    setTitleInput('');
    setCommentInput('');
    setFormError('');
    setIsFormOpen(true);
  };

  // Submit review (Create or Update)
  const handleSubmitReview = async (e) => {
    e.preventDefault();
    setFormError('');

    if (!ratingInput || ratingInput < 1 || ratingInput > 5) {
      setFormError('Please select a star rating between 1 and 5.');
      return;
    }

    const trimmedComment = commentInput.trim();
    if (!trimmedComment) {
      setFormError('Please write a comment sharing your thoughts.');
      return;
    }

    if (trimmedComment.length > 1000) {
      setFormError('Comment cannot exceed 1000 characters.');
      return;
    }

    if (titleInput.trim().length > 100) {
      setFormError('Title cannot exceed 100 characters.');
      return;
    }

    setSubmitting(true);
    const token = localStorage.getItem('token');
    const headers = { Authorization: `Bearer ${token}` };

    try {
      if (isEditing && editingReviewId) {
        await axios.put(
          `${backendUrl}/products/${productId}/reviews/${editingReviewId}`,
          {
            rating: ratingInput,
            title: titleInput.trim() || null,
            comment: trimmedComment,
          },
          { headers }
        );
      } else {
        await axios.post(
          `${backendUrl}/products/${productId}/reviews`,
          {
            rating: ratingInput,
            title: titleInput.trim() || null,
            comment: trimmedComment,
          },
          { headers }
        );
      }

      setIsFormOpen(false);
      setIsEditing(false);
      setEditingReviewId(null);
      setTitleInput('');
      setCommentInput('');
      setRatingInput(5);

      await reloadReviews();
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to submit review. Please try again.';
      setFormError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  // Delete review
  const handleDeleteReview = async (reviewId) => {
    if (!window.confirm('Are you sure you want to delete your review?')) return;
    setDeletingId(reviewId);
    const token = localStorage.getItem('token');
    const headers = { Authorization: `Bearer ${token}` };

    try {
      await axios.delete(`${backendUrl}/products/${productId}/reviews/${reviewId}`, { headers });
      if (isFormOpen && editingReviewId === reviewId) {
        setIsFormOpen(false);
        setIsEditing(false);
        setEditingReviewId(null);
      }
      await reloadReviews();
    } catch (err) {
      console.error('Error deleting review:', err);
      alert(err.response?.data?.message || 'Failed to delete review.');
    } finally {
      setDeletingId(null);
    }
  };

  // Sort labels
  const sortLabels = {
    recent: 'Most Recent',
    highest: 'Highest Rated',
    lowest: 'Lowest Rated',
  };

  const totalReviewsCount = summary.totalReviews || 0;
  const avgRatingDisplay = summary.averageRating ? summary.averageRating.toFixed(1) : '0.0';

  if (!reviewsEnabled) {
    return null;
  }

  return (
    <section
      id="product-reviews-section"
      className="max-w-[1280px] w-full mx-auto px-4 xl:px-0 mb-[100px] flex flex-col gap-10"
    >
      {/* 1. SECTION HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#DBD0BC]/60 pb-6">
        <div>
          <h2 className="font-['Instrument_Serif',serif] text-[36px] sm:text-[44px] font-normal text-[#222222] leading-tight m-0 p-0">
            Customer Reviews
          </h2>
          <p className="font-['Inter_Display','Inter',sans-serif] text-[15px] text-[rgba(0,0,0,0.54)] mt-1">
            Real feedback from verified patrons and craft lovers.
          </p>
        </div>

        {/* Write a review button or signin trigger */}
        <div>
          {isLoggedIn ? (
            <button
              type="button"
              onClick={() => {
                if (userReview) {
                  handleStartEdit(userReview);
                } else {
                  handleStartCreate();
                }
              }}
              className="inline-flex items-center justify-center px-6 py-2.5 rounded-[12px] bg-[#5C5140] text-[#FFF9EE] font-inter font-medium text-[15px] hover:bg-[#4E4435] transition-all active:scale-95 shadow-xs cursor-pointer"
            >
              {userReview ? 'Edit Your Review' : 'Write a Review'}
            </button>
          ) : (
            <Link
              to={`/signin?redirect=${encodeURIComponent(location.pathname)}`}
              className="inline-flex items-center justify-center px-6 py-2.5 rounded-[12px] border border-[#5C5140] text-[#5C5140] font-inter font-medium text-[15px] hover:bg-[#5C5140] hover:text-[#FFF9EE] transition-all active:scale-95 shadow-xs"
            >
              Sign In to Review
            </Link>
          )}
        </div>
      </div>

      {/* 2. RATING OVERVIEW & PROGRESS BREAKDOWN */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-8 p-6 sm:p-8 rounded-[20px] bg-white/70 border border-[rgba(92,80,64,0.18)] shadow-[0_4px_20px_rgba(92,80,64,0.05)]">
        {/* Left Side: Score Summary */}
        <div className="md:col-span-5 flex flex-col items-center sm:items-start justify-center gap-3 border-b md:border-b-0 md:border-r border-[#DBD0BC]/60 pb-6 md:pb-0 md:pr-8">
          <div className="flex items-baseline gap-3">
            <span className="font-['Instrument_Serif',serif] text-[64px] font-normal leading-none text-[#222222]">
              {avgRatingDisplay}
            </span>
            <span className="font-inter text-[18px] text-[rgba(0,0,0,0.45)]">
              / 5.0
            </span>
          </div>

          <StarRating rating={summary.averageRating} size={24} />

          <p className="font-inter text-[15px] text-[rgba(0,0,0,0.54)] m-0">
            {totalReviewsCount === 0
              ? 'No reviews yet'
              : `Based on ${totalReviewsCount} customer ${
                  totalReviewsCount === 1 ? 'review' : 'reviews'
                }`}
          </p>
        </div>

        {/* Right Side: 5-to-1 Star Progress Bars */}
        <div className="md:col-span-7 flex flex-col justify-center gap-2.5">
          {[5, 4, 3, 2, 1].map((starNum) => {
            const count = summary.distribution?.[starNum] || 0;
            const percentage =
              totalReviewsCount > 0 ? Math.round((count / totalReviewsCount) * 100) : 0;

            return (
              <div key={starNum} className="flex items-center gap-3 w-full">
                <span className="font-inter font-medium text-[14px] text-[#222222] w-12 text-right shrink-0">
                  {starNum} star
                </span>

                <div className="flex-1 h-2.5 rounded-full bg-[#DBD0BC]/35 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#F0B550] transition-all duration-500 ease-out"
                    style={{ width: `${percentage}%` }}
                  />
                </div>

                <span className="font-inter text-[13px] text-[rgba(0,0,0,0.45)] w-10 text-left shrink-0">
                  {count}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. WRITE / EDIT REVIEW FORM (COLLAPSIBLE) */}
      {isFormOpen && (
        <div className="p-6 sm:p-8 rounded-[20px] bg-[#FFF9EE] border-2 border-[#5C5140]/30 shadow-md flex flex-col gap-6 animate-fadeIn">
          <div className="flex items-center justify-between">
            <h3 className="font-['Instrument_Serif',serif] text-[28px] font-normal text-[#222222] m-0">
              {isEditing ? 'Edit Your Review' : `Review ${productName}`}
            </h3>
            <button
              type="button"
              onClick={() => setIsFormOpen(false)}
              className="text-[rgba(0,0,0,0.54)] hover:text-[#222222] text-[18px] p-1 font-sans cursor-pointer"
              aria-label="Close form"
            >
              ✕
            </button>
          </div>

          <form onSubmit={handleSubmitReview} className="flex flex-col gap-5">
            {/* Star Selector */}
            <div className="flex flex-col gap-2">
              <label className="font-inter text-[14px] font-semibold text-[#222222]">
                Your Rating <span className="text-red-500">*</span>
              </label>
              <div className="flex items-center gap-3">
                <StarRating
                  rating={ratingInput}
                  size={32}
                  interactive
                  onRatingChange={(newVal) => setRatingInput(newVal)}
                />
                <span className="font-inter font-medium text-[15px] text-[#5C5140]">
                  {ratingInput} out of 5 stars
                </span>
              </div>
            </div>

            {/* Headline Input (Optional) */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="review-title-input" className="font-inter text-[14px] font-semibold text-[#222222]">
                Headline (Optional)
              </label>
              <input
                id="review-title-input"
                type="text"
                maxLength={100}
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                placeholder="What's most important to know?"
                className="w-full h-[46px] px-4 rounded-[10px] bg-white border border-[#DBD0BC] text-[#222222] placeholder-gray-400 focus:outline-none focus:border-[#5C5140] transition-colors font-inter text-[15px]"
              />
              <span className="text-[12px] text-[rgba(0,0,0,0.45)] text-right">
                {titleInput.length}/100
              </span>
            </div>

            {/* Comment Textarea (Required) */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="review-comment-input" className="font-inter text-[14px] font-semibold text-[#222222]">
                Written Review <span className="text-red-500">*</span>
              </label>
              <textarea
                id="review-comment-input"
                rows={4}
                maxLength={1000}
                value={commentInput}
                onChange={(e) => setCommentInput(e.target.value)}
                placeholder="Share your experience: quality, texture, craftsmanship, or how it fits in your space..."
                className="w-full p-4 rounded-[10px] bg-white border border-[#DBD0BC] text-[#222222] placeholder-gray-400 focus:outline-none focus:border-[#5C5140] transition-colors font-inter text-[15px] resize-none leading-relaxed"
              />
              <span className="text-[12px] text-[rgba(0,0,0,0.45)] text-right">
                {commentInput.length}/1000
              </span>
            </div>

            {/* Error Message */}
            {formError && (
              <div className="p-3.5 rounded-[8px] bg-red-50 border border-red-200 text-red-700 text-[14px] font-inter">
                {formError}
              </div>
            )}

            {/* Form Actions */}
            <div className="flex items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="px-7 py-3 rounded-[12px] bg-[#5C5140] text-[#FFF9EE] font-inter font-medium text-[15px] hover:bg-[#4E4435] transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-xs active:scale-95"
              >
                {submitting
                  ? 'Submitting...'
                  : isEditing
                  ? 'Update Review'
                  : 'Submit Review'}
              </button>

              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="px-6 py-3 rounded-[12px] border border-[#DBD0BC] text-[#222222] font-inter text-[15px] hover:bg-black/5 transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 4. SORT CONTROLS & REVIEWS LIST */}
      <div className="flex flex-col gap-6">
        {/* Controls Bar */}
        <div className="flex items-center justify-between flex-wrap gap-4">
          <span className="font-inter font-semibold text-[16px] text-[#222222]">
            Showing {reviews.length} of {totalReviewsCount} {totalReviewsCount === 1 ? 'review' : 'reviews'}
          </span>

          {/* Sort Dropdown */}
          <div className="relative" ref={sortRef}>
            <div className="inline-flex items-center gap-2">
              <span className="font-inter text-[14px] text-[rgba(0,0,0,0.54)]">
                Sort By:
              </span>
              <button
                type="button"
                onClick={() => setIsSortOpen(!isSortOpen)}
                className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-[rgba(92,80,64,0.30)] bg-white text-[#222222] font-inter text-[14px] hover:border-[#5C5140] transition-colors cursor-pointer shadow-2xs"
              >
                <span>{sortLabels[sortBy] || 'Most Recent'}</span>
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`transition-transform duration-200 ${isSortOpen ? 'rotate-180' : ''}`}
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
            </div>

            {/* Dropdown Menu */}
            {isSortOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-44 rounded-[12px] bg-white border border-[rgba(92,80,64,0.20)] shadow-lg z-30 py-1.5 animate-fadeIn">
                {Object.entries(sortLabels).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setSortBy(key);
                      setIsSortOpen(false);
                    }}
                    className={`w-full text-left px-4 py-2 font-inter text-[14px] transition-colors cursor-pointer ${
                      sortBy === key
                        ? 'bg-[#5C5140]/10 text-[#5C5140] font-semibold'
                        : 'text-[#222222] hover:bg-[#FFF9EE]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Reviews Cards List */}
        {loading && page === 1 ? (
          /* Loading Skeletons */
          <div className="space-y-4">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="p-6 rounded-[16px] bg-white/50 border border-[#DBD0BC]/40 animate-pulse flex flex-col gap-3"
              >
                <div className="h-5 w-40 bg-[#DBD0BC]/40 rounded" />
                <div className="h-4 w-28 bg-[#DBD0BC]/30 rounded" />
                <div className="h-4 w-full bg-[#DBD0BC]/30 rounded mt-2" />
                <div className="h-4 w-4/5 bg-[#DBD0BC]/30 rounded" />
              </div>
            ))}
          </div>
        ) : reviews.length === 0 ? (
          /* Clean Empty State */
          <div className="p-10 rounded-[20px] bg-white/60 border border-[rgba(92,80,64,0.18)] text-center flex flex-col items-center justify-center gap-3">
            <div className="w-12 h-12 rounded-full bg-[#DBD0BC]/30 flex items-center justify-center text-[#5C5140]">
              ★
            </div>
            <h4 className="font-['Instrument_Serif',serif] text-[26px] text-[#222222] m-0">
              No reviews yet
            </h4>
            <p className="font-inter text-[15px] text-[rgba(0,0,0,0.54)] max-w-[420px] m-0">
              Be the first to share your thoughts and help our artisanal community thrive.
            </p>
            {isLoggedIn ? (
              <button
                type="button"
                onClick={handleStartCreate}
                className="mt-2 px-6 py-2.5 rounded-[12px] bg-[#5C5140] text-[#FFF9EE] font-inter font-medium text-[14px] hover:bg-[#4E4435] transition-all cursor-pointer shadow-xs"
              >
                Be the first to review
              </button>
            ) : (
              <Link
                to={`/signin?redirect=${encodeURIComponent(location.pathname)}`}
                className="mt-2 px-6 py-2.5 rounded-[12px] border border-[#5C5140] text-[#5C5140] font-inter font-medium text-[14px] hover:bg-[#5C5140] hover:text-[#FFF9EE] transition-all"
              >
                Sign in to be the first to review
              </Link>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {reviews.map((rev) => {
              const isOwner =
                (currentUserId && rev.userId === currentUserId) ||
                (userReview && userReview.id === rev.id);

              const reviewerName =
                rev.user?.firstName || rev.user?.lastName
                  ? `${rev.user.firstName || ''} ${rev.user.lastName || ''}`.trim()
                  : 'Artisan Patron';

              const formattedDate = rev.createdAt
                ? new Date(rev.createdAt).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })
                : '';

              const isVerified = Boolean(rev.is_verified_purchase || rev.isVerifiedPurchase);

              return (
                <div
                  key={rev.id}
                  className="p-6 rounded-[16px] bg-white border border-[rgba(92,80,64,0.18)] shadow-2xs flex flex-col gap-3 transition-shadow hover:shadow-sm"
                >
                  {/* Top Bar: Reviewer info + Stars + Actions */}
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <span className="font-inter font-semibold text-[16px] text-[#222222]">
                          {reviewerName}
                        </span>

                        {isVerified && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#5C5140]/10 border border-[#5C5140]/20 text-[#5C5140] text-[12px] font-medium font-inter">
                            ✓ Verified Purchase
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3">
                        <StarRating rating={rev.rating} size={16} />
                        {formattedDate && (
                          <span className="font-inter text-[13px] text-[rgba(0,0,0,0.45)]">
                            {formattedDate}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Owner Edit / Delete actions */}
                    {isOwner && (
                      <div className="flex items-center gap-3 text-[13px] font-inter">
                        <button
                          type="button"
                          onClick={() => handleStartEdit(rev)}
                          className="text-[#5C5140] hover:underline font-medium cursor-pointer"
                        >
                          Edit
                        </button>
                        <span className="text-gray-300">|</span>
                        <button
                          type="button"
                          disabled={deletingId === rev.id}
                          onClick={() => handleDeleteReview(rev.id)}
                          className="text-red-600 hover:underline font-medium cursor-pointer disabled:opacity-50"
                        >
                          {deletingId === rev.id ? 'Deleting...' : 'Delete'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Review Headline (if available) */}
                  {rev.title && (
                    <h5 className="font-inter font-semibold text-[16px] text-[#222222] m-0">
                      {rev.title}
                    </h5>
                  )}

                  {/* Review Comment */}
                  <p className="font-inter text-[15px] text-[#222222]/85 leading-relaxed m-0 whitespace-pre-line">
                    {rev.comment}
                  </p>
                </div>
              );
            })}

            {/* 5. "SHOW MORE REVIEWS" CTA */}
            {hasMore && (
              <div className="flex justify-center pt-4">
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={handleLoadMore}
                  className="px-8 py-3 rounded-[12px] border border-[#5C5140] text-[#5C5140] hover:bg-[#5C5140] hover:text-[#FFF9EE] font-inter font-medium text-[15px] transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-2xs"
                >
                  {loadingMore ? 'Loading more reviews...' : 'Show More Reviews'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export { ProductReviews };
