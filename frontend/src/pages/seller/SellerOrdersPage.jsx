import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import { updateSellerOrderStatus } from '../../utils/sellerApi';

// BR-ORD-01: UI-Side State Machine validation
function getAvailableTransitions(currentStatus) {
  const rules = {
    PENDING: [],
    PAID: ['PROCESSING', 'CANCELLED'],
    PROCESSING: ['SHIPPED', 'CANCELLED'],
    SHIPPED: ['DELIVERED', 'CANCELLED'],
    DELIVERED: [],
    CANCELLED: [],
  };
  return rules[currentStatus] || [];
}

export default function SellerOrdersPage() {
  const {
    orders,
    ordersStatus,
    ordersError,
    refreshOrders,
    handleSessionFailure,
  } = useOutletContext();

  const [shippingModal, setShippingModal] = useState({ isOpen: false, orderId: null });
  const [trackingData, setTrackingData] = useState({ carrier: '', trackingId: '' });

  const executeStatusUpdate = async (orderId, newStatus, carrier = null, trackingId = null) => {
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } });
      return;
    }

    try {
      await updateSellerOrderStatus({
        token,
        orderId,
        status: newStatus,
        carrier,
        trackingId,
      });

      toast.success(`Order marked as ${newStatus}`);
      refreshOrders();
    } catch (err) {
      const { handled, classified } = handleSessionFailure(err, 'Failed to update order status');
      if (handled) {
        toast.error(classified.message);
      } else {
        toast.error(err.response?.data?.message || 'Failed to update order status');
      }
    }
  };

  const handleStatusChange = (orderId, currentStatus, newStatus) => {
    if (newStatus === currentStatus) return;

    if (newStatus === 'SHIPPED') {
      setTrackingData({ carrier: '', trackingId: '' });
      setShippingModal({ isOpen: true, orderId });
      return;
    }

    executeStatusUpdate(orderId, newStatus);
  };

  const handleShippingSubmit = (e) => {
    e.preventDefault();
    if (!trackingData.carrier || !trackingData.trackingId) {
      return toast.error('Carrier and Tracking ID are required.');
    }

    executeStatusUpdate(
      shippingModal.orderId,
      'SHIPPED',
      trackingData.carrier,
      trackingData.trackingId
    );
    setShippingModal({ isOpen: false, orderId: null });
  };

  const newOrdersCount = orders.filter((o) => o.status === 'PAID').length;

  return (
    /* Preserved legacy dark-themed Order Management surface (visual restyling deferred to Phase 6) */
    <div className="bg-[#0A0A0A] text-white font-sans rounded-2xl p-6 sm:p-8 border border-[#222] shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#333] pb-4 mb-6">
        <div className="flex items-center gap-3">
          <h1 className="font-sans text-2xl sm:text-3xl font-bold text-white">
            🚚 Live Orders
          </h1>
          {newOrdersCount > 0 && (
            <span className="bg-green-600 text-white text-xs px-2.5 py-1 rounded-full font-semibold">
              {newOrdersCount} New
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => refreshOrders()}
          disabled={ordersStatus === 'loading'}
          className="px-3.5 py-1.5 rounded-lg bg-[#111] border border-[#333] text-xs text-gray-300 hover:bg-[#1a1a1a] cursor-pointer disabled:opacity-50"
        >
          {ordersStatus === 'loading' ? 'Refreshing...' : 'Refresh Orders'}
        </button>
      </div>

      {ordersStatus === 'loading' && orders.length === 0 ? (
        <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
          <p className="text-gray-400 text-sm">Loading seller orders...</p>
        </div>
      ) : ordersStatus === 'error' ? (
        <div className="bg-white/5 p-8 rounded-2xl border border-[#333] text-center space-y-3">
          <p className="text-red-400 text-sm">{ordersError || 'Failed to load orders.'}</p>
          <button
            type="button"
            onClick={() => refreshOrders()}
            className="px-4 py-2 rounded-lg bg-green-600 text-white text-sm font-medium hover:bg-green-500 cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {orders.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-500">No active orders right now.</p>
            </div>
          ) : (
            orders.map((order) => {
              const availableStatuses = getAvailableTransitions(order.status);

              return (
                <div
                  key={order.id}
                  className="bg-white/5 p-6 rounded-2xl border border-[#222] flex flex-col md:flex-row gap-6"
                >
                  {/* Order Details */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 mb-2">
                      <span className="text-xs text-gray-500 font-mono">
                        ID: {order.id.split('-')[0]}
                      </span>
                      <span
                        className={`text-xs font-bold px-2 py-1 rounded ${
                          order.status === 'PAID'
                            ? 'bg-green-600/20 text-green-500'
                            : order.status === 'PROCESSING'
                              ? 'bg-yellow-600/20 text-yellow-500'
                              : 'bg-blue-600/20 text-blue-500'
                        }`}
                      >
                        {order.status}
                      </span>
                    </div>

                    <h2 className="font-sans font-bold text-lg mb-1 text-white">
                      {order.user?.firstName} {order.user?.lastName}
                    </h2>
                    <p className="text-sm text-gray-400 mb-4 whitespace-pre-wrap">
                      {order.shippingAddress?.flat}, {order.shippingAddress?.building}
                      {'\n'}
                      {order.shippingAddress?.city}, {order.shippingAddress?.state} -{' '}
                      {order.shippingAddress?.pin}
                      {'\n'}
                      📞 {order.shippingAddress?.phone}
                    </p>

                    <div className="bg-[#111] p-3 rounded-lg border border-[#333]">
                      <h3 className="font-sans text-xs text-gray-500 uppercase tracking-wider mb-2">
                        Items to Fulfill:
                      </h3>
                      {(order.items || []).map((item) => (
                        <div
                          key={item.id}
                          className="text-sm flex justify-between py-1 border-b border-[#222] last:border-0"
                        >
                          <span className="text-white">
                            {item.quantity}x {item.product?.name}{' '}
                            <span className="text-gray-500 text-xs">({item.product?.sku})</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="w-full md:w-64 flex flex-col justify-end gap-3 border-t md:border-t-0 md:border-l border-[#333] pt-4 md:pt-0 md:pl-6">
                    <span className="text-sm text-gray-400 block">Update Status:</span>

                    {availableStatuses.length > 0 ? (
                      <select
                        aria-label={`Update status for order ${order.id.split('-')[0]}`}
                        value={order.status}
                        onChange={(e) => handleStatusChange(order.id, order.status, e.target.value)}
                        className="w-full p-3 bg-[#111] border border-[#444] rounded-lg text-white focus:outline-none focus:border-green-500 cursor-pointer"
                      >
                        <option value={order.status} disabled>
                          {order.status}
                        </option>
                        {availableStatuses.map((status) => (
                          <option key={status} value={status}>
                            Mark as {status}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="p-3 bg-[#111] border border-[#333] rounded-lg text-gray-500 text-center cursor-not-allowed">
                        {order.status} (Locked)
                      </div>
                    )}

                    {order.trackingId && (
                      <p className="text-xs text-gray-500 mt-2">
                        Tracking: {order.carrier} - {order.trackingId}
                      </p>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* --- SHIPPING INFO MODAL --- */}
      {shippingModal.isOpen && (
        <div className="fixed inset-0 bg-black/80 flex justify-center items-center z-[1000] p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="shipping-modal-title"
            className="bg-[#1A1A1A] p-8 rounded-2xl w-full max-w-[400px] border border-[#333] shadow-2xl text-white"
          >
            <h2 id="shipping-modal-title" className="font-sans text-xl font-bold mb-2 text-white">
              Ship Order
            </h2>
            <p className="text-sm text-gray-400 mb-6">
              Enter the tracking details to notify the customer.
            </p>

            <form onSubmit={handleShippingSubmit} className="flex flex-col gap-4">
              <input
                required
                placeholder="Carrier (e.g., BlueDart, Delhivery)"
                value={trackingData.carrier}
                onChange={(e) => setTrackingData({ ...trackingData, carrier: e.target.value })}
                className="p-3 bg-[#0A0A0A] text-white border border-[#444] rounded-lg focus:outline-none focus:border-green-600"
              />
              <input
                required
                placeholder="Tracking Number"
                value={trackingData.trackingId}
                onChange={(e) => setTrackingData({ ...trackingData, trackingId: e.target.value })}
                className="p-3 bg-[#0A0A0A] text-white border border-[#444] rounded-lg focus:outline-none focus:border-green-600"
              />

              <div className="flex gap-3 mt-4">
                <button
                  type="button"
                  onClick={() => setShippingModal({ isOpen: false, orderId: null })}
                  className="flex-1 p-3 bg-transparent border border-[#444] text-white rounded-lg hover:bg-white/5 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 p-3 bg-green-600 border-none text-white rounded-lg hover:bg-green-500 font-medium cursor-pointer"
                >
                  Confirm Shipment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
