import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { BasketIcon, QuestionMark, TestimonialIcon } from '../components/icons';
import { ProductCard, TestimonialCard } from '../components/common';
import { PLACEHOLDER_TESTIMONIALS } from '../data/testimonials';
import {
  COLLECTION_SECTION_COPY,
  deriveCollectionViewState,
  filterPublishedCollectionProducts,
} from '../utils/collectionSection';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

// ==========================================
// 🧩 REUSABLE COMPONENT: CATEGORY CARD
// ==========================================
const CategoryCard = ({ title, imageSrc, categoryParam }) => {
  const destination = `/dashboard?category=${encodeURIComponent(categoryParam || title)}`;
  return (
    <Link
      to={destination}
      className="relative block w-full aspect-[16/9] sm:aspect-square rounded-[12px] p-[4px] overflow-hidden group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5C5140] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FFF9EE]"
    >

      {/* 1. Category Background Image */}
      <img
        src={imageSrc}
        alt={title}
        className="absolute inset-0 w-full h-full object-cover rounded-[12px] transition-transform duration-700 group-hover:scale-105"
      />

      {/* 2. Glassmorphism Title Bar (Responsive to card width inside 4px padding) */}
      <div className="absolute bottom-[4px] left-[4px] right-[4px] h-[52px] sm:h-[48px] md:h-[56px] lg:h-[64px] xl:h-[72px] rounded-[8px] bg-[#5C5140]/50 border border-[#FFFFFF]/20 backdrop-blur-[40px] flex items-center justify-center px-2 overflow-hidden">

        {/* 3. The Nested Title Dot Grid (Using the zero-DOM CSS radial injection) */}
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.12) 1.5px, transparent 1.5px)',
            backgroundSize: '12px 12px',
          }}
        />

        {/* 4. The Category Title */}
        <h3 className="font-instrument text-[26px] sm:text-[20px] md:text-[24px] lg:text-[28px] xl:text-[32px] font-normal text-white leading-none tracking-[-0.02em] z-10 m-0 p-0 text-center whitespace-nowrap antialiased">
          {title}
        </h3>

      </div>

    </Link>
  );
};

