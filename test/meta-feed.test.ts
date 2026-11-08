import { describe, expect, it } from 'vitest';
import { buildMetaFeed } from '../src/server/meta-feed';

const row = { variantId: 'v1', productId: 'p1', slug: 'black-onyx', title: 'Onyx <Ring>', description: '<p>925 silver &amp; stone</p>', size: 'US 10', priceMinor: 699000, compareAtMinor: null, stock: 3, category: 'Onyx' };

describe('meta feed', () => {
  it('uses the size id as item id, with price, stock, size link and escaped text', () => {
    const xml = buildMetaFeed('https://ringhutbd.com', [row, { ...row, variantId: 'v2', size: 'US 9', stock: 0, compareAtMinor: 799000 }], [{ productId: 'p1', key: 'a/b' }]);
    expect(xml).toContain('<g:id>v1</g:id>');
    expect(xml).toContain('<g:item_group_id>p1</g:item_group_id>');
    expect(xml).toContain('Onyx &lt;Ring&gt; (US 10)');
    expect(xml).toContain('<g:price>6990.00 BDT</g:price>');
    expect(xml).toContain('<g:availability>in stock</g:availability>');
    expect(xml).toContain('https://ringhutbd.com/product/black-onyx?size=US%2010');
    expect(xml).toContain('https://ringhutbd.com/img/a/b-1200.webp');
    expect(xml).toContain('<g:availability>out of stock</g:availability>');
    expect(xml).toContain('<g:price>7990.00 BDT</g:price><g:sale_price>6990.00 BDT</g:sale_price>');
  });
  it('skips rings with no photo', () => {
    expect(buildMetaFeed('https://ringhutbd.com', [row], [])).not.toContain('<item>');
  });
});
