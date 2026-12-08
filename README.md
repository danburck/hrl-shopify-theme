# Hyper Real Love website

Source for **hyperreallove.com**. The pages are the original Liquid sections and
snippets from the custom Shopify theme, rendered to static HTML and hosted on Netlify.
Caps are sold through Stripe Payment Links.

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
| Product (price, images, text, Stripe Payment Link) | `site/site.json` → `products` |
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

The **Buy Now** button links to `payment_link` in `site/site.json`. While that is
empty, or `available` is `false`, the page shows **Sold Out** instead.
