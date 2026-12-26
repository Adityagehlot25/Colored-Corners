import { useCallback, useEffect, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  cancelSellerOrder,
  checkManualPaymentRefundStatus,
  fetchManualPaymentResolutions,
  fetchSellerOrders,
  restoreCancelledOrderInventory,
  updateSellerOrderStatus,
} from '../../utils/sellerApi';
import { readSessionToken } from '../../utils/sessionManager';
import { formatOrderItemDisplayFrontend, formatPaiseToInr, priceToPaise } from '../../utils/cartHelpers';

const FALLBACK_TRANSITIONS = Object.freeze({
  PENDING: [],
  PAID: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['SHIPPED', 'CANCELLED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
});

const RESOLUTION_REASON_LABELS = Object.freeze({
  ORDER_CANCELLED_PRE_DISPATCH: 'Order cancelled prior to dispatch',
  ORDER_ALREADY_CANCELLED: 'Late payment on cancelled order',
  LATE_PAYMENT_OUT_OF_STOCK: 'Late payment — stock unavailable',
  LATE_PAYMENT_PRODUCT_UNAVAILABLE: 'Late payment — product unavailable',
  DUPLICATE_CAPTURED_PAYMENT: 'Duplicate captured payment',
  AMOUNT_MISMATCH: 'Payment amount/currency mismatch',
  INCOMPLETE_RESERVATIONS: 'Incomplete reservation coverage',
  FINALIZATION_STOCK_UNAVAILABLE: 'Finalization stock unavailable',
  FINALIZATION_FAILED: 'Finalization failed',
});

const RESOLUTION_STATUS_BADGES = Object.freeze({
  OPEN: 'bg-red-500/15 text-red-400 border-red-500/30',
  REFUND_INITIATED_EXTERNAL: 'bg-yellow-500/15 text-yellow-400 border-yellow-500/30',
  PARTIALLY_REFUNDED: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  EXTERNALLY_REFUNDED: 'bg-green-500/15 text-green-400 border-green-500/30',
  RESOLVED_MANUALLY: 'bg-green-500/15 text-green-400 border-green-500/30',
});

export default function SellerOrdersPage() {
  const {
    orders,
    ordersStatus,
    ordersError,
    refreshOrders,
    handleSessionFailure,
  } = useOutletContext();

  const [activeTab, setActiveTab] = useState('fulfillment'); // 'fulfillment' | 'closed' | 'resolutions'
  const [allOrders, setAllOrders] = useState([]);
  const [allOrdersLoading, setAllOrdersLoading] = useState(false);
  const [resolutions, setResolutions] = useState([]);
  const [resolutionsLoading, setResolutionsLoading] = useState(false);

  const [shippingModal, setShippingModal] = useState({ isOpen: false, order: null });
  const [trackingData, setTrackingData] = useState({ carrier: '', trackingId: '' });

  const [cancelModal, setCancelModal] = useState({ isOpen: false, order: null });
  const [cancelReason, setCancelReason] = useState('');

  const [restoreModal, setRestoreModal] = useState({ isOpen: false, order: null });
  const [restoreConfirmed, setRestoreConfirmed] = useState(false);
  const [restoreQuantities, setRestoreQuantities] = useState({});
  const [isMutating, setIsMutating] = useState(false);

  const [checkingResolutionIds, setCheckingResolutionIds] = useState({});
  const [refundCheckFeedback, setRefundCheckFeedback] = useState({});
  const isMountedRef = useRef(true);
  const checkingResolutionIdsRef = useRef(new Set());

  useEffect(() => {
    isMountedRef.current = true;
    const activeSet = checkingResolutionIdsRef.current;
    return () => {
      isMountedRef.current = false;
      activeSet.clear();
    };
  }, []);

  const loadClosedAndResolutions = useCallback(async ({ showLoading = true } = {}) => {
    const token = localStorage.getItem('token');
    if (!token) return;
    if (showLoading) {
      setAllOrdersLoading(true);
      setResolutionsLoading(true);
    }
    try {
      const [allData, resData] = await Promise.all([
        fetchSellerOrders({ token, scope: 'all' }),
        fetchManualPaymentResolutions({ token }),
      ]);
      setAllOrders(allData);
      setResolutions(resData);
    } catch (err) {
      handleSessionFailure(err, 'Failed to load order records.', token);
    } finally {
      setAllOrdersLoading(false);
      setResolutionsLoading(false);
    }
  }, [handleSessionFailure]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadClosedAndResolutions();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadClosedAndResolutions]);

  const refreshAllViews = useCallback(async () => {
    refreshOrders();
    await loadClosedAndResolutions();
  }, [loadClosedAndResolutions, refreshOrders]);

  const handleCheckRefundStatus = useCallback(
    async (resolutionRow) => {
      const resolutionId = resolutionRow?.id;
      if (!resolutionId || checkingResolutionIdsRef.current.has(resolutionId)) {
        return;
      }

      const token = readSessionToken();
      if (!token) {
        handleSessionFailure({ response: { status: 401 } });
        return;
      }

      checkingResolutionIdsRef.current.add(resolutionId);
      setCheckingResolutionIds((prev) => ({ ...prev, [resolutionId]: true }));
      setRefundCheckFeedback((prev) => {
        if (!prev[resolutionId]) return prev;
        const next = { ...prev };
        delete next[resolutionId];
        return next;
      });

      try {
        const data = await checkManualPaymentRefundStatus({ token, resolutionId });
        if (!isMountedRef.current || readSessionToken() !== token) {
          return;
        }

        const updatedRes = data?.resolution;
        const checkResult = data?.checkResult;
        if (updatedRes) {
          setResolutions((prev) =>
            prev.map((row) =>
              row.id === resolutionId ? { ...row, ...updatedRes } : row
            )
          );
        }

        setRefundCheckFeedback((prev) => ({
          ...prev,
          [resolutionId]: {
            kind:
              checkResult?.outcome === 'FULLY_REFUNDED' || checkResult?.outcome === 'PARTIALLY_REFUNDED'
                ? 'success'
                : checkResult?.outcome === 'PENDING_ONLY'
                  ? 'pending'
                  : checkResult?.outcome === 'FAILED_ONLY'
                    ? 'warning'
                    : 'info',
            message:
              checkResult?.message ||
              'Refund status checked against Razorpay.',
            checkedAt: checkResult?.checkedAt || null,
          },
        }));

        if (checkResult?.changed) {
          await refreshAllViews();
        }
      } catch (err) {
        if (!isMountedRef.current || readSessionToken() !== token) {
          return;
        }
        const { handled, classified } = handleSessionFailure(
          err,
          'Could not check refund status right now. Previous verified balance is preserved.',
          token
        );
        const msg = handled
          ? classified.message
          : err?.response?.data?.message ||
            'Could not check refund status right now. Previous verified balance is preserved.';
        setRefundCheckFeedback((prev) => ({
          ...prev,
          [resolutionId]: {
            kind: 'error',
            message: msg,
          },
        }));
      } finally {
        checkingResolutionIdsRef.current.delete(resolutionId);
        if (isMountedRef.current) {
          setCheckingResolutionIds((prev) => {
            const next = { ...prev };
            delete next[resolutionId];
            return next;
          });
        }
      }
    },
    [handleSessionFailure, refreshAllViews]
  );

  const executeStatusUpdate = async (orderId, newStatus, carrier = null, trackingId = null) => {
    if (isMutating) return;
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } });
      return;
    }

    setIsMutating(true);
    try {
      await updateSellerOrderStatus({
        token,
        orderId,
        status: newStatus,
        carrier,
        trackingId,
      });

      toast.success(`Order marked as ${newStatus}`);
      await refreshAllViews();
    } catch (err) {
      const { handled, classified } = handleSessionFailure(err, 'Failed to update order status');
      if (handled) {
        toast.error(classified.message);
      } else {
        toast.error(err.response?.data?.msg || err.response?.data?.message || 'Failed to update order status');
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleStatusChange = (order, newStatus) => {
    if (newStatus === order.status) return;

    if (newStatus === 'SHIPPED') {
      setTrackingData({
        carrier: order.carrier || '',
        trackingId: order.trackingId || '',
      });
      setShippingModal({ isOpen: true, order });
      return;
    }

    if (newStatus === 'CANCELLED') {
      setCancelReason('');
      setCancelModal({ isOpen: true, order });
      return;
    }

    void executeStatusUpdate(order.id, newStatus);
  };

  const handleShippingSubmit = (e) => {
    e.preventDefault();
    if (!shippingModal.order) return;
    const orderId = shippingModal.order.id;
    setShippingModal({ isOpen: false, order: null });
    void executeStatusUpdate(
      orderId,
      'SHIPPED',
      trackingData.carrier,
      trackingData.trackingId
    );
  };

  const handleConfirmCancel = async (e) => {
    e.preventDefault();
    if (!cancelModal.order || isMutating) return;
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } });
      return;
    }

    setIsMutating(true);
    try {
      await cancelSellerOrder({
        token,
        orderId: cancelModal.order.id,
        reason: cancelReason,
      });
      toast.success('Order cancelled. Payment resolution status updated.');
      setCancelModal({ isOpen: false, order: null });
      await refreshAllViews();
    } catch (err) {
      const { handled, classified } = handleSessionFailure(err, 'Failed to cancel order.');
      toast.error(
        handled
          ? classified.message
          : err.response?.data?.msg || err.response?.data?.message || 'Failed to cancel order.'
      );
    } finally {
      setIsMutating(false);
    }
  };

  const openRestoreModal = (order) => {
    const initialQty = {};
    for (const item of order.items || []) {
      initialQty[item.id] = Number(item.quantity || 0);
    }
    setRestoreQuantities(initialQty);
    setRestoreConfirmed(false);
    setRestoreModal({ isOpen: true, order });
  };

  const handleConfirmRestore = async (e) => {
    e.preventDefault();
    if (!restoreModal.order || !restoreConfirmed || isMutating) return;
    const token = localStorage.getItem('token');
    if (!token) {
      handleSessionFailure({ response: { status: 401 } });
      return;
    }

    const itemsPayload = (restoreModal.order.items || []).map((item) => ({
      orderItemId: item.id,
      restoreQuantity: Number(restoreQuantities[item.id] ?? 0),
    }));

    setIsMutating(true);
    try {
      await restoreCancelledOrderInventory({
        token,
        orderId: restoreModal.order.id,
        confirmSellable: true,
        items: itemsPayload,
      });
      toast.success('Confirmed sellable inventory restored once.');
      setRestoreModal({ isOpen: false, order: null });
      await refreshAllViews();
    } catch (err) {
      const { handled, classified } = handleSessionFailure(err, 'Failed to restore inventory.');
      toast.error(
        handled
          ? classified.message
          : err.response?.data?.msg || err.response?.data?.message || 'Failed to restore inventory.'
      );
    } finally {
      setIsMutating(false);
    }
  };

  const newOrdersCount = orders.filter((o) => o.status === 'PAID').length;
  const closedOrders = allOrders.filter(
    (o) =>
      o.status === 'DELIVERED' ||
      o.status === 'CANCELLED' ||
      o.paymentState === 'MANUAL_RESOLUTION_REQUIRED' ||
      o.paymentState === 'EXTERNALLY_RESOLVED'
  );
  const openResolutionsCount = resolutions.filter(
    (r) =>
      r.status === 'OPEN' ||
      r.status === 'REFUND_INITIATED_EXTERNAL' ||
      r.status === 'PARTIALLY_REFUNDED'
  ).length;

  const renderOrderCard = (order, { showActions = true } = {}) => {
    const availableStatuses = Array.isArray(order.allowedTransitions)
      ? order.allowedTransitions
      : FALLBACK_TRANSITIONS[order.status] || [];

    const totalFormatted = formatPaiseToInr(priceToPaise(order.amount));
    const subtotalFormatted = formatPaiseToInr(priceToPaise(order.subtotal ?? order.amount));
    const shippingFormatted =
      order.shippingAmount !== null && order.shippingAmount !== undefined
        ? formatPaiseToInr(priceToPaise(order.shippingAmount))
        : null;

    return (
      <div
        key={order.id}
        className="bg-white/5 p-6 rounded-2xl border border-[#222] flex flex-col md:flex-row gap-6"
      >
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5 mb-2">
            <span className="text-xs text-gray-400 font-mono">
              ID: {order.id.split('-')[0]}
            </span>
            <span
              className={`text-xs font-bold px-2.5 py-1 rounded ${
                order.status === 'PAID'
                  ? 'bg-green-600/20 text-green-400'
                  : order.status === 'PROCESSING'
                    ? 'bg-yellow-600/20 text-yellow-400'
                    : order.status === 'SHIPPED'
                      ? 'bg-blue-600/20 text-blue-400'
                      : order.status === 'DELIVERED'
                        ? 'bg-emerald-600/20 text-emerald-400'
                        : 'bg-red-600/20 text-red-400'
              }`}
            >
              {order.status}
            </span>
            {order.paymentState && (
              <span
                className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                  order.paymentState === 'FINALIZED'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25'
                    : order.paymentState === 'MANUAL_RESOLUTION_REQUIRED'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                      : 'bg-white/10 text-gray-300 border-[#444]'
                }`}
              >
                Payment: {order.paymentState}
              </span>
            )}
            {order.paymentEnvironment === 'TEST' && (
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Test Mode
              </span>
            )}
            {order.isHistoricalUnverified && (
              <span className="text-[11px] px-2 py-0.5 rounded bg-gray-700/40 text-gray-300 border border-gray-600/40">
                Historical Order (Unverified Pre-4C)
              </span>
            )}
          </div>

          <h2 className="font-sans font-bold text-lg mb-1 text-white">
            {order.user?.firstName} {order.user?.lastName}
            {order.user?.email && (
              <span className="text-xs font-normal text-gray-400 ml-2">({order.user.email})</span>
            )}
          </h2>

          {order.shippingAddress && (
            <p className="text-sm text-gray-400 mb-4 whitespace-pre-wrap">
              {order.shippingAddress.recipientName ? `${order.shippingAddress.recipientName}\n` : ''}
              {order.shippingAddress.flat}, {order.shippingAddress.building}
              {order.shippingAddress.line2 ? `, ${order.shippingAddress.line2}` : ''}
              {'\n'}
              {order.shippingAddress.city}, {order.shippingAddress.state} - {order.shippingAddress.pin}
              {'\n'}
              📞 {order.shippingAddress.phone}
            </p>
          )}

          <div className="bg-[#111] p-3.5 rounded-lg border border-[#333]">
            <h3 className="font-sans text-xs text-gray-400 uppercase tracking-wider mb-2">
              Order Items:
            </h3>
            <div className="divide-y divide-[#222]">
              {(order.items || []).map((item) => {
                const disp = formatOrderItemDisplayFrontend(item);
                return (
                  <div key={item.id} className="text-sm flex justify-between gap-3 py-2 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="text-white font-medium">
                        {disp.quantity}× {disp.name}
                      </p>
                      <p className="text-xs text-gray-400 mt-0.5">
                        {disp.variantLabel ? `${disp.variantLabel} · ` : ''}
                        {disp.sku ? <span className="font-mono">SKU: {disp.sku}</span> : null}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-white font-medium">{disp.lineSubtotalFormatted}</p>
                      <p className="text-[11px] text-gray-400">{disp.unitPriceFormatted} each</p>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-[#222] mt-2.5 pt-2.5 flex flex-wrap justify-between gap-2 text-xs text-gray-400">
              <span>Subtotal: {subtotalFormatted}</span>
              {shippingFormatted !== null && <span>Shipping: {shippingFormatted}</span>}
              <span className="text-white font-semibold">Total: {totalFormatted}</span>
            </div>
          </div>

          {order.status === 'CANCELLED' && (
            <div className="mt-3 p-3 rounded-lg bg-red-950/30 border border-red-900/40 text-xs text-gray-300 space-y-1">
              <p>
                <strong className="text-red-300">Cancelled</strong>
                {order.cancellationReason ? ` — ${order.cancellationReason}` : ''}
              </p>
              {order.paymentState && (
                <p>
                  Financial status:{' '}
                  <span className="font-mono text-amber-300">{order.paymentState}</span>
                </p>
              )}
              {order.inventoryRestoredAt && (
                <p className="text-emerald-300">
                  Sellable inventory restored ({order.inventoryRestorationSummary?.totalRestoredUnits || 0} unit(s)) on{' '}
                  {new Date(order.inventoryRestoredAt).toLocaleDateString('en-IN')}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="w-full md:w-64 flex flex-col justify-end gap-3 border-t md:border-t-0 md:border-l border-[#333] pt-4 md:pt-0 md:pl-6">
          {showActions && availableStatuses.length > 0 ? (
            <>
              <span className="text-sm text-gray-400 block">Update Status:</span>
              <select
                aria-label={`Update status for order ${order.id.split('-')[0]}`}
                value={order.status}
                disabled={isMutating}
                onChange={(e) => handleStatusChange(order, e.target.value)}
                className="w-full p-3 bg-[#111] border border-[#444] rounded-lg text-white focus:outline-none focus:border-green-500 cursor-pointer disabled:opacity-50"
              >
                <option value={order.status} disabled>
                  {order.status}
                </option>
                {availableStatuses.map((status) => (
                  <option key={status} value={status}>
                    {status === 'CANCELLED' ? 'Cancel Order (Pre-Dispatch)' : `Mark as ${status}`}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <div className="p-3 bg-[#111] border border-[#333] rounded-lg text-gray-400 text-xs text-center">
              {order.status} (Terminal)
            </div>
          )}

          {order.status === 'CANCELLED' && order.canRestoreInventory && !order.inventoryRestoredAt && (
            <button
              type="button"
              disabled={isMutating}
              onClick={() => openRestoreModal(order)}
              className="w-full px-3 py-2.5 rounded-lg bg-amber-600/20 border border-amber-500/40 text-amber-200 text-xs font-semibold hover:bg-amber-600/30 transition-colors cursor-pointer disabled:opacity-50"
            >
              Restore Sellable Inventory
            </button>
          )}

          {order.status === 'CANCELLED' &&
            !order.inventoryRestoredAt &&
            !order.canRestoreInventory &&
            order.inventoryRestorationBlockedReason && (
              <div className="p-2.5 rounded-lg bg-white/[0.03] border border-[#333] text-[11px] text-gray-400">
                {order.inventoryRestorationBlockedReason}
              </div>
            )}

          {(order.carrier || order.trackingId) && (
            <div className="text-xs text-gray-400 mt-1 space-y-0.5 break-all">
              {order.carrier && (
                <p>
                  Carrier: <span className="text-gray-200">{order.carrier}</span>
                </p>
              )}
              {order.trackingId && (
                <p>
                  Tracking: <span className="font-mono text-gray-200">{order.trackingId}</span>
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    /* Preserved legacy dark-themed Order Management surface (visual restyling deferred to Phase 6) */
    <div className="bg-[#0A0A0A] text-white font-sans rounded-2xl p-6 sm:p-8 border border-[#222] shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#333] pb-4 mb-5">
        <div className="flex items-center gap-3">
          <h1 className="font-sans text-2xl sm:text-3xl font-bold text-white">
            🚚 Centralized Orders
          </h1>
          {newOrdersCount > 0 && (
            <span className="bg-green-600 text-white text-xs px-2.5 py-1 rounded-full font-semibold">
              {newOrdersCount} New
            </span>
          )}
          {openResolutionsCount > 0 && (
            <span className="bg-amber-600 text-white text-xs px-2.5 py-1 rounded-full font-semibold">
              {openResolutionsCount} Manual Payment{openResolutionsCount === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => refreshAllViews()}
          disabled={ordersStatus === 'loading' || allOrdersLoading || resolutionsLoading}
          className="px-3.5 py-1.5 rounded-lg bg-[#111] border border-[#333] text-xs text-gray-300 hover:bg-[#1a1a1a] cursor-pointer disabled:opacity-50"
        >
          {ordersStatus === 'loading' ? 'Refreshing...' : 'Refresh Orders'}
        </button>
      </div>

      {/* Section Tabs: Active Fulfillment vs Completed/Cancelled vs Manual Payment Resolutions */}
      <div className="flex flex-wrap gap-2 mb-6">
        <button
          type="button"
          onClick={() => setActiveTab('fulfillment')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
            activeTab === 'fulfillment'
              ? 'bg-white text-[#0A0A0A] border-white'
              : 'bg-[#111] text-gray-300 border-[#333] hover:bg-[#1a1a1a]'
          }`}
        >
          Ready for Fulfillment ({orders.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('closed')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
            activeTab === 'closed'
              ? 'bg-white text-[#0A0A0A] border-white'
              : 'bg-[#111] text-gray-300 border-[#333] hover:bg-[#1a1a1a]'
          }`}
        >
          Delivered, Cancelled &amp; On Hold ({closedOrders.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('resolutions')}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
            activeTab === 'resolutions'
              ? 'bg-amber-400 text-[#0A0A0A] border-amber-400'
              : 'bg-[#111] text-amber-300 border-amber-500/30 hover:bg-[#1a1a1a]'
          }`}
        >
          Manual Payment Resolutions ({resolutions.length})
        </button>
      </div>

      {activeTab === 'fulfillment' && (
        <>
          {ordersStatus === 'loading' && orders.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-400 text-sm">Loading fulfillment queue...</p>
            </div>
          ) : ordersStatus === 'error' ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#333] text-center space-y-3">
              <p className="text-red-400 text-sm">{ordersError || 'Failed to load orders.'}</p>
              <button
                type="button"
                onClick={() => refreshAllViews()}
                className="px-4 py-2 rounded-lg bg-green-600 text-white text-sm font-medium hover:bg-green-500 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : orders.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-500">No active orders ready for fulfillment right now.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {orders.map((order) => renderOrderCard(order, { showActions: true }))}
            </div>
          )}
        </>
      )}

      {activeTab === 'closed' && (
        <>
          {allOrdersLoading && closedOrders.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-400 text-sm">Loading completed and cancelled orders...</p>
            </div>
          ) : closedOrders.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-500">No delivered or cancelled orders yet.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {closedOrders.map((order) =>
                renderOrderCard(order, { showActions: Boolean(order.canCancel) })
              )}
            </div>
          )}
        </>
      )}

      {activeTab === 'resolutions' && (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-amber-950/25 border border-amber-500/30 text-xs text-amber-200 leading-relaxed">
            Payments listed below require manual assistance (e.g. cancelled pre-dispatch orders, duplicate captures, or late captures after stock depletion). Initiate refunds externally in your Razorpay Dashboard — verified refund webhooks or the per-row <strong>Check refund status</strong> button update refunded and outstanding balances here (read-only lookup; never issues refunds).
          </div>

          {resolutionsLoading && resolutions.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-400 text-sm">Loading manual payment resolutions...</p>
            </div>
          ) : resolutions.length === 0 ? (
            <div className="bg-white/5 p-8 rounded-2xl border border-[#222] text-center">
              <p className="text-gray-500">No manual payment resolutions recorded.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {resolutions.map((res) => {
                const isChecking = Boolean(checkingResolutionIds[res.id]);
                const feedback = refundCheckFeedback[res.id] || null;
                return (
                  <div
                    key={res.id}
                    data-testid={`resolution-row-${res.id}`}
                    className="bg-white/5 p-5 rounded-2xl border border-[#222] space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                        <span className="font-mono text-xs text-gray-300">
                          Order #{res.orderReference || res.orderId.split('-')[0]}
                        </span>
                        <span className="font-mono text-xs text-gray-400 break-all">
                          Payment: {res.rzpPaymentId}
                        </span>
                        {res.paymentEnvironment === 'TEST' && (
                          <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            Test Mode
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${
                            RESOLUTION_STATUS_BADGES[res.status] || RESOLUTION_STATUS_BADGES.OPEN
                          }`}
                        >
                          {res.status}
                        </span>
                        <button
                          type="button"
                          data-testid={`check-refund-btn-${res.id}`}
                          disabled={isChecking}
                          onClick={() => void handleCheckRefundStatus(res)}
                          className="px-3 py-1.5 rounded-lg border border-amber-400/40 bg-amber-500/10 text-amber-200 text-xs font-semibold hover:bg-amber-500/20 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {isChecking ? 'Checking...' : 'Check refund status'}
                        </button>
                      </div>
                    </div>

                    <p className="text-sm text-white font-medium">
                      {RESOLUTION_REASON_LABELS[res.reason] || res.reason}
                    </p>
                    {res.details && <p className="text-xs text-gray-400">{res.details}</p>}

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[#222] text-xs">
                      <div>
                        <span className="text-gray-500 block">Captured Amount</span>
                        <strong className="text-white text-sm">
                          {formatPaiseToInr(res.capturedAmountPaise)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-gray-500 block">Verified Refunded</span>
                        <strong className="text-emerald-400 text-sm">
                          {res.hasVerifiedRefund
                            ? formatPaiseToInr(res.refundedAmountPaise)
                            : '₹0 (Not verified)'}
                        </strong>
                      </div>
                      <div>
                        <span className="text-gray-500 block">Outstanding Balance</span>
                        <strong
                          className={`text-sm ${
                            res.outstandingAmountPaise > 0 ? 'text-amber-300' : 'text-gray-400'
                          }`}
                        >
                          {formatPaiseToInr(res.outstandingAmountPaise)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-gray-500 block">Order State</span>
                        <span className="text-gray-200 font-mono">
                          {res.orderStatus} / {res.paymentState}
                        </span>
                      </div>
                    </div>

                    {(res.hasPendingRefund || res.hasFailedRefund || res.hasAmbiguousLegacyRefund || res.verifiedVia) && (
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-gray-400">
                        {res.hasPendingRefund && (
                          <span className="text-yellow-300">
                            Pending confirmation: {formatPaiseToInr(res.pendingRefundPaise)} ({res.pendingRefundCount})
                          </span>
                        )}
                        {res.hasFailedRefund && (
                          <span className="text-red-300">
                            Failed refund attempt(s): {formatPaiseToInr(res.failedRefundPaise)} ({res.failedRefundCount})
                          </span>
                        )}
                        {res.hasAmbiguousLegacyRefund && (
                          <span className="text-amber-300">
                            Legacy refund ID recorded without verified amount — manual review advised.
                          </span>
                        )}
                        {res.verifiedVia && (
                          <span>
                            Source: <span className="font-mono text-gray-300">{res.verifiedVia}</span>
                          </span>
                        )}
                      </div>
                    )}

                    {feedback && (
                      <div
                        role={feedback.kind === 'error' ? 'alert' : 'status'}
                        data-testid={`resolution-feedback-${res.id}`}
                        className={`p-3 rounded-lg border text-xs ${
                          feedback.kind === 'error'
                            ? 'bg-red-950/30 border-red-500/40 text-red-300'
                            : feedback.kind === 'success'
                              ? 'bg-emerald-950/30 border-emerald-500/35 text-emerald-300'
                              : feedback.kind === 'pending'
                                ? 'bg-yellow-950/30 border-yellow-500/35 text-yellow-200'
                                : feedback.kind === 'warning'
                                  ? 'bg-amber-950/30 border-amber-500/35 text-amber-200'
                                  : 'bg-white/[0.04] border-[#333] text-gray-300'
                        }`}
                      >
                        {feedback.message}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* --- OPTIONAL SHIPPING INFO MODAL --- */}
      {shippingModal.isOpen && (
        <div className="fixed inset-0 bg-black/80 flex justify-center items-center z-[1000] p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="shipping-modal-title"
            className="bg-[#1A1A1A] p-8 rounded-2xl w-full max-w-[420px] border border-[#333] shadow-2xl text-white"
          >
            <h2 id="shipping-modal-title" className="font-sans text-xl font-bold mb-2 text-white">
              Mark Order Shipped
            </h2>
            <p className="text-sm text-gray-400 mb-6">
              Carrier and tracking details are optional. Leave blank if dispatching without courier tracking.
            </p>

            <form onSubmit={handleShippingSubmit} className="flex flex-col gap-4">
              <input
                maxLength={80}
                placeholder="Carrier (Optional, e.g., BlueDart, India Post)"
                value={trackingData.carrier}
                onChange={(e) => setTrackingData({ ...trackingData, carrier: e.target.value })}
                className="p-3 bg-[#0A0A0A] text-white border border-[#444] rounded-lg focus:outline-none focus:border-green-600"
              />
              <input
                maxLength={100}
                placeholder="Tracking Number (Optional)"
                value={trackingData.trackingId}
                onChange={(e) => setTrackingData({ ...trackingData, trackingId: e.target.value })}
                className="p-3 bg-[#0A0A0A] text-white border border-[#444] rounded-lg focus:outline-none focus:border-green-600"
              />

              <div className="flex gap-3 mt-4">
                <button
                  type="button"
                  onClick={() => setShippingModal({ isOpen: false, order: null })}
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

      {/* --- PRE-DISPATCH CANCELLATION MODAL --- */}
      {cancelModal.isOpen && cancelModal.order && (
        <div className="fixed inset-0 bg-black/80 flex justify-center items-center z-[1000] p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancel-modal-title"
            className="bg-[#1A1A1A] p-7 rounded-2xl w-full max-w-[440px] border border-[#333] shadow-2xl text-white"
          >
            <h2 id="cancel-modal-title" className="font-sans text-xl font-bold mb-2 text-white">
              Cancel Order Before Dispatch
            </h2>
            <p className="text-xs text-gray-300 mb-4 leading-relaxed">
              Cancelling this order will record it under Manual Payment Resolutions so you can refund the customer externally in the Razorpay Dashboard. Cancelling does <strong>not</strong> issue an automatic refund or restock inventory automatically.
            </p>
            <form onSubmit={handleConfirmCancel} className="flex flex-col gap-4">
              <textarea
                rows={3}
                maxLength={500}
                placeholder="Reason for cancellation (optional)"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="p-3 bg-[#0A0A0A] text-white border border-[#444] rounded-lg text-sm focus:outline-none focus:border-red-500"
              />
              <div className="flex gap-3">
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => setCancelModal({ isOpen: false, order: null })}
                  className="flex-1 p-2.5 bg-transparent border border-[#444] text-white rounded-lg hover:bg-white/5 text-sm font-medium cursor-pointer"
                >
                  Keep Order
                </button>
                <button
                  type="submit"
                  disabled={isMutating}
                  className="flex-1 p-2.5 bg-red-600 text-white rounded-lg hover:bg-red-500 text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {isMutating ? 'Cancelling...' : 'Confirm Cancellation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- OWNER-CONFIRMED INVENTORY RESTORATION MODAL --- */}
      {restoreModal.isOpen && restoreModal.order && (
        <div className="fixed inset-0 bg-black/80 flex justify-center items-center z-[1000] p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="restore-modal-title"
            className="bg-[#1A1A1A] p-7 rounded-2xl w-full max-w-[480px] border border-[#333] shadow-2xl text-white"
          >
            <h2 id="restore-modal-title" className="font-sans text-xl font-bold mb-2 text-white">
              Restore Sellable Inventory
            </h2>
            <p className="text-xs text-gray-300 mb-4 leading-relaxed">
              This action executes <strong>at most once</strong> for this cancelled order. Confirm the exact quantities verified to remain in sellable condition.
            </p>

            <form onSubmit={handleConfirmRestore} className="space-y-4">
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {(restoreModal.order.items || []).map((item) => {
                  const disp = formatOrderItemDisplayFrontend(item);
                  const maxQty = Number(item.quantity || 0);
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-lg bg-[#111] border border-[#333] text-xs"
                    >
                      <div className="min-w-0">
                        <p className="text-white font-medium truncate">{disp.name}</p>
                        <p className="text-gray-400">
                          {disp.variantLabel || 'Standard'} · Ordered: {maxQty}
                        </p>
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={maxQty}
                        value={restoreQuantities[item.id] ?? maxQty}
                        onChange={(e) => {
                          const parsed = Math.max(0, Math.min(maxQty, parseInt(e.target.value || '0', 10) || 0));
                          setRestoreQuantities((prev) => ({ ...prev, [item.id]: parsed }));
                        }}
                        aria-label={`Restore quantity for ${disp.name}`}
                        className="w-20 p-2 bg-[#0A0A0A] border border-[#444] rounded text-white text-center"
                      />
                    </div>
                  );
                })}
              </div>

              <label className="flex items-start gap-2 text-xs text-gray-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={restoreConfirmed}
                  onChange={(e) => setRestoreConfirmed(e.target.checked)}
                  className="mt-0.5 accent-amber-500"
                />
                <span>
                  I confirm these quantities remain physically sellable and should be added back to stock once.
                </span>
              </label>

              <div className="flex gap-3">
                <button
                  type="button"
                  disabled={isMutating}
                  onClick={() => setRestoreModal({ isOpen: false, order: null })}
                  className="flex-1 p-2.5 bg-transparent border border-[#444] text-white rounded-lg hover:bg-white/5 text-sm font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!restoreConfirmed || isMutating}
                  className="flex-1 p-2.5 bg-amber-600 text-white rounded-lg hover:bg-amber-500 text-sm font-medium cursor-pointer disabled:opacity-50"
                >
                  {isMutating ? 'Restoring...' : 'Restore Inventory'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
