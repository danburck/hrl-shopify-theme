# Hyper Real Love website

Source for **hyperreallove.com**. The pages are the original Liquid sections and
snippets from the custom Shopify theme, rendered to static HTML and hosted on Netlify.
Caps are sold through our own checkout page (`/checkout`) on Stripe, with a receipt and an invoice sent automatically.

## Build

```bash
npm install
npm run build      # renders every page to dist/
npm run preview    # builds, then serves dist/ at http://localhost:3000
```

Netlify runs `npm run build` and publishes `dist/` (see `netlify.toml`).

## Where things live

| What | Where |
|------|-------|
| Page list, URLs and titles | `site/site.json` → `pages` |
| Product (price, images, text) | `site/site.json` → `products` |
| Checkout page | `site/static/checkout/`, `assets/checkout.js`, `assets/checkout.css` |
| Checkout API (prices, shipping rates, invoice footer) | `netlify/functions/checkout.mjs` |
| Right of withdrawal form | `netlify/functions/withdraw.mjs` |
| The cap in 3D (unlinked) | `site/static/seeker/3d/` |
| Page content | `sections/*.liquid` |
| Header, footer, nav | `snippets/*.liquid`, `layout/theme.liquid` |
| Styles and scripts | `assets/theme.css`, `assets/theme.js` |
| Announcement bar on/off | `config/settings_data.json` |
| Old Shopify URLs → new URLs | `site/static/_redirects` |
| Build script | `build/build.js` |

### Add a page

1. Create `sections/page-<name>.liquid`.
2. Add `{ "path": "/<name>", "section": "page-<name>", "title": "<Title>" }` to `pages` in `site/site.json`.
3. If it replaces an old Shopify URL, add a line to `site/static/_redirects`.

### Selling the cap

**Buy Now** goes to `/checkout`. The Netlify function `checkout.mjs` creates a Stripe Checkout
Session (price, shipping or pickup, invoice with the § 19 UStG footer) and the page shows Stripe's
payment form in the site's own layout. It needs two Netlify environment variables:
`STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY`. Test keys show test mode; live keys take real money.

Going live: see `GO-LIVE.md`.
