import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useCart } from '../context/CartContext';
import { setLocalSessionToken } from '../utils/sessionManager';

export default function OAuthSuccess() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { mergeGuestCart, fetchCart } = useCart() || {};
  const status = 'Authenticating with Google... ⏳';

  useEffect(() => {
    let cancelled = false;

    const completeOAuthLogin = async () => {
      const token = searchParams.get('token');

      if (!token) {
        toast.error('Google Authentication Failed');
        navigate('/signin');
        return;
      }

      const guestId = localStorage.getItem('guestId');
      setLocalSessionToken(token);
      localStorage.removeItem('needsOnboarding');
      localStorage.removeItem('pendingRole');

      try {
        if (guestId && mergeGuestCart) {
          await mergeGuestCart(guestId);
        } else if (fetchCart) {
          await fetchCart();
        }
      } catch (err) {
        console.error('OAuth post-login cart merge failed:', err);
        toast.error('Signed in, but your guest basket could not be merged right now.');
      }

      if (!cancelled) {
        navigate('/dashboard');
      }
    };

    completeOAuthLogin();
    return () => {
      cancelled = true;
    };
  }, [searchParams, navigate, mergeGuestCart, fetchCart]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FFF9EE] text-[#5C5140] px-6 text-center">
      <h2 className="text-[var(--text-heading-xl-m)] leading-[var(--text-heading-xl-m--line-height)] tracking-[var(--text-heading-xl-m--letter-spacing)] lg:text-[var(--text-heading-xl-d)] lg:leading-[var(--text-heading-xl-d--line-height)] lg:tracking-[var(--text-heading-xl-d--letter-spacing)] text-[#3A332B] font-serif">
        {status}
      </h2>
    </div>
  );
}
