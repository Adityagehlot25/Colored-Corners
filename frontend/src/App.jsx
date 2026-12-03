import { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation } from 'react-router-dom';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname]);
  return null;
}

// Import all your page components
import LandingPage from './pages/LandingPage';
import SignIn from './pages/SignIn';
import SignUp from './pages/SignUp';
import PendingVerification from './pages/PendingVerification';
import VerifyEmail from './pages/VerifyEmail';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import OAuthSuccess from './pages/OAuthSuccess';
import ChooseRole from './pages/ChooseRole';
import Dashboard from './pages/Dashboard';
import SellerLayout from './components/seller/SellerLayout';
import SellerProductsPage from './pages/seller/SellerProductsPage';
import SellerProductEditorPage from './pages/seller/SellerProductEditorPage';
import SellerOrdersPage from './pages/seller/SellerOrdersPage';
import AdminDashboard from './pages/AdminDashboard';
import ProductDetail from './pages/ProductDetail';
import { CartProvider } from './context/CartContext';
import CartSidebar from './components/CartSidebar';
import Checkout from './pages/Checkout';
import OrderSuccess from './pages/OrderSuccess';
import OrderFailed from './pages/OrderFailed';
import { Toaster } from 'react-hot-toast'; // ✅ Imported correctly
import OrderHistory from './pages/OrderHistory';
import Profile from './pages/Profile';

export default function App() {
  return (
    <Router>
      <ScrollToTop />
      <CartProvider>
        <CartSidebar />
        {/* ✅ ADDED THIS BLOCK HERE */}
        <Toaster 
          position="bottom-right"
          toastOptions={{
            style: {
              background: '#1A1A1A',
              color: '#fff',
              border: '1px solid #333'
            },
            success: {
              iconTheme: {
                primary: '#16A34A',
                secondary: '#fff',
              },
            },
          }}
        />
        
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/signup" element={<SignUp />} />
          <Route path="/pending-verification" element={<PendingVerification />} />
          <Route path="/verify/:token" element={<VerifyEmail />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password/:token" element={<ResetPassword />} />
          <Route path="/oauth-success" element={<OAuthSuccess />} />
          <Route path="/choose-role" element={<ChooseRole />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route element={<SellerLayout />}>
            <Route path="/seller-dashboard" element={<SellerProductsPage />} />
            <Route path="/seller/products" element={<SellerProductsPage />} />
            <Route path="/seller/products/new" element={<SellerProductEditorPage />} />
            <Route path="/seller/products/:id/edit" element={<SellerProductEditorPage />} />
            <Route path="/seller/orders" element={<SellerOrdersPage />} />
          </Route>
          <Route path="/admin-dashboard" element={<AdminDashboard />} />
          <Route path="/product/:id" element={<ProductDetail />} />
          <Route path="/checkout" element={<Checkout />} />
          <Route path="/order-success" element={<OrderSuccess />} />
          <Route path="/order-failed" element={<OrderFailed />} />
          <Route path="/orders/history" element={<OrderHistory />} />
          <Route path="/profile" element={<Profile />} />
        </Routes>
      </CartProvider>
    </Router>
  );
}