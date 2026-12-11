/**
 * Static build for hyperreallove.com.
 * Renders the existing Liquid layout, sections and snippets to plain HTML in dist/,
 * using site/site.json in place of Shopify's page, product and shop data.
 *
 * Run: npm run build   (output in dist/, served by Netlify)
 */
const fs = require('fs');
const path = require('path');
const { Liquid } = require('liquidjs');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const site = JSON.parse(fs.readFileSync(path.join(ROOT, 'site', 'site.json'), 'utf8'));
const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'settings_data.json'), 'utf8')).current;

const engine = new Liquid({
  root: [path.join(ROOT, 'sections'), path.join(ROOT, 'snippets'), path.join(ROOT, 'layout')],
  extname: '.liquid',
});

/* Shopify filter shims */
const assetUrl = (name) => `/assets/${encodeURI(name)}`;
engine.registerFilter('asset_url', assetUrl);
engine.registerFilter('image_url', (img) => (img && img.src) || img);
engine.registerFilter('stylesheet_tag', (url) => `<link href="${url}" rel="stylesheet" type="text/css" media="all" />`);
engine.registerFilter('script_tag', (url) => `<script src="${url}" type="text/javascript"></script>`);
/* Same money format as the Shopify store: €65,00 */
engine.registerFilter('money', (cents) => `€${(Number(cents || 0) / 100).toFixed(2).replace('.', ',')}`);

/* Strip Shopify-only tags that LiquidJS does not understand */
function stripShopifyTags(src) {
  return src
    .replace(/\{%-?\s*schema\s*-?%\}[\s\S]*?\{%-?\s*endschema\s*-?%\}/g, '')
    .replace(/\{%-?\s*stylesheet\s*-?%\}[\s\S]*?\{%-?\s*endstylesheet\s*-?%\}/g, '')
    .replace(/\{%-?\s*javascript\s*-?%\}[\s\S]*?\{%-?\s*endjavascript\s*-?%\}/g, '');
}
function readLiquid(dir, name) {
  return stripShopifyTags(fs.readFileSync(path.join(ROOT, dir, `${name}.liquid`), 'utf8'));
}
function inlineSnippets(src) {
  return src.replace(/\{%-?\s*render\s+'([^']+)'\s*-?%\}/g, (_, name) => readLiquid('snippets', name));
}

/* Products in the shape the sections expect */
const products = site.products.map((p) => {
  const images = p.images.map((img) => ({ ...img, src: assetUrl(img.src) }));
  return {
    ...p,
    url: p.path,
    images,
    featured_image: images[0],
    has_only_default_variant: true,
    selected_or_first_available_variant: { price: p.price, available: p.available },
  };
});

const base = {
  shop: site.shop,
  settings,
  request: { locale: { iso_code: 'en' } },
  collections: { all: { products } },
};

async function render(route, data, sectionName) {
  const ctx = {
    ...base,
    ...data,
    canonical_url: site.shop.url + (route === '/' ? '/' : route),
  };
  ctx.content_for_layout = await engine.parseAndRender(inlineSnippets(readLiquid('sections', sectionName)), ctx);
  const html = await engine.parseAndRender(inlineSnippets(readLiquid('layout', 'theme')), ctx);
  const out = route === '/' ? path.join(DIST, 'index.html') : path.join(DIST, route.slice(1), 'index.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  console.log(`  ${route}`);
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    entry.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
  }
}

(async () => {
  fs.rmSync(DIST, { recursive: true, force: true });
  copyDir(path.join(ROOT, 'assets'), path.join(DIST, 'assets'));
  copyDir(path.join(ROOT, 'site', 'static'), DIST);
  fs.copyFileSync(path.join(ROOT, 'assets', 'favicon.ico'), path.join(DIST, 'favicon.ico'));

  /* Publishable Stripe key in the checkout page, so Stripe can start before our API answers */
  const checkoutHtml = path.join(DIST, 'checkout', 'index.html');
  if (fs.existsSync(checkoutHtml)) {
    fs.writeFileSync(checkoutHtml, fs.readFileSync(checkoutHtml, 'utf8')
      .replace('__STRIPE_PUBLISHABLE_KEY__', process.env.STRIPE_PUBLISHABLE_KEY || ''));
  }

  console.log('Building pages:');
  for (const page of site.pages) {
    const handle = page.path === '/' ? 'home' : page.path.slice(1);
    await render(page.path, {
      page: { title: page.title, handle, url: page.path, content: page.content || '' },
      page_title: page.title,
      page_description: page.description || '',
      template: page.template === 'index'
        ? { name: 'index', suffix: '' }
        : { name: 'page', suffix: page.suffix || handle },
    }, page.section);
  }
  /* The old product page (/seeker) is retired: the Caps page sells the caps, and _redirects sends /seeker there. */
  for (const product of products.filter((p) => p.page !== false && p.path !== '/seeker')) {
    await render(product.path, {
      product,
      page_title: product.title,
      page_description: product.description.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(),
      template: { name: 'product', suffix: '' },
    }, 'product-template');
  }
  /* The Caps page is the landing page too (hyperreallove.com shows the caps; the manifesto stays at /manifesto) */
  const capsHtml = path.join(DIST, 'caps', 'index.html');
  if (fs.existsSync(capsHtml)) {
    fs.writeFileSync(path.join(DIST, 'index.html'), fs.readFileSync(capsHtml, 'utf8')
      .replace('<link rel="canonical" href="https://hyperreallove.com/caps">', '<link rel="canonical" href="https://hyperreallove.com/">'));
    console.log('  / (Caps page)');
  }
  const urls = [...site.pages.filter((p) => !p.noindex).map((p) => p.path), ...products.filter((p) => p.path !== '/seeker').map((p) => p.path)];
  if (fs.existsSync(path.join(DIST, 'caps', 'index.html'))) urls.push('/caps'); // static page (the cap in 3D)
  fs.writeFileSync(path.join(DIST, 'sitemap.xml'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `  <url><loc>${site.shop.url}${u}</loc></url>`).join('\n') + '\n</urlset>\n');
  console.log(`Done: ${urls.length} pages in dist/`);
})().catch((e) => { console.error(e); process.exit(1); });
