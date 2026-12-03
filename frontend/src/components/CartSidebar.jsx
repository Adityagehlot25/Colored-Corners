import React, { useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { buildOptimizedImageUrl } from '../utils/mediaDelivery';

export default function CartSidebar() {
  const { isCartOpen, setIsCartOpen, closeCart, cart, updateQuantity, removeFromCart } = useCart();
  const navigate = useNavigate();

  const totalItems = cart.reduce((sum, item) => sum + item.qty, 0);
  const cartTotal = cart.reduce((sum, item) => sum + (Number(item.product?.price || 0) * item.qty), 0);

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
    setIsCartOpen(false);
    const token = localStorage.getItem('token');
    if (!token) {
      navigate('/signin?redirect=/checkout');
    } else {
      navigate('/checkout');
    }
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
            <span className="bg-[#5C5140]/10 text-[#5C5140] text-[13px] font-semibold px-2.5 py-0.5 rounded-full">
              {totalItems} {totalItems === 1 ? 'item' : 'items'}
            </span>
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
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center py-12">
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
          ) : (
            cart.map((item) => {
              const product = item.product || {};
              const itemTotal = Number(product.price || 0) * item.qty;

              return (
                <div
                  key={product.id}
                  className="flex gap-4 p-3.5 bg-white rounded-xl border border-[#E8E1D3] shadow-xs hover:border-[#5C5140]/30 transition-all"
                >
                  {/* Thumbnail */}
                  <Link
                    to={`/product/${product.id}`}
                    onClick={closeCart}
                    className="w-20 h-20 rounded-lg overflow-hidden bg-[#FFF9EE] shrink-0 border border-[#E8E1D3]"
                  >
                    <img
                      src={buildOptimizedImageUrl(product.imgs?.[0], 'INVENTORY_THUMBNAIL') || 'https://via.placeholder.com/150'}
                      alt={product.name || 'Product'}
                      className="w-full h-full object-cover hover:scale-105 transition-transform duration-300"
                    />
                  </Link>

                  {/* Info + Controls */}
                  <div className="flex-1 flex flex-col justify-between min-w-0">
                    <div>
                      <Link
                        to={`/product/${product.id}`}
                        onClick={closeCart}
                        className="font-medium text-[#3A332B] text-[14px] line-clamp-2 hover:underline leading-snug"
                      >
                        {product.name || 'Handmade Item'}
                      </Link>
                      <p className="text-[12px] text-[#5C5140]/70 mt-0.5">
                        ₹{Number(product.price || 0).toLocaleString('en-IN')} each
                      </p>
                    </div>

                    <div className="flex items-center justify-between mt-3 pt-2 border-t border-gray-100">
                      {/* Quantity Controls */}
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => updateQuantity(product.id, item.qty - 1)}
                          className="w-6 h-6 rounded-md border border-[#E8E1D3] bg-[#FDFBF7] flex items-center justify-center text-[#5C5140] hover:bg-[#E8E1D3] transition-colors font-bold text-[14px] leading-none cursor-pointer"
                          aria-label="Decrease quantity"
                        >
                          −
                        </button>
                        <span className="text-[13px] font-semibold text-[#3A332B] w-5 text-center">
                          {item.qty}
                        </span>
                        <button
                          onClick={() => updateQuantity(product.id, item.qty + 1)}
                          className="w-6 h-6 rounded-md border border-[#E8E1D3] bg-[#FDFBF7] flex items-center justify-center text-[#5C5140] hover:bg-[#E8E1D3] transition-colors font-bold text-[14px] leading-none cursor-pointer"
                          aria-label="Increase quantity"
                        >
                          +
                        </button>
                      </div>

                      {/* Total & Remove */}
                      <div className="flex items-center gap-3">
                        <span className="font-bold text-[#3A332B] text-[14px]">
                          ₹{itemTotal.toLocaleString('en-IN')}
                        </span>
                        <button
                          onClick={() => removeFromCart(product.id)}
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
          )}
        </div>

        {/* Drawer Footer */}
        {cart.length > 0 && (
          <div className="p-6 border-t border-[#5C5140]/15 bg-white flex flex-col gap-3">
            <div className="flex justify-between items-center text-[15px]">
              <span className="text-[#5C5140]/80">Subtotal</span>
              <span className="font-bold text-[#3A332B] text-[20px] font-serif">
                ₹{cartTotal.toLocaleString('en-IN')}
              </span>
            </div>
            <p className="text-[11px] text-[#5C5140]/60 -mt-1">
              Shipping & taxes calculated at checkout.
            </p>

            <button
              onClick={handleCheckout}
              className="w-full mt-2 py-3.5 bg-[#5F5444] hover:bg-[#3A332B] text-[#FFF9EE] rounded-[10px] font-medium text-[15px] flex items-center justify-center gap-2 transition-all active:scale-[0.98] shadow-md cursor-pointer"
            >
              <span>Proceed to Checkout</span>
              <span className="text-lg leading-none">→</span>
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