export default function LandingPage() {
  const [collectionState, setCollectionState] = useState({
    status: 'loading',
    products: [],
    error: '',
  });
  const [scrollState, setScrollState] = useState({
    isAtStart: true,
    isAtEnd: true,
    activeIndex: 0,
    hasOverflow: false,
  });

  const fetchSeqRef = useRef(0);
  const abortControllerRef = useRef(null);
  const carouselRef = useRef(null);

  const executeCollectionFetch = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++fetchSeqRef.current;

    axios
      .get(`${backendUrl}/products`, { signal: controller.signal })
      .then((res) => {
        if (requestId !== fetchSeqRef.current) return;
        const publishedProducts = filterPublishedCollectionProducts(res.data);
        setCollectionState({
          status: publishedProducts.length > 0 ? 'ready' : 'empty',
          products: publishedProducts,
          error: '',
        });
      })
      .catch((err) => {
        if (axios.isCancel?.(err) || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
          return;
        }
        if (requestId !== fetchSeqRef.current) return;
        console.error('Product fetch error:', err);
        setCollectionState({
          status: 'error',
          products: [],
          error: COLLECTION_SECTION_COPY.errorMessage,
        });
      });
  }, []);

  useEffect(() => {
    executeCollectionFetch();
    return () => {
      fetchSeqRef.current += 1;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [executeCollectionFetch]);

  const handleRetryCollection = () => {
    setCollectionState({
      status: 'loading',
      products: [],
      error: '',
    });
    executeCollectionFetch();
  };

  // 🎨 Secondary Palette Mapping
  const secondaryColors = ['#E4ACB2', '#EABCA8', '#FAEDCD', '#CCD5AE', '#99BAB9'];
  const products = collectionState.products;

  const updateScrollState = useCallback(() => {
    if (!carouselRef.current) return;
    const { scrollLeft, scrollWidth, clientWidth } = carouselRef.current;
    const maxScroll = scrollWidth - clientWidth;
    const hasOverflow = maxScroll > 4;
    const isAtStart = scrollLeft <= 4;
    const isAtEnd = !hasOverflow || scrollLeft >= maxScroll - 4;

    const total = products.length;
    const activeIndex = maxScroll > 0 && total > 1
      ? Math.min(total - 1, Math.max(0, Math.round((scrollLeft / maxScroll) * (total - 1))))
      : 0;

    setScrollState({ isAtStart, isAtEnd, activeIndex, hasOverflow });
  }, [products.length]);

  useEffect(() => {
    const rafId = requestAnimationFrame(() => updateScrollState());
    window.addEventListener('resize', updateScrollState);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateScrollState);
    };
  }, [updateScrollState]);

  const collectionView = deriveCollectionViewState({
    status: collectionState.status,
    products,
    hasCarouselOverflow: scrollState.hasOverflow,
  });

  const scrollCarousel = (direction) => {
    if (carouselRef.current) {
      const container = carouselRef.current;
      const firstChild = container.firstElementChild;
      const step = firstChild ? firstChild.offsetWidth + 24 : 324;
      container.scrollBy({
        left: direction === 'left' ? -step : step,
        behavior: 'smooth',
      });
    }
  };

  return (
    <div className="min-h-screen bg-[#FFF9EE] text-[#333] font-sans-inter selection:bg-[#5C5140] selection:text-white flex flex-col">
      <Navbar />

      {/* ========================================== */}
      {/* 📐 HERO SECTION: TEXT CONTAINER */}
      {/* ========================================== */}

      <div className="w-full max-w-[1440px] mx-auto px-[16px] sm:px-[32px] lg:px-[64px] mt-[32px] sm:mt-[48px] lg:mt-[64px] flex flex-col items-center justify-start gap-[24px] sm:gap-[32px] lg:gap-[40px]">

        {/* --- SECTION 1: HEADING + SUBTEXT --- */}
        <div className="flex flex-col items-center justify-start gap-[12px] sm:gap-[16px] w-full max-w-[1312px]">

          {/* Heading Component */}
          <div className="flex flex-col items-center justify-center gap-[4px] w-full text-[#222222]">

            <h1 className="font-instrument text-[38px] sm:text-[44px] lg:text-[48px] font-normal leading-[1.05] lg:leading-none tracking-[-0.02em] text-center m-0 p-0">
              Tiny treasures.
            </h1>

            <h1 className="font-instrument text-[38px] sm:text-[44px] lg:text-[48px] italic font-normal leading-[1.05] lg:leading-none tracking-[-0.02em] text-center m-0 p-0">
              Handmade with heart.
            </h1>

          </div>

          {/* Subtext Component */}
          <p className="font-inter w-full max-w-[680px] text-[14px] sm:text-[16px] font-normal text-[#000000]/55 tracking-[-0.03em] leading-[1.45] sm:leading-[19px] text-center m-0 p-0 antialiased">
            From handcrafted mugs and cozy bedsheets to crochet keepsakes and thoughtful home décor, every piece is made to bring a little more warmth, charm, and color into your everyday life.
          </p>

        </div>

        {/* --- SECTION 2: CTAs --- */}
        <div className="flex flex-col sm:flex-row items-center justify-center gap-[12px] w-full sm:w-auto m-0 p-0">

          <Link
            to="/dashboard"
            className="font-inter flex h-[48px] sm:h-[51px] w-full max-w-[260px] sm:w-[176px] sm:max-w-none shrink-0 items-center justify-center rounded-[12px] bg-[#5C5140] text-[15px] sm:text-[16px] font-normal leading-none tracking-[-0.03em] text-white whitespace-nowrap shadow-xs transition-all hover:bg-[#433a2e] active:scale-95 antialiased"
          >
            Shop the Collection
          </Link>

          <Link
            to="/dashboard"
            className="font-inter flex h-[48px] sm:h-[51px] w-full max-w-[260px] sm:w-[176px] sm:max-w-none shrink-0 items-center justify-center rounded-[12px] bg-[#DBD0BC]/40 border border-[#5C5140]/15 text-[15px] sm:text-[16px] font-normal leading-none tracking-[-0.03em] text-[#5C5140] whitespace-nowrap transition-all hover:bg-[#DBD0BC] active:scale-95 antialiased"
          >
            Explore New Arrivals
          </Link>

        </div>

      </div>

      {/* ========================================== */}
      {/* 🖼️ HERO SECTION: ILLUSTRATION + DOT GRID */}
      {/* ========================================== */}

      <div className="w-full max-w-[1440px] mx-auto mt-[28px] sm:mt-[44px] lg:mt-[64px] px-[16px] sm:px-[32px] lg:px-[64px]">
        <div className="w-full max-w-[1312px] mx-auto relative overflow-hidden flex justify-center items-center lg:items-start py-[20px] sm:py-[32px] lg:pt-[18px] lg:pb-[80px] select-none">

          {/* --- LAYER 1: TIGHT BOUTIQUE PIN-PRICK DOT MATRIX --- */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              zIndex: 0,
              backgroundColor: '#FFF9EE',
              /* 1.5px soft brown dot repeating every 12px creates that dense Figma texture! */
              backgroundImage: 'radial-gradient(rgba(92, 80, 64, 0.18) 1.2px, transparent 1.2px)',
              backgroundSize: '12px 12px',
            }}
          />

          {/* --- LAYER 2: THE FIGMA FOG MASK (Melt top & bottom boundaries) --- */}
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              zIndex: 1,
              background: 'linear-gradient(180deg, #FFF9EE 0%, rgba(255, 249, 238, 0) 22%, rgba(255, 249, 238, 0) 78%, #FFF9EE 100%)'
            }}
          />

          {/* --- LAYER 3: THE OPAQUE LCP ILLUSTRATION --- */}
          {/* Removed mix-blend-multiply so the ceramic mugs physically block the wallpaper dots! */}
          <img
            src="/hero-illustration.svg"
            alt="Handcrafted Treasures Showcase"
            width={1051}
            height={471}
            loading="eager"
            decoding="sync"
            fetchPriority="high"
            style={{ zIndex: 2 }}
            className="w-full max-w-[1051px] h-auto aspect-[1051/471] object-contain drop-shadow-xs antialiased relative"
          />

        </div>
      </div>

      {/* ========================================== */}
      {/* 🗂️ CATEGORY SECTION */}
      {/* ========================================== */}

      <div className="w-full max-w-[1440px] mx-auto pt-[44px] pb-[32px] sm:pt-[48px] sm:pb-[40px] lg:pt-[48px] lg:pb-[50px] px-[16px] sm:px-[32px] lg:px-[64px] flex flex-col items-center gap-[24px] sm:gap-[32px] lg:gap-[48px]">

        {/* --- CORE FRAME 1: TEXT CONTAINER --- */}
        <div className="flex flex-col items-center justify-start gap-[12px] sm:gap-[14px] w-full max-w-[1312px]">

          {/* Frame 1.1: Section Tag Pill */}
          <div className="flex items-center justify-center gap-[8px] w-[148px] h-[30px] rounded-full bg-[#000000]/10 pl-[4px] pr-[12px] py-[4px] border-l border-transparent">

            {/* 1.1.1 Basket Icon Component */}
            <div className="w-[22px] h-[22px] bg-white rounded-full flex items-center justify-center overflow-hidden shrink-0">
              <BasketIcon />
            </div>

            {/* 1.1.2 Pill Text (Added whitespace-nowrap!) */}
            <span className="font-inter text-[14px] font-normal text-[#5C5140] leading-[16px] tracking-[-0.04em] text-center antialiased whitespace-nowrap">
              Shop by Category
            </span>

          </div>

          {/* Frame 1.2: Main Heading */}
          <h2 className="font-instrument text-[36px] sm:text-[42px] lg:text-[48px] font-normal text-[#222222] leading-[1.05] lg:leading-none tracking-[-0.02em] text-center w-full m-0 p-0 antialiased">
            Find your Corner
          </h2>

        </div>

        {/* --- CORE FRAME 2: CATEGORY CONTAINER --- */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-[16px] sm:gap-[20px] w-full max-w-[1111px]">

          <CategoryCard
            title="Tableware"
            imageSrc="/TablewareThumbnail.jpg"
            categoryParam="Tableware"
          />

          <CategoryCard
            title="Bags & Pouches"
            imageSrc="/BagsNPouchesThumbnail.jpg"
            categoryParam="Bags & Pouches"
          />

          <CategoryCard
            title="Beddings"
            imageSrc="/BeddingsThumbnail.jpg"
            categoryParam="Beddings"
          />

        </div>

      </div>

      {/* ========================================== */}
      {/* 📖 ABOUT SECTION (BENTO GRID) */}
      {/* ========================================== */}

      <div className="w-full max-w-[1440px] mx-auto pt-[32px] pb-[32px] sm:pt-[40px] sm:pb-[40px] lg:pt-[50px] lg:pb-[50px] px-[16px] sm:px-[32px] lg:px-[64px] overflow-hidden">

        {/* Inner Stacking Context: Enforced gap-[56px] prevents collisions on 13-inch screens! */}
        <div className="relative w-full lg:h-[670px] flex flex-col lg:flex-row items-start justify-between gap-[24px] sm:gap-[32px] lg:gap-[40px] xl:gap-[56px] z-10">

          {/* ========================================== */}
          {/* 🎯 CORE FRAME 2: LEFT SECTION (TEXT) */}
          {/* ========================================== */}
          <div className="relative z-10 flex flex-col justify-between gap-[24px] lg:gap-0 w-full lg:max-w-[424px] lg:h-full">

            {/* ========================================== */}
            {/* 🎯 CORE FRAME 1: THE BIGGER DOT GRID */}
            {/* ========================================== */}
            {/* Constrained within section bounds on small viewports, full 741px behind bento on lg+ */}
            <div className="absolute top-[24px] lg:top-[69px] left-0 w-full max-w-[741px] lg:w-[741px] h-[260px] sm:h-[320px] lg:h-[507px] z-0 pointer-events-none">

              {/* Layer 1: The Sparser 3px Dot Matrix */}
              <div
                className="absolute inset-0"
                style={{
                  /* 1.5px radius = strictly 3px dots. Spaced exactly 32px apart to match Figma! */
                  backgroundImage: 'radial-gradient(#5C5040 1.5px, transparent 1.5px)',
                  backgroundSize: '32px 32px',
                  opacity: 0.20
                }}
              />

              {/* Layer 2: The Fog Mask */}
              <div
                className="absolute inset-0"
                style={{
                  background: 'radial-gradient(ellipse 70% 70% at 40% 50%, transparent 20%, #FFF9EE 95%)'
                }}
              />

            </div>

            {/* Text Container (Sitting above the grid via relative z-10) */}
            <div className="relative z-10 flex flex-col gap-[16px] w-full">

              {/* Headline + Tag */}
              <div className="flex flex-col gap-[14px] w-full">

                <div className="flex items-center justify-center gap-[8px] w-[81px] h-[30px] rounded-full bg-[#000000]/10 pl-[4px] pr-[12px] py-[4px]">
                  <div className="w-[22px] h-[22px] bg-white rounded-full flex items-center justify-center overflow-hidden shrink-0 text-[10px] font-bold text-[#5C5140]">
                    <QuestionMark />
                  </div>
                  <span className="font-inter text-[14px] font-normal text-[#5C5140] leading-[16px] tracking-[-0.04em] whitespace-nowrap antialiased">
                    About
                  </span>
                </div>

                <div className="flex flex-col gap-[4px] w-full text-[#222222]">
                  <h2 className="font-instrument text-[36px] sm:text-[42px] lg:text-[48px] font-normal leading-[1.05] lg:leading-none tracking-[-0.02em] m-0 p-0 antialiased">
                    Why
                  </h2>
                  <h2 className="font-instrument text-[36px] sm:text-[42px] lg:text-[48px] italic font-normal leading-[1.05] lg:leading-none tracking-[-0.02em] m-0 p-0 antialiased">
                    Coloured Corners?
                  </h2>
                </div>

              </div>

              {/* Subtext */}
              <p className="font-inter text-[15px] sm:text-[16px] font-normal text-[#4A4A4A] leading-[1.45] sm:leading-[1.4] tracking-[-0.03em] m-0 p-0 antialiased lg:pr-4">
                Every home has that one corner that feels like you — a little messy, a little magical, completely yours.
                <br /><br />
                <span className="font-semibold text-[#222222]">Coloured Corners started with a simple idea:</span>
                <br />
                Handmade things should feel personal, not perfect. Every cup is hand-painted, every bedsheet hand-block-printed, every jute bag hand-stitched by artisans who put a piece of themselves into the work.
              </p>

            </div>

            {/* CTA Button */}
            <Link
              to="/about"
              className="relative z-10 font-inter flex h-[48px] sm:h-[51px] w-[159px] shrink-0 items-center justify-center rounded-[12px] bg-[#5C5140] text-[15px] sm:text-[16px] font-normal leading-none tracking-[-0.03em] text-white whitespace-nowrap shadow-xs transition-all hover:bg-[#433a2e] active:scale-95 antialiased"
            >
              Meet the Makers
            </Link>

          </div>

          {/* ========================================== */}
          {/* 🎯 CORE FRAME 3: RIGHT SECTION (BENTO GRID) */}
          {/* ========================================== */}
          <div className="relative z-10 flex flex-col gap-[10px] w-full lg:max-w-[832px] lg:h-[670px] min-w-0">

            {/* Row 1 */}
            <div className="flex flex-row gap-[10px] w-full h-[160px] sm:h-[240px] lg:h-[330px]">
              <div className="w-[67%] h-full p-[4px] rounded-[12px] overflow-hidden group bg-[#000000]/5">
                <img src="/PrintingBedsheet.png" alt="Artisan printing" className="w-full h-full object-cover rounded-[8px] transition-transform duration-700 group-hover:scale-105" />
              </div>
              <div className="w-[33%] h-full p-[4px] rounded-[12px] overflow-hidden group bg-[#000000]/5">
                <img src="/BeddingsThumbnail.jpg" alt="Bedding" className="w-full h-full object-cover rounded-[8px] transition-transform duration-700 group-hover:scale-105" />
              </div>
            </div>

            {/* Row 2 */}
            <div className="flex flex-row gap-[10px] w-full h-[160px] sm:h-[240px] lg:h-[330px]">
              <div className="w-[33%] h-full p-[4px] rounded-[12px] overflow-hidden group bg-[#000000]/5">
                <img src="/BagsNPouchesThumbnail.jpg" alt="Jute bag" className="w-full h-full object-cover rounded-[8px] transition-transform duration-700 group-hover:scale-105" />
              </div>
              <div className="w-[67%] h-full p-[4px] rounded-[12px] overflow-hidden group bg-[#000000]/5">
                <img src="/CupsStacked.jpg" alt="Painted cups" className="w-full h-full object-cover rounded-[8px] transition-transform duration-700 group-hover:scale-105" />
              </div>
            </div>

          </div>

        </div>

      </div>

      {/* ========================================== */}
      {/* 🌟 EXPLORE OUR COLLECTION SECTION */}
      {/* ========================================== */}

      {collectionView.shouldRenderSection && (
        <section
          aria-label={COLLECTION_SECTION_COPY.heading}
          className="max-w-[1240px] w-full mx-auto px-[16px] sm:px-[32px] lg:px-12 pt-[32px] pb-[32px] sm:pt-[40px] sm:pb-[40px] lg:pt-[50px] lg:pb-[50px] flex flex-col gap-[24px] sm:gap-[32px] lg:gap-[48px] relative"
        >

          {/* --- CORE COMPONENT 1: TEXT CONTAINER --- */}
          <div className="w-full flex flex-col items-center justify-center gap-[12px] sm:gap-[14px] text-center">

            {/* Frame 1.1: Tag Pill */}
            <div className="flex items-center justify-center gap-[8px] h-[30px] rounded-full bg-[#000000]/10 pl-[4px] pr-[12px] py-[4px]">
              <BasketIcon />
              <span className="font-inter text-[14px] font-normal text-[#5C5140] leading-[16px] tracking-[-0.04em] whitespace-nowrap antialiased">
                {COLLECTION_SECTION_COPY.pillLabel}
              </span>
            </div>

            {/* Frame 1.2: Headline + Subtext */}
            <div className="flex flex-col gap-[10px] sm:gap-[12px] items-center text-center">
              <h2 className="font-instrument text-[36px] sm:text-[42px] lg:text-[48px] font-normal text-[#222222] leading-[1.05] lg:leading-none tracking-[-0.02em] m-0 p-0 antialiased">
                {COLLECTION_SECTION_COPY.heading}
              </h2>
              <p className="font-inter text-[14px] sm:text-[16px] font-normal text-[#000000]/54 leading-[1.4] sm:leading-none tracking-[-0.03em] m-0 p-0 antialiased">
                {COLLECTION_SECTION_COPY.subheading}
              </p>
            </div>

          </div>

          {collectionView.showError ? (
            <div
              role="alert"
              className="mx-auto w-full max-w-[520px] rounded-[16px] border border-[#DBD0BC] bg-[#FAF4E8] px-6 py-6 text-center shadow-2xs"
            >
              <p className="font-inter text-[15px] text-[#3A332B] leading-[1.5] m-0">
                {collectionState.error || COLLECTION_SECTION_COPY.errorMessage}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={handleRetryCollection}
                  className="inline-flex items-center justify-center h-[42px] px-6 rounded-[10px] bg-[#5C5140] text-[#FFF9EE] hover:bg-[#3A332B] font-inter font-medium text-[14px] transition-colors cursor-pointer"
                >
                  {COLLECTION_SECTION_COPY.retryLabel}
                </button>
                <Link
                  to="/dashboard"
                  className="inline-flex items-center justify-center h-[42px] px-6 rounded-[10px] border border-[#5C5140]/30 text-[#5C5140] hover:bg-[#DBD0BC]/40 font-inter font-medium text-[14px] transition-colors"
                >
                  Browse Catalogue
                </Link>
              </div>
            </div>
          ) : (
            <>
              {/* --- CORE COMPONENT 2: CONTAINED SLIDER TRACK WITH ARROWS --- */}
              <div className="relative w-full">

                {collectionView.showCarouselControls && (
                  <>
                    {/* Left Navigation Arrow */}
                    <button
                      type="button"
                      onClick={() => scrollCarousel('left')}
                      disabled={scrollState.isAtStart}
                      aria-label="Previous Products"
                      className="absolute -left-2 sm:-left-5 lg:-left-6 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full border border-[#5C5140]/30 bg-[#FFF9EE] text-[#5C5140] hover:bg-[#5C5140] hover:text-[#FFF9EE] transition-all flex items-center justify-center shadow-sm cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-[#FFF9EE] disabled:hover:text-[#5C5140]"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M15 18l-6-6 6-6" />
                      </svg>
                    </button>

                    {/* Right Navigation Arrow */}
                    <button
                      type="button"
                      onClick={() => scrollCarousel('right')}
                      disabled={scrollState.isAtEnd}
                      aria-label="Next Products"
                      className="absolute -right-2 sm:-right-5 lg:-right-6 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full border border-[#5C5140]/30 bg-[#FFF9EE] text-[#5C5140] hover:bg-[#5C5140] hover:text-[#FFF9EE] transition-all flex items-center justify-center shadow-sm cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-[#FFF9EE] disabled:hover:text-[#5C5140]"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 18l6-6-6-6" />
                      </svg>
                    </button>
                  </>
                )}

                {/* Scrollable Track */}
                <div
                  ref={carouselRef}
                  onScroll={updateScrollState}
                  className={`w-full flex gap-6 overflow-x-auto scroll-smooth snap-x snap-mandatory py-2 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none] ${
                    collectionView.centerStaticGrid ? 'justify-center' : ''
                  }`}
                >
                  {collectionView.showSkeletons ? (
                    [...Array(3)].map((_, i) => (
                      <div
                        key={i}
                        className="w-full sm:w-[calc((100%-24px)/2)] lg:w-[calc((100%-48px)/3)] shrink-0 snap-start flex justify-center"
                      >
                        <div className="w-[300px] h-[463px] rounded-[12px] bg-[#DBD0BC]/20 animate-pulse flex flex-col gap-4 p-2">
                          <div className="w-full h-[300px] bg-[#DBD0BC]/40 rounded-[12px]" />
                          <div className="h-5 bg-[#DBD0BC]/40 rounded w-3/4" />
                          <div className="h-5 bg-[#DBD0BC]/30 rounded w-1/4" />
                          <div className="h-[51px] bg-[#DBD0BC]/40 rounded-[12px] mt-auto" />
                        </div>
                      </div>
                    ))
                  ) : (
                    products.map((item) => (
                      <div
                        key={item.id || item._id}
                        className="w-full sm:w-[calc((100%-24px)/2)] lg:w-[calc((100%-48px)/3)] shrink-0 snap-start flex justify-center"
                      >
                        <ProductCard
                          product={item}
                          id={item.id || item._id}
                          name={item.name}
                          price={item.price}
                          originalPrice={item.originalPrice || item.mrp}
                          image={item.imgs?.[0] || item.image}
                        />
                      </div>
                    ))
                  )}
                </div>

              </div>

              {/* --- 3. PAGINATION DOTS INDICATOR --- */}
              {collectionView.showCarouselControls && (
                <div className="flex items-center justify-center gap-2 mt-2">
                  {products.map((item, i) => (
                    <button
                      key={item.id || item._id || i}
                      type="button"
                      onClick={() => {
                        if (carouselRef.current) {
                          const children = carouselRef.current.children;
                          if (children[i]) {
                            children[i].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'start' });
                          }
                        }
                      }}
                      aria-label={`Go to item ${i + 1}`}
                      className={`h-2 rounded-full transition-all duration-300 cursor-pointer ${
                        scrollState.activeIndex === i
                          ? 'w-6 bg-[#5C5140]'
                          : 'w-2 bg-[#5C5140]/25 hover:bg-[#5C5140]/50'
                      }`}
                    />
                  ))}
                </div>
              )}

              {/* --- 4. "VIEW ALL PRODUCTS" CTA --- */}
              <div className="flex justify-center mt-2">
                <Link
                  to="/dashboard"
                  className="inline-flex items-center justify-center h-[46px] px-8 rounded-full border border-[#5C5140] text-[#5C5140] hover:bg-[#5C5140] hover:text-[#FFF9EE] font-inter font-medium text-[15px] transition-all duration-200 active:scale-95 shadow-xs"
                >
                  View All Products →
                </Link>
              </div>
            </>
          )}

        </section>
      )}


      {/* ========================================== */}
      {/* 💬 TESTIMONIALS SECTION */}
      {/* ========================================== */}

      <div className="w-full pt-[32px] pb-0 sm:pt-[40px] sm:pb-0 lg:pt-[50px] lg:pb-[20px] overflow-hidden flex flex-col gap-[24px] sm:gap-[32px] lg:gap-[48px] bg-[#FFF9EE]">

        {/* --- CORE COMPONENT 1: HEADLINE + TAG --- */}
        <div className="mx-auto w-full max-w-[1440px] px-[16px] sm:px-[32px] lg:px-[64px] flex flex-col items-center justify-center gap-[12px] sm:gap-[14px]">

          {/* Frame 1.1: Tag Pill */}
          <div className="flex items-center justify-center gap-[8px] h-[30px] rounded-full bg-[#000000]/10 pl-[4px] pr-[12px] py-[4px]">
            <TestimonialIcon />
            <span className="font-inter text-[14px] font-normal text-[#5C5140] leading-[16px] tracking-[-0.04em] whitespace-nowrap antialiased">
              Testimonials
            </span>
          </div>

          {/* Frame 1.2: Headline */}
          <h2 className="font-instrument text-[36px] sm:text-[42px] lg:text-[48px] font-normal text-[#222222] leading-[1.05] lg:leading-none tracking-[-0.02em] m-0 p-0 antialiased text-center">
            What our Customers Say
          </h2>

        </div>

        {/* --- CORE COMPONENT 2: AUTO-SCROLL MARQUEE --- */}
        {/* Hovering anywhere over the track pauses the animation! */}
        <div className="relative w-full overflow-hidden hover:[&>div]:[animation-play-state:paused]">

          {/* Infinite Marquee Track (Duplicates array twice for seamless looping) */}
          <div className="animate-marquee flex flex-row gap-[20px] px-[10px]">
            {[...PLACEHOLDER_TESTIMONIALS, ...PLACEHOLDER_TESTIMONIALS].map((item, index) => {
              // Automatically loops through your 5 secondary colors
              const cardColor = secondaryColors[index % secondaryColors.length];

              return (
                <TestimonialCard
                  key={`${item.id}_${index}`}
                  quote={item.quote}
                  name={item.name}
                  location={item.location}
                  bgColor={cardColor}
                />
              );
            })}
          </div>

        </div>

      </div>

      <Footer />

    </div>
  );
}