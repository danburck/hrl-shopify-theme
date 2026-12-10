/**
 * Shared shop helpers for the Netlify functions.
 *
 * Settings (products, shipping) are edited in /admin and kept in Netlify Blobs, one record per
 * Stripe mode, so test changes on preview deploys never touch the live shop.
 */
import { getStore } from '@netlify/blobs';

export const EU_COUNTRIES = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];

export const DEFAULTS = {
  products: {
    seeker: {
      title: 'SEEKER',
      description: '100% organic cotton, made in Portugal. White embroidery, “why rush?” on the back.',
      image: '/caps/cap-photo.webp', // the cut-out photo on the caps page; replace it under Admin → Products
      price: 6500,
      status: 'active', // active | soldout | draft
      stockStart: Number(process.env.STOCK_START || 49), // on hand + sold; "left" = stockStart - sold
      maxPerOrder: 5,
      weight: 0.2, // kg, for the DHL labels
    },
    preacher: {
      title: 'PREACHER',
      description: '100% organic cotton, made in Portugal. Red embroidery, “why rush?” on the back.',
      image: '/caps/preacher.webp',
      price: 6500,
      status: 'soldout',
      stockStart: 0,
      maxPerOrder: 5,
      weight: 0.2,
    },
    observer: {
      title: 'OBSERVER',
      description: '100% organic cotton, made in Portugal. Black embroidery, “why rush?” on the back.',
      image: '/caps/observer.webp',
      price: 6500,
      status: 'soldout',
      stockStart: 0,
      maxPerOrder: 5,
      weight: 0.2,
    },
  },
  shipping: {
    de: { amount: 455, min: 1, max: 3 },
    eu: { amount: 590, min: 4, max: 7 },
    freeFrom: 10000,
    countries: EU_COUNTRIES, // where checkout ships to: Germany pays the "de" rate, the rest the "eu" rate
    pickup: { enabled: true, name: 'Pickup at the next HRL Journal Club or HQ Kreuzberg' },
    sender: { name: 'Hyper Real Love', street: 'Bouchéstraße 53', zip: '12059', city: 'Berlin', country: 'DE' },
  },
};

export const modeOf = (key) => (String(key || '').includes('_live_') ? 'live' : 'test');

const merge = (base, over) => {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  }
  return out;
};

/* strong consistency: a save must show up on the very next read (stock, caps left) */
export const store = () => getStore({ name: 'hrl-admin', consistency: 'strong' });

export async function getSettings(mode) {
  let saved = null;
  try { saved = await store().get(`settings-${mode}`, { type: 'json' }); } catch (err) { console.error('settings read failed', err.message); }
  return merge(DEFAULTS, saved);
}

export async function saveSettings(mode, settings) {
  await store().setJSON(`settings-${mode}`, settings);
}

/* Caps sold per product handle: paid HRL orders, minus fully refunded ones. */
export async function soldCounts(stripe) {
  const sold = {};
  let starting_after;
  for (let page = 0; page < 5; page++) {
    const res = await stripe.checkout.sessions.list({
      status: 'complete', limit: 100, starting_after, expand: ['data.line_items', 'data.payment_intent.latest_charge'],
    });
    for (const s of res.data) {
      const items = s.line_items?.data || [];
      const ours = s.metadata?.shop === 'hrl' || items.some((li) => /SEEKER/i.test(li.description || ''));
      if (!ours || s.payment_status !== 'paid') continue;
      const charge = s.payment_intent?.latest_charge;
      if (charge && typeof charge === 'object' && charge.amount_refunded >= s.amount_total && s.amount_total > 0) continue;
      const handle = s.metadata?.handle || 'seeker';
      sold[handle] = (sold[handle] || 0) + items.reduce((n, li) => n + (li.quantity || 0), 0);
    }
    if (!res.has_more) break;
    starting_after = res.data[res.data.length - 1].id;
  }
  return sold;
}

export function authorised(req) {
  const password = process.env.ADMIN_PASSWORD;
  const header = req.headers.get('authorization') || '';
  if (!password || !header.startsWith('Basic ')) return false;
  try { return Buffer.from(header.slice(6), 'base64').toString().split(':').slice(1).join(':') === password; }
  catch { return false; }
}

/* Attribution sent by the site (carried in the visit's links, nothing stored on the device). Short strings only. */
export function attribution(a) {
  if (!a || typeof a !== 'object') return {};
  const clean = (v, n = 80) => String(v || '').replace(/[^\w\-.:/?=&%+ ]/g, '').trim().slice(0, n);
  const out = {
    utm_source: clean(a.source).toLowerCase(),
    utm_medium: clean(a.medium).toLowerCase(),
    utm_campaign: clean(a.campaign),
    referrer: clean(a.referrer, 120),
    landing: clean(a.landing, 120),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v));
}
