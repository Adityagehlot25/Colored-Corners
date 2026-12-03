import { PRODUCT_STATUS_LABELS } from '../../utils/sellerInventory';

const STATUS_STYLES = {
  ACTIVE: {
    pill: 'bg-[#E8EFE3] text-[#2F5233] border-[#C2D4B8]',
    dot: 'bg-[#2F5233]',
  },
  DRAFT: {
    pill: 'bg-[#F4ECE0] text-[#5C5140] border-[#DBD0BC]',
    dot: 'bg-[#8A7B64]',
  },
  OUT_OF_STOCK: {
    pill: 'bg-[#FCECE9] text-[#9A3424] border-[#E8BEB7]',
    dot: 'bg-[#9A3424]',
  },
};

export function ProductStatusBadge({ status }) {
  const style = STATUS_STYLES[status] || STATUS_STYLES.DRAFT;
  const label = PRODUCT_STATUS_LABELS[status] || status || 'Draft';

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-inter font-medium leading-none whitespace-nowrap ${style.pill}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {label}
    </span>
  );
}

export function InventoryModeBadge({ inventoryMode }) {
  const isVariant = inventoryMode === 'VARIANT';
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-inter font-medium leading-none whitespace-nowrap ${
        isVariant
          ? 'bg-[#EFE6D6] text-[#3A332B] border-[#DBD0BC]'
          : 'bg-[#FAF6EE] text-[#5C5140] border-[#E8E1D3]'
      }`}
    >
      {isVariant ? 'Variant-Managed' : 'Legacy'}
    </span>
  );
}
