import { useCallback, useEffect, useState, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import CategoryPills from '../components/CategoryPills';
import { ProductCard } from '../components/common/ProductCard';
import { getCatalogueViewState } from '../utils/storefrontState';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

// Unified category list that matches what sellers use
const CATEGORIES = ['Tableware', 'Bags & Pouches', 'Beddings'];

const CATEGORY_ITEMS = [
  {
    value: 'Tableware',
    label: 'Tableware',
    image: '/TablewareThumbnail.jpg',
  },
  {
    value: 'Bags & Pouches',
    label: 'Bags & Pouches',
    image: '/BagsNPouchesThumbnail.jpg',
  },
  {
    value: 'Beddings',
    label: 'Beddings',
    image: '/BeddingsThumbnail.jpg',
  },
];

const CATEGORY_HERO_IMAGES = {
  All: 'https://images.unsplash.com/photo-1610701596007-11502861dcfa?auto=format&fit=crop&w=1440&q=80',
  Tableware: 'https://images.unsplash.com/photo-1610701596007-11502861dcfa?auto=format&fit=crop&w=1440&q=80',
  'Bags & Pouches': 'https://images.unsplash.com/photo-1590874103328-eac38a683ce7?auto=format&fit=crop&w=1440&q=80',
  Beddings: 'https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?auto=format&fit=crop&w=1440&q=80',
};

const SORT_OPTIONS = [
  { value: 'default', label: 'Default' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
  { value: 'name-asc', label: 'Name: A to Z' },
  { value: 'name-desc', label: 'Name: Z to A' },
];

export default function Dashboard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Primary catalogue state (separates loading, success, empty, and error)
  const [catalogueState, setCatalogueState] = useState({
    status: 'loading', // 'loading' | 'success' | 'error'
    items: [],
    error: '',
  });
  const primaryAbortRef = useRef(null);
  const primarySeqRef = useRef(0);
  const inFlightPrimaryRef = useRef(false);

  // Recommended Products State ("More Like These" section — completely independent)
  const [recommendedItems, setRecommendedItems] = useState([]);
  const [recommendedLoading, setRecommendedLoading] = useState(true);

  // Sorting State & Dropdown Ref
  const [sortBy, setSortBy] = useState('default');
  const [isSortOpen, setIsSortOpen] = useState(false);
  const sortDropdownRef = useRef(null);

  // Derive active category directly from searchParams so state stays perfectly in sync
  const categoryParam = searchParams.get('category');
  const activeCategory = categoryParam && CATEGORIES.includes(categoryParam) ? categoryParam : 'All';

  const initialSearch = searchParams.get('q') || '';
  const [searchQuery] = useState(initialSearch);
  const [debouncedQuery, setDebouncedQuery] = useState(initialSearch);

  // Debouncer for search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 500);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const fetchPrimaryCatalogue = useCallback(async (category, query, { isRetry = false } = {}) => {
    if (isRetry && inFlightPrimaryRef.current) return;

    if (primaryAbortRef.current) {
      primaryAbortRef.current.abort();
      primaryAbortRef.current = null;
    }
    const controller = new AbortController();
    primaryAbortRef.current = controller;
    const seq = ++primarySeqRef.current;
    inFlightPrimaryRef.current = true;

    setCatalogueState({
      status: 'loading',
      items: [],
      error: '',
    });

    try {
      let queryParams = `?category=${encodeURIComponent(category)}`;
      if (query) {
        queryParams += `&q=${encodeURIComponent(query)}`;
      }

      const res = await axios.get(`${backendUrl}/products${queryParams}`, {
        signal: controller.signal,
      });
      if (seq !== primarySeqRef.current) return;

      if (!Array.isArray(res.data)) {
        setCatalogueState({
          status: 'error',
          items: [],
          error: 'Could not load products right now. Please try again.',
        });
        return;
      }

      setCatalogueState({
        status: 'success',
        items: res.data,
        error: '',
      });
    } catch (err) {
      if (
        axios.isCancel?.(err) ||
        err?.code === 'ERR_CANCELED' ||
        err?.name === 'CanceledError' ||
        err?.name === 'AbortError' ||
        seq !== primarySeqRef.current
      ) {
        return;
      }
      console.error('Error fetching products:', err?.message || 'Request failed');
      setCatalogueState({
        status: 'error',
        items: [],
        error: err?.response?.data?.message || 'Could not load products right now. Please try again.',
      });
    } finally {
      if (primaryAbortRef.current === controller) {
        primaryAbortRef.current = null;
      }
      if (seq === primarySeqRef.current) {
        inFlightPrimaryRef.current = false;
      }
    }
  }, []);

  // Fetcher: runs whenever activeCategory or debouncedQuery changes
  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchPrimaryCatalogue(activeCategory, debouncedQuery);
    }, 0);
    return () => {
      clearTimeout(timer);
      if (primaryAbortRef.current) {
        primaryAbortRef.current.abort();
        primaryAbortRef.current = null;
      }
      inFlightPrimaryRef.current = false;
    };
  }, [debouncedQuery, activeCategory, fetchPrimaryCatalogue]);

  // Fetch recommended items once on mount independently of activeCategory
  useEffect(() => {
    const controller = new AbortController();
    let ignore = false;
    const fetchRecommended = async () => {
      setRecommendedLoading(true);
      try {
        const res = await axios.get(`${backendUrl}/products?category=All`, {
          signal: controller.signal,
        });
        if (!ignore && Array.isArray(res.data) && res.data.length > 0) {
          // Shuffle once and pick 3 items so they don't reshuffle on UI interactions
          const shuffled = [...res.data].sort(() => 0.5 - Math.random());
          setRecommendedItems(shuffled.slice(0, 3));
        }
      } catch (err) {
        if (
          !ignore &&
          !axios.isCancel?.(err) &&
          err?.code !== 'ERR_CANCELED' &&
          err?.name !== 'AbortError'
        ) {
          console.error('Error fetching recommended products:', err?.message || 'Request failed');
        }
      } finally {
        if (!ignore) {
          setRecommendedLoading(false);
        }
      }
    };

    void fetchRecommended();
    return () => {
      ignore = true;
      controller.abort();
    };
  }, []);

  // Close dropdown on outside click or Escape key
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (sortDropdownRef.current && !sortDropdownRef.current.contains(event.target)) {
        setIsSortOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsSortOpen(false);
      }
    };

    if (isSortOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isSortOpen]);

  // Category selection handler with deselect support
  const handleCategorySelect = (selected) => {
    if (selected === activeCategory || selected === 'All') {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.delete('category');
        return next;
      });
    } else {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('category', selected);
        return next;
      });
    }
  };

  // Immediate in-memory sorting via useMemo
  const sortedItems = useMemo(() => {
    const list = catalogueState.items;
    if (!list || list.length === 0) return [];
    const copy = [...list];

    switch (sortBy) {
      case 'price-asc':
        return copy.sort((a, b) => Number(a.price || 0) - Number(b.price || 0));
      case 'price-desc':
        return copy.sort((a, b) => Number(b.price || 0) - Number(a.price || 0));
      case 'name-asc':
        return copy.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      case 'name-desc':
        return copy.sort((a, b) => (b.name || '').localeCompare(a.name || ''));
      case 'default':
      default:
        return copy;
    }
  }, [catalogueState.items, sortBy]);

  const catalogueView = getCatalogueViewState({
    status: catalogueState.status,
    items: sortedItems,
  });

  const currentSortOption = SORT_OPTIONS.find((opt) => opt.value === sortBy);

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#222222] font-sans flex flex-col">
      <Navbar />

      {/* --- F1.1: HERO BANNER --- */}
      <div className="relative w-full h-[300px] overflow-hidden flex items-center justify-center">
        {/* Background Stock Image */}
        <img
          src={CATEGORY_HERO_IMAGES[activeCategory] || CATEGORY_HERO_IMAGES.All}
          alt={activeCategory}
          className="absolute inset-0 w-full h-full object-cover object-center"
        />

        {/* #0000004D Dark Overlay */}
        <div className="absolute inset-0 bg-[#0000004D]" />

        {/* Centered Category Title */}
        <h1
          className="relative z-10 text-[#FFF9EE] text-[40px] font-normal italic leading-none tracking-[-0.02em] text-center"
          style={{ fontFamily: "'Instrument Serif', serif" }}
        >
          {activeCategory === 'All' ? 'All Products' : activeCategory}
        </h1>
      </div>

      {/* Main Content Area */}
      <main className="w-full max-w-[1440px] mx-auto px-6 sm:px-12 lg:px-16 pb-24">
        {/* --- 1. CATEGORY PILLS SECTION (47px below Hero Banner) --- */}
        <div className="mt-[47px] flex justify-center">
          <CategoryPills
            categories={CATEGORY_ITEMS}
            selectedCategory={activeCategory}
            onSelect={handleCategorySelect}
            allowDeselect={true}
            gap="gap-[10px]"
          />
        </div>

        {/* --- 2. "SORT BY" FILTER SECTION (47px below Category Pills) --- */}
        <div className="mt-[47px] flex items-center justify-center gap-[14px] h-[24px]">
          {/* "Sort By" Label */}
          <span className="font-inter font-semibold text-[20px] leading-none tracking-[-0.03em] text-[#0000008A] select-none">
            Sort By
          </span>

          {/* Vertical Divider Vector */}
          <div className="w-[1px] h-[20px] bg-[#0000008A]" aria-hidden="true" />

          {/* Custom Dropdown Trigger Container */}
          <div className="relative" ref={sortDropdownRef}>
            <button
              type="button"
              onClick={() => setIsSortOpen((prev) => !prev)}
              aria-expanded={isSortOpen}
              aria-haspopup="listbox"
              className="h-[24px] flex items-center gap-[17px] cursor-pointer bg-transparent border-none p-0 outline-none select-none group"
            >
              <span className="font-inter font-semibold text-[20px] leading-none tracking-[-0.03em] text-[#222222] group-hover:text-[#5C5140] transition-colors">
                {currentSortOption?.label || 'Default'}
              </span>

              {/* Clean Downward Chevron Icon (matching Figma 8x5) */}
              <svg
                width="8"
                height="5"
                viewBox="0 0 8 5"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className={`transition-transform duration-200 ${isSortOpen ? 'rotate-180' : ''}`}
              >
                <path
                  d="M1 1L4 4L7 1"
                  stroke="#222222"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>

            {/* Custom Dropdown Popover */}
            {isSortOpen && (
              <div
                role="listbox"
                className="absolute left-1/2 -translate-x-1/2 top-full mt-3 z-50 min-w-[210px] bg-[#FFF9EE] border border-[#5C504033] rounded-[10px] shadow-lg py-2 overflow-hidden"
              >
                {SORT_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={sortBy === option.value}
                    onClick={() => {
                      setSortBy(option.value);
                      setIsSortOpen(false);
                    }}
                    className={`w-full text-left px-4 py-2.5 text-[15px] font-inter transition-colors cursor-pointer flex items-center justify-between ${
                      sortBy === option.value
                        ? 'bg-[#5C5140]/10 text-[#5C5140] font-semibold'
                        : 'text-[#3A332B] hover:bg-[#DBD0BC]/40 font-normal'
                    }`}
                  >
                    <span>{option.label}</span>
                    {sortBy === option.value && (
                      <span className="text-[#5C5140] text-sm">✓</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* --- 3. MAIN PRODUCT GRID SECTION (F1.2) --- */}
        <div className="mt-[47px] max-w-[1060px] w-full mx-auto">
          {catalogueView.isLoading ? (
            // Loading Skeletons matching 3-column layout in warm palette
            <div
              data-testid="catalogue-loading"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-[64px] gap-y-[80px] justify-items-center"
            >
              {[...Array(6)].map((_, index) => (
                <div
                  key={index}
                  className="w-[300px] h-[463px] rounded-[12px] p-2 bg-[#DBD0BC]/20 animate-pulse flex flex-col gap-4"
                >
                  <div className="w-full h-[300px] bg-[#DBD0BC]/40 rounded-[12px]" />
                  <div className="h-5 bg-[#DBD0BC]/40 rounded w-3/4" />
                  <div className="h-5 bg-[#DBD0BC]/30 rounded w-1/4" />
                  <div className="h-[51px] bg-[#DBD0BC]/40 rounded-[12px] mt-auto" />
                </div>
              ))}
            </div>
          ) : catalogueView.isError ? (
            // Error State (never disguised as empty or showing previous category items)
            <div
              role="alert"
              data-testid="catalogue-error"
              className="w-full text-center py-14 px-6 bg-[#FCECE9]/65 rounded-2xl border border-[#E8BEB7] space-y-4"
            >
              <h3 className="text-xl font-semibold text-[#9A3424]">Unable to load products</h3>
              <p className="text-sm text-[#5C5140] max-w-md mx-auto">
                {catalogueState.error || 'Could not load products right now. Please try again.'}
              </p>
              <button
                type="button"
                disabled={catalogueView.isLoading}
                onClick={() =>
                  void fetchPrimaryCatalogue(activeCategory, debouncedQuery, { isRetry: true })
                }
                className="px-5 py-2.5 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] text-sm font-medium hover:bg-[#3A332B] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Retry
              </button>
            </div>
          ) : catalogueView.isEmpty ? (
            // Genuine Empty Success State
            <div
              data-testid="catalogue-empty"
              className="w-full text-center py-20 bg-white/60 rounded-2xl border border-[#DBD0BC]"
            >
              <span className="text-4xl mb-4 block">🔍</span>
              <h3 className="text-xl font-bold mb-2 text-[#222222]">No products found</h3>
              <p className="text-[#5C5140]/70">We couldn't find any products in this category.</p>
            </div>
          ) : (
            // 3-column Grid (64px horizontal gap, 80px vertical gap)
            <div
              data-testid="catalogue-grid"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-[64px] gap-y-[80px] justify-items-center"
            >
              {sortedItems.map((item) => (
                <ProductCard
                  key={item.id || item._id}
                  product={item}
                  onClick={() => navigate(`/product/${item.id || item._id}`)}
                />
              ))}
            </div>
          )}
        </div>

        {/* --- 4. "MORE LIKE THESE" SECTION (F2) --- */}
        <section className="mt-[100px] mb-[80px]">
          <h2
            className="text-center text-[#222222] text-[48px] font-normal not-italic leading-none tracking-[-0.02em]"
            style={{ fontFamily: "'Instrument Serif', serif" }}
          >
            More Like These
          </h2>

          <div className="mt-[64px] max-w-[1060px] w-full mx-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-[64px] gap-y-[80px] justify-items-center">
            {recommendedLoading ? (
              // 3 Skeletons
              [...Array(3)].map((_, index) => (
                <div
                  key={index}
                  className="w-[300px] h-[463px] rounded-[12px] p-2 bg-[#DBD0BC]/20 animate-pulse flex flex-col gap-4"
                >
                  <div className="w-full h-[300px] bg-[#DBD0BC]/40 rounded-[12px]" />
                  <div className="h-5 bg-[#DBD0BC]/40 rounded w-3/4" />
                  <div className="h-5 bg-[#DBD0BC]/30 rounded w-1/4" />
                  <div className="h-[51px] bg-[#DBD0BC]/40 rounded-[12px] mt-auto" />
                </div>
              ))
            ) : (
              recommendedItems.map((item) => (
                <ProductCard
                  key={item.id || item._id}
                  product={item}
                  onClick={() => navigate(`/product/${item.id || item._id}`)}
                />
              ))
            )}
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
