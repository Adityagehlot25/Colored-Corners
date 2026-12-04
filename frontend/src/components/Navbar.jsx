import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { SearchIcon, CompanyNameText, BrandLogo } from './icons';

export default function Navbar() {
  const { cart, setIsCartOpen, resetSessionCart } = useCart();
  const navigate = useNavigate();

  const token = localStorage.getItem('token');
  const isLoggedIn = !!token;

  const totalItems = cart.reduce((sum, item) => sum + (item.qty || 0), 0);

  const handleLogout = () => {
    localStorage.removeItem('token');
    if (resetSessionCart) {
      resetSessionCart();
    }
    window.location.href = '/signin';
  };

  return (
    <header className="sticky top-0 z-40 w-full bg-[#FFF9EE]/95 backdrop-blur-md border-b border-[#5C5140]/10">
      <nav className="mx-auto flex h-[80px] max-w-[1440px] items-center justify-between px-6 lg:px-16">

        {/* --- LOGO + COMPANY NAME LOCKUP --- */}
        <Link to="/" className="flex items-center gap-3 group">
          <BrandLogo className="w-[39px] h-[43px] shrink-0 transition-transform duration-300 group-hover:scale-105" />
          <CompanyNameText className="w-[191px] h-[29px] hidden sm:block" />
          <span className="font-serif text-[20px] font-bold text-[#3A332B] tracking-wider uppercase sm:hidden">
            Coloured Corners
          </span>
        </Link>

        {/* --- NAV LINKS & ACTIONS --- */}
        <div className="flex items-center gap-4 lg:gap-6 text-sm font-medium text-[#5C5140]">

          {/* Navigation Links (Desktop) */}
          <div className="hidden md:flex items-center gap-3">
            <Link
              to="/dashboard"
              className="flex h-[35px] items-center justify-center rounded-[8px] bg-[#DBD0BC]/60 px-3.5 text-[#5C5140] transition-colors hover:bg-[#DBD0BC] active:scale-95"
            >
              Shop
            </Link>
            <Link
              to="/dashboard?category=Tableware"
              className="flex h-[35px] items-center justify-center rounded-[8px] px-3 text-[#5C5140]/80 transition-colors hover:text-[#3A332B] hover:bg-[#DBD0BC]/30"
            >
              Tableware
            </Link>
            <Link
              to="/dashboard?category=Beddings"
              className="flex h-[35px] items-center justify-center rounded-[8px] px-3 text-[#5C5140]/80 transition-colors hover:text-[#3A332B] hover:bg-[#DBD0BC]/30"
            >
              Beddings
            </Link>
          </div>

          {/* Action Icons & Auth */}
          <div className="flex items-center gap-3 sm:gap-4">

            {/* Search Button */}
            <button
              onClick={() => navigate('/dashboard')}
              className="flex h-[38px] w-[38px] items-center justify-center rounded-full bg-white/70 border border-[#E8E1D3] text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all shadow-2xs cursor-pointer"
              title="Search Collection"
              aria-label="Search Collection"
            >
              <SearchIcon />
            </button>

            {/* Cart Button with Dynamic Badge */}
            <button
              onClick={() => setIsCartOpen(true)}
              className="relative flex h-[38px] w-[38px] items-center justify-center rounded-full bg-white/70 border border-[#E8E1D3] text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all shadow-2xs cursor-pointer"
              title="View Basket"
              aria-label="View Basket"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="21" r="1"></circle>
                <circle cx="20" cy="21" r="1"></circle>
                <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path>
              </svg>

              {totalItems > 0 && (
                <span className="absolute -top-1.5 -right-1.5 bg-[#5F5444] text-[#FFF9EE] text-[10px] font-bold h-5 min-w-[20px] px-1 flex items-center justify-center rounded-full border-2 border-[#FFF9EE] shadow-xs animate-in zoom-in-50 duration-200">
                  {totalItems}
                </span>
              )}
            </button>

            {/* Auth / Profile Button */}
            {isLoggedIn ? (
              <div className="flex items-center gap-2">
                <Link
                  to="/profile"
                  className="flex h-[38px] items-center gap-1.5 rounded-full bg-white/70 border border-[#E8E1D3] px-3 text-[#5C5140] hover:text-[#3A332B] hover:bg-white transition-all text-xs font-semibold shadow-2xs"
                  title="My Account"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                    <circle cx="12" cy="7" r="4"></circle>
                  </svg>
                  <span className="hidden sm:inline">Account</span>
                </Link>

                <button
                  onClick={handleLogout}
                  className="flex h-[35px] items-center justify-center rounded-[8px] bg-[#5C5140] px-3 text-xs font-medium text-white transition-colors hover:bg-[#3A332B] cursor-pointer"
                >
                  Log out
                </button>
              </div>
            ) : (
              <Link
                to="/signin"
                className="flex h-[35px] items-center justify-center rounded-[8px] bg-[#5C5140] px-4 text-xs font-medium text-white transition-colors hover:bg-[#3A332B] active:scale-95 shadow-xs"
              >
                Log in
              </Link>
            )}

          </div>

        </div>

      </nav>
    </header>
  );
}
