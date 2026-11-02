import type { ProductFilters } from '../server/catalog';

// The tabs of the homepage "Find your ring" section.
export const PRODUCT_TABS = {
  new: { label: 'New arrivals', query: { sort: 'new' } },
  top: { label: 'Top sellers', query: { sort: 'popular' } },
  sale: { label: 'On sale', query: { onSale: true, sort: 'popular' } },
} satisfies Record<string, { label: string; query: ProductFilters }>;

export type ProductTab = keyof typeof PRODUCT_TABS;
export const isProductTab = (v: string): v is ProductTab => Object.hasOwn(PRODUCT_TABS, v);
