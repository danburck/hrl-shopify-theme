/**
 * GET /api/product?handle=seeker -> { price, available, description, image }
 * Lets the static caps page show the price, "Sold Out", text and photo set in Admin → Products.
 */
import Stripe from 'stripe';
import { getSettings, modeOf, soldCounts } from '../lib/shop.mjs';

export default async (req) => {
  const key = process.env.STRIPE_SECRET_KEY;
  const handle = new URL(req.url).searchParams.get('handle') || 'seeker';
  const settings = await getSettings(modeOf(key));
  const p = settings.products[handle];
  if (!p) return Response.json({ error: 'Unknown product' }, { status: 404 });
  /* the Stripe sales count is slow; only an active cap needs it (to know whether any are left) */
  const sold = p.status === 'active' && key ? await soldCounts(new Stripe(key)).catch(() => ({})) : {};
  const available = p.status === 'active' && p.stockStart - (sold[handle] || 0) > 0;
  return Response.json({ price: p.price, available, description: p.description, image: p.image }, { headers: { 'Cache-Control': 'public, max-age=30' } });
};

export const config = { path: '/api/product' };
