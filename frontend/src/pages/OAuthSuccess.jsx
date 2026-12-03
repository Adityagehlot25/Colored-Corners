import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

export default function OAuthSuccess() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const status = 'Authenticating with Google... ⏳';

  useEffect(() => {
    const token = searchParams.get('token');

    if (!token) {
      toast.error('Google Authentication Failed');
      navigate('/signin');
      return;
    }

    localStorage.setItem('token', token);
    localStorage.removeItem('needsOnboarding');
    localStorage.removeItem('pendingRole');
    navigate('/dashboard');
  }, [searchParams, navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#FFF9EE] text-[#5C5140] px-6 text-center">
      <h2 className="text-[var(--text-heading-xl-m)] leading-[var(--text-heading-xl-m--line-height)] tracking-[var(--text-heading-xl-m--letter-spacing)] lg:text-[var(--text-heading-xl-d)] lg:leading-[var(--text-heading-xl-d--line-height)] lg:tracking-[var(--text-heading-xl-d--letter-spacing)] text-[#3A332B] font-serif">
        {status}
      </h2>
    </div>
  );
}
