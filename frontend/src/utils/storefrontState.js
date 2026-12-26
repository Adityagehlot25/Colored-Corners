/**
 * Pure view-state derivation for the basket drawer.
 * Guarantees that failed or unresolved requests never render "Your basket is empty",
 * and prevents checkout from unconfirmed/stale/loading/error basket state.
 */
export function getCartDrawerViewState({
  items = [],
  isLoading = false,
  hasLoaded = false,
  error = null,
  isSessionExpired = false,
}) {
  const safeItems = Array.isArray(items) ? items : [];
  const itemCount = safeItems.length;
  const hasError = Boolean(error);
  const showItems = itemCount > 0;
  const showLoading = Boolean(isLoading) && !showItems;
  const showEmpty = !hasError && !isLoading && Boolean(hasLoaded) && !showItems;
  const itemsUnconfirmed = showItems && (Boolean(isLoading) || hasError || !hasLoaded);
  const canProceedToCheckout =
    showItems && !isLoading && Boolean(hasLoaded) && !hasError && !isSessionExpired;

  return {
    showErrorBanner: hasError,
    showLoading,
    showEmpty,
    showItems,
    itemsUnconfirmed,
    canProceedToCheckout,
    recoveryAction: hasError ? (isSessionExpired ? 'sign_in' : 'retry') : null,
  };
}

/**
 * Pure view-state derivation for the primary catalogue product grid.
 * Separates loading, failure, genuinely empty success, and populated success.
 */
export function getCatalogueViewState({ status = 'loading', items = [] }) {
  const itemCount = Array.isArray(items) ? items.length : 0;
  const isLoading = status === 'loading';
  const isError = status === 'error';
  const isEmpty = status === 'success' && itemCount === 0;
  const isSuccess = status === 'success' && itemCount > 0;

  return {
    isLoading,
    isError,
    isEmpty,
    isSuccess,
  };
}
