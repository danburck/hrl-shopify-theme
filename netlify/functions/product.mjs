/**
 * GET /api/product?handle=seeker -> { price, available }
 * Lets the static product page show the current price and "Sold Out" set in Admin → Products.
 */
import Stripe from 'stripe';
import { getSettings, modeOf, soldCounts } from '../lib/shop.mjs';

export default async (req) => {
  const key = process.env.STRIPE_SECRET_KEY;
  const handle = new URL(req.url).searchParams.get('handle') || 'seeker';
  const [settings, sold] = await Promise.all([getSettings(modeOf(key)), key ? soldCounts(new Stripe(key)).catch(() => ({})) : {}]);
  const p = settings.products[handle];
  if (!p) return Response.json({ error: 'Unknown product' }, { status: 404 });
  const available = p.status === 'active' && p.stockStart - (sold[handle] || 0) > 0;
  return Response.json({ price: p.price, available }, { headers: { 'Cache-Control': 'public, max-age=30' } });
};

export const config = { path: '/api/product' };
