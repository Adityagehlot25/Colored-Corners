import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { useCart } from '../context/CartContext';

const backendUrl = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8080';

export default function OrderSuccess() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const [searchParams] = useSearchParams();
  const { cart, clearCart } = useCart() || {};

  // Extract initial values from router state or query params
  const initialOrderId =
    state?.orderId ||
    state?.order?.id ||
    searchParams.get('orderId') ||
    searchParams.get('order_id') ||
    searchParams.get('id') ||
    '';

  const initialAmount =
    state?.total ||
    state?.amount ||
    state?.order?.amount ||
    searchParams.get('total') ||
    searchParams.get('amount') ||
    '';

  const initialMethod =
    state?.paymentMethod ||
    state?.method ||
    searchParams.get('paymentMethod') ||
    searchParams.get('method') ||
    '';

  const [orderData, setOrderData] = useState({
    orderId: initialOrderId,
    paymentMethod: initialMethod || 'Online Payment',
    date: state?.date || state?.createdAt || state?.order?.createdAt || '',
    total: initialAmount,
  });

  // Ensure cart is cleared on successful order landing
  useEffect(() => {
    if (cart && cart.length > 0 && clearCart) {
      clearCart();
    }
  }, [cart, clearCart]);

  // Fetch real order from customer history if some fields are missing
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;

    let ignore = false;
    const fetchOrderDetails = async () => {
      try {
        const res = await axios.get(`${backendUrl}/orders/history`, {
          headers: { Authorization: `Bearer ${token}` },
        });

        if (!ignore && Array.isArray(res.data) && res.data.length > 0) {
          const matched = initialOrderId
            ? res.data.find((o) => String(o.id) === String(initialOrderId))
            : res.data[0];

          if (matched) {
            setOrderData((prev) => ({
              orderId: prev.orderId || matched.id || '',
              paymentMethod: prev.paymentMethod || 'Online Payment',
              date: prev.date || matched.createdAt || '',
              total: prev.total !== undefined && prev.total !== '' ? prev.total : (matched.amount || ''),
            }));
          }
        }
      } catch (err) {
        console.warn('Could not fetch order history', err);
      }
    };

    fetchOrderDetails();
    return () => {
      ignore = true;
    };
  }, [initialOrderId]);

  // Format date as DD/MM/YY (e.g. 01/12/26)
  const formatDate = (val) => {
    const dateObj = val ? new Date(val) : new Date();
    if (isNaN(dateObj.getTime())) return '—';
    const dd = String(dateObj.getDate()).padStart(2, '0');
    const mm = String(dateObj.getMonth() + 1).padStart(2, '0');
    const yy = String(dateObj.getFullYear()).slice(-2);
    return `${dd}/${mm}/${yy}`;
  };

  const displayOrderId = orderData.orderId || '—';
  const displayPaymentMethod = orderData.paymentMethod || 'Online Payment';
  const displayDate = formatDate(orderData.date);
  const displayTotal =
    orderData.total !== undefined && orderData.total !== null && orderData.total !== ''
      ? `₹${Number(orderData.total).toLocaleString('en-IN')}`
      : '—';

  return (
    <div className="min-h-screen bg-[#FFF9EE] flex flex-col font-sans">
      <Navbar />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="flex flex-col items-center gap-[40px] w-full max-w-[369px] p-[20px] rounded-[20px] border border-[rgba(92,80,64,0.20)] bg-white shadow-[0_10px_20px_0_rgba(0,0,0,0.10)]">
          {/* Inner Content Section */}
          <div className="flex flex-col justify-center items-center gap-[20px] self-stretch">
            {/* Icon + Heading Wrapper */}
            <div className="flex flex-col items-center gap-[20px] w-[233px]">
              <img
                src="/PaymentSuccessIcon.svg"
                alt="Order Placed"
                className="w-[120px] h-[100px] aspect-[6/5] object-contain select-none pointer-events-none"
              />
              <h1 className="self-stretch text-center text-[#222222] font-['Inter',sans-serif] text-[20px] font-semibold leading-normal tracking-[-0.6px]">
                Your order has been successfully placed
              </h1>
            </div>

            {/* Order Summary Details: 4 two-column rows */}
            <div className="self-stretch flex flex-col gap-3 pt-2">
              <div className="flex justify-between items-center text-[14px]">
                <span className="text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif]">
                  Order ID
                </span>
                <span
                  className="text-[#222222] font-['Inter_Display','Inter',sans-serif] font-medium text-right truncate max-w-[170px]"
                  title={displayOrderId}
                >
                  {displayOrderId}
                </span>
              </div>

              <div className="flex justify-between items-center text-[14px]">
                <span className="text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif]">
                  Payment Method
                </span>
                <span className="text-[#222222] font-['Inter_Display','Inter',sans-serif] font-medium text-right">
                  {displayPaymentMethod}
                </span>
              </div>

              <div className="flex justify-between items-center text-[14px]">
                <span className="text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif]">
                  Date &amp; Time
                </span>
                <span className="text-[#222222] font-['Inter_Display','Inter',sans-serif] font-medium text-right">
                  {displayDate}
                </span>
              </div>

              <div className="flex justify-between items-center text-[14px]">
                <span className="text-[rgba(0,0,0,0.54)] font-['Inter_Display','Inter',sans-serif]">
                  Total
                </span>
                <span className="text-[#222222] font-['Inter_Display','Inter',sans-serif] font-semibold text-right">
                  {displayTotal}
                </span>
              </div>
            </div>
          </div>

          {/* CTA Button */}
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="flex h-[51px] px-[24px] py-[16px] justify-center items-center gap-[10px] self-stretch rounded-[12px] bg-[#5C5140] hover:opacity-95 active:scale-[0.98] transition-all cursor-pointer border-none outline-none select-none"
          >
            <span className="text-white font-['Inter_Display','Inter',sans-serif] text-[16px] font-normal leading-normal tracking-[-0.48px]">
              Go to My Account
            </span>
          </button>
        </div>
      </main>

      <Footer />
    </div>
  );
}
