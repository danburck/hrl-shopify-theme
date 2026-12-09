/**
 * Shop admin API (products, shipping settings, discount codes), behind the /admin password gate.
 *
 * GET  /admin/api/shop                                   -> { mode, settings, sold, discounts[] }
 * POST /admin/api/shop { action: "product", handle, product: { price, status, available, maxPerOrder, title, description, weight } }
 * POST /admin/api/shop { action: "shipping", shipping: { de, eu, freeFrom, pickup, sender } }
 * POST /admin/api/shop { action: "discount", code, kind: "percent"|"amount", value, maxRedemptions?, expiresAt?, oncePerCustomer? }
 * POST /admin/api/shop { action: "discount-active", id, active }
 *
 * Discount codes are Stripe promotion codes tagged metadata.shop = "hrl"; the checkout only accepts those.
 */
import Stripe from 'stripe';
import { authorised, getSettings, saveSettings, soldCounts, modeOf } from '../lib/shop.mjs';

const int = (v, min, max) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < min || n > max) throw new Error('bad'); return n; };
const txt = (v, max) => String(v ?? '').replace(/[\r\t]+/g, ' ').trim().slice(0, max);

function toDiscount(p) {
  const c = typeof p.promotion?.coupon === 'object' ? p.promotion.coupon : null;
  return {
    id: p.id, code: p.code, active: p.active, created: p.created,
    percentOff: c?.percent_off || null, amountOff: c?.amount_off || null,
    timesRedeemed: p.times_redeemed, maxRedemptions: p.max_redemptions, expiresAt: p.expires_at,
    oncePerCustomer: !!p.restrictions?.first_time_transaction,
  };
}

async function listDiscounts(stripe) {
  const out = [];
  let starting_after;
  for (let page = 0; page < 3; page++) {
    const res = await stripe.promotionCodes.list({ limit: 100, starting_after, expand: ['data.promotion.coupon'] });
    out.push(...res.data.filter((p) => p.metadata?.shop === 'hrl').map(toDiscount));
    if (!res.has_more) break;
    starting_after = res.data[res.data.length - 1].id;
  }
  return out;
}

