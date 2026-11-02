import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  output: 'server',
  adapter: cloudflare({ imageService: 'passthrough' }),
  session: false,
  devToolbar: { enabled: false },
  site: 'https://ringhutbd.com',
  // Old WordPress URLs, so existing links and search results keep working.
  redirects: {
    '/refund_returns': '/returns',
    '/contact-us-3': '/contact',
    '/about-us-3': '/about',
    '/product-category/aqeeq': '/shop?category=aqeeq',
    '/product-category/zircon': '/shop?category=zircon',
    '/product-category/turkish_silver': '/shop',
    '/product-category/men': '/shop',
    '/product-category/women': '/shop?category=women',
    '/product-category/free-size': '/shop?size=Free%20Size',
    '/cart': '/checkout',
  },
});
