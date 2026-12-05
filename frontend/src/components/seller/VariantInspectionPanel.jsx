import { formatInrPrice, formatVariantLabel } from '../../utils/sellerInventory';

export default function VariantInspectionPanel({ product, metrics }) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];

  return (
    <div className="bg-[#FAF4E8] border-t border-[#E8E1D3] px-4 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h4 className="font-inter text-xs font-semibold uppercase tracking-wider text-[#3A332B]">
            Variant Breakdown ({variants.length})
          </h4>
          <p className="font-inter text-xs text-[#5C5140]/80 mt-0.5">
            Read-only breakdown showing physical stock, active checkout holds, and available units.
          </p>
        </div>

        {metrics.disabledVariantCount > 0 && (
          <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-[#EFE6D6] border border-[#DBD0BC] text-xs font-inter font-medium text-[#5C5140]">
            {metrics.disabledVariantCount} disabled (excluded from stock)
          </span>
        )}
      </div>

      {variants.length === 0 ? (
        <p className="font-inter text-xs text-[#5C5140]/80 py-2">
          No variant records returned for this product.
        </p>
      ) : (
        <div className="rounded-xl border border-[#E8E1D3] bg-[#FFF9EE] overflow-hidden">
          {/* Desktop Variant Table */}
          <div className="hidden md:grid md:grid-cols-[1.6fr_1.3fr_0.8fr_0.9fr_0.9fr] gap-3 px-4 py-2.5 bg-[#F4ECE0]/70 border-b border-[#E8E1D3] text-[11px] font-inter font-semibold uppercase tracking-wider text-[#5C5140]">
            <span>Variant</span>
            <span>SKU</span>
            <span>Price</span>
            <span>Stock</span>
            <span>Status</span>
          </div>

          <div className="divide-y divide-[#E8E1D3]">
            {variants.map((variant) => {
              const isEnabled = variant.isActive !== false;
              const stockNum = Number(variant.stock ?? 0);
              const reservedNum = Number(variant.reservedStock ?? 0);
              const availableNum = Number.isFinite(Number(variant.availableStock))
                ? Number(variant.availableStock)
                : Math.max(0, stockNum - reservedNum);
              const isOutOfStock = isEnabled && stockNum <= 0;

              return (
                <div
                  key={variant.id || variant.sku}
                  className="px-4 py-3 flex flex-col gap-2 md:grid md:grid-cols-[1.6fr_1.3fr_0.8fr_0.9fr_0.9fr] md:items-center md:gap-3"
                >
                  <div className="font-inter text-sm font-medium text-[#3A332B]">
                    {formatVariantLabel(variant)}
                  </div>

                  <div className="font-mono text-xs text-[#5C5140] break-all">
                    {variant.sku}
                  </div>

                  <div className="font-inter text-sm font-medium text-[#3A332B]">
                    {formatInrPrice(variant.price)}
                  </div>

                  <div className="font-inter text-sm text-[#5C5140]">
                    {isEnabled ? (
                      <div>
                        <span className={availableNum > 0 ? 'text-[#2F5233] font-medium' : 'text-[#9A3424] font-medium'}>
                          {availableNum} avail.
                        </span>
                        {reservedNum > 0 && (
                          <span className="block text-[11px] text-[#7D4E1D]">
                            {stockNum} phys · {reservedNum} held
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="text-[#5C5140]/70">
                        {stockNum} stored (excluded)
                      </span>
                    )}
                  </div>

                  <div>
                    {!isEnabled ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-inter font-medium bg-[#EFE6D6] text-[#5C5140] border border-[#DBD0BC]">
                        Disabled
                      </span>
                    ) : isOutOfStock ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-inter font-medium bg-[#FCECE9] text-[#9A3424] border border-[#E8BEB7]">
                        Out of Stock
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-inter font-medium bg-[#E8EFE3] text-[#2F5233] border border-[#C2D4B8]">
                        Enabled
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