export default async (req) => {
  if (!authorised(req)) return Response.json({ error: 'Login required' }, { status: 401 });
  const key = process.env.STRIPE_ADMIN_KEY || process.env.STRIPE_SECRET_KEY;
  if (!key) return Response.json({ error: 'Stripe key missing' }, { status: 500 });
  const stripe = new Stripe(key);
  const mode = modeOf(key);
  const headers = { 'Cache-Control': 'no-store' };

  try {
    if (req.method === 'GET') {
      const [settings, sold, discounts] = await Promise.all([getSettings(mode), soldCounts(stripe), listDiscounts(stripe).catch(() => [])]);
      return Response.json({ mode, settings, sold, discounts }, { headers });
    }
    if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });

    const body = await req.json().catch(() => ({}));
    const settings = await getSettings(mode);

    if (body.action === 'product') {
      const p = settings.products[body.handle];
      if (!p) return Response.json({ error: 'Unknown product' }, { status: 404 });
      const n = body.product || {};
      try {
        const sold = (await soldCounts(stripe))[body.handle] || 0;
        settings.products[body.handle] = {
          ...p,
          title: txt(n.title, 60) || p.title,
          description: txt(n.description, 400) || p.description,
          price: int(n.price, 50, 100000),
          status: ['active', 'soldout', 'draft'].includes(n.status) ? n.status : p.status,
          stockStart: sold + int(n.available, 0, 100000),
          maxPerOrder: int(n.maxPerOrder, 1, 20),
          weight: Math.min(30, Math.max(0.01, Number(n.weight) || p.weight)),
        };
      } catch { return Response.json({ error: 'Check the numbers: price, available and max per order.' }, { status: 400 }); }
      await saveSettings(mode, settings);
      return Response.json({ ok: true, settings }, { headers });
    }

    if (body.action === 'shipping') {
      const n = body.shipping || {};
      try {
        const zone = (z, d) => ({ amount: int(z?.amount, 0, 10000), min: int(z?.min, 1, 30), max: int(z?.max, 1, 60) });
        settings.shipping = {
          de: zone(n.de), eu: zone(n.eu),
          freeFrom: int(n.freeFrom, 0, 1000000),
          pickup: { enabled: !!n.pickup?.enabled, name: txt(n.pickup?.name, 90) || settings.shipping.pickup.name },
          sender: {
            name: txt(n.sender?.name, 60), street: txt(n.sender?.street, 80), zip: txt(n.sender?.zip, 12),
            city: txt(n.sender?.city, 40), country: txt(n.sender?.country, 2).toUpperCase() || 'DE',
          },
        };
        if (settings.shipping.de.max < settings.shipping.de.min || settings.shipping.eu.max < settings.shipping.eu.min) throw new Error('days');
      } catch { return Response.json({ error: 'Check the rates and delivery days.' }, { status: 400 }); }
      await saveSettings(mode, settings);
      return Response.json({ ok: true, settings }, { headers });
    }

    if (body.action === 'discount') {
      const code = txt(body.code, 30).toUpperCase();
      if (!/^[A-Z0-9-]{3,30}$/.test(code)) return Response.json({ error: 'Codes use letters, numbers and dashes, 3 to 30 characters.' }, { status: 400 });
      let coupon;
      try {
        const percent = body.kind === 'percent';
        const value = percent ? int(body.value, 1, 100) : int(body.value, 1, 100000);
        coupon = await stripe.coupons.create({
          duration: 'once', name: code, metadata: { shop: 'hrl' },
          ...(percent ? { percent_off: value } : { amount_off: value, currency: 'eur' }),
        });
      } catch (e) { return Response.json({ error: e.message === 'bad' ? 'Enter a discount between 1 and 100 % or a euro amount.' : e.message }, { status: 400 }); }
      const max = Number(body.maxRedemptions) > 0 ? int(body.maxRedemptions, 1, 100000) : undefined;
      const exp = body.expiresAt ? Math.floor(Date.parse(body.expiresAt + 'T23:59:59+01:00') / 1000) : undefined;
      try {
        const p = await stripe.promotionCodes.create({
          promotion: { type: 'coupon', coupon: coupon.id }, code, metadata: { shop: 'hrl' },
          ...(max ? { max_redemptions: max } : {}), ...(exp && exp > Date.now() / 1000 ? { expires_at: exp } : {}),
          ...(body.oncePerCustomer ? { restrictions: { first_time_transaction: true } } : {}),
        }, { idempotencyKey: `promo-${code}-${coupon.id}` });
        p.promotion.coupon = coupon;
        return Response.json({ ok: true, discount: toDiscount(p) }, { headers });
      } catch (e) {
        await stripe.coupons.del(coupon.id).catch(() => {});
        return Response.json({ error: /already exists|unique/i.test(e.message) ? 'That code is already in use.' : e.message }, { status: 400 });
      }
    }

    if (body.action === 'discount-active') {
      if (!/^promo_[A-Za-z0-9]+$/.test(String(body.id || ''))) return Response.json({ error: 'Bad request' }, { status: 400 });
      const p = await stripe.promotionCodes.retrieve(body.id);
      if (p.metadata?.shop !== 'hrl') return Response.json({ error: 'Not an HRL code' }, { status: 403 });
      await stripe.promotionCodes.update(p.id, { active: !!body.active });
      return Response.json({ ok: true }, { headers });
    }

    return Response.json({ error: 'Bad request' }, { status: 400 });
  } catch (err) {
    console.error('admin shop failed', err.message);
    return Response.json({ error: err.message }, { status: 502 });
  }
};

export const config = { path: '/admin/api/shop' };
