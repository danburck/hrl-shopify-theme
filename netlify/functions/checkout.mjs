/**
 * POST /api/checkout  body: { product: "seeker", delivery: "ship" | "pickup", code?: "PROMO", attribution?: {...} }
 * Creates a Stripe Checkout Session for our own checkout page (/checkout, ui_mode "elements")
 * and returns { clientSecret, publishableKey, freeFrom, maxQty, discount }.
 *
 * Price, stock, status and shipping rates come from the admin settings (Netlify Blobs).
 * Discount codes must be HRL promotion codes (metadata.shop = "hrl"), made under Admin → Discounts.
 *
 * Env: STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY (test or live pair).
 */
import Stripe from 'stripe';
import { EU_COUNTRIES, getSettings, modeOf, soldCounts, attribution } from '../lib/shop.mjs';

/* The checkout page shows the rate that fits the country and order total; metadata.rule says which
   is which, and the names must keep "International" and "free over" (checkout.js matches on them). */
const rate = (rule, name, amount, min, max) => ({
  shipping_rate_data: {
    type: 'fixed_amount',
    display_name: name,
    fixed_amount: { amount, currency: 'eur' },
    ...(min ? { delivery_estimate: { minimum: { unit: 'business_day', value: min }, maximum: { unit: 'business_day', value: max } } } : {}),
    metadata: { rule },
  },
});
const euros = (c) => (c % 100 ? (c / 100).toFixed(2).replace('.', ',') : String(c / 100));
function shipRates(sh) {
  const free = `free over €${euros(sh.freeFrom)}`;
  return [
    rate('de', 'DHL Warenpost', sh.de.amount, sh.de.min, sh.de.max),
    rate('eu', 'DHL Warenpost International', sh.eu.amount, sh.eu.min, sh.eu.max),
    rate('de_free', `DHL Warenpost · ${free}`, 0, sh.de.min, sh.de.max),
    rate('eu_free', `DHL Warenpost International · ${free}`, 0, sh.eu.min, sh.eu.max),
  ];
}

async function findCode(stripe, code) {
  const res = await stripe.promotionCodes.list({ code, active: true, limit: 5, expand: ['data.promotion.coupon'] });
  return res.data.find((p) => p.metadata?.shop === 'hrl' && p.code.toLowerCase() === code.toLowerCase()) || null;
}

const PAYMENT_METHODS = ['card', 'klarna']; // add 'paypal' here once it is switched on in Stripe

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });

  const key = process.env.STRIPE_SECRET_KEY;
  const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY;
  if (!key || !publishableKey) return Response.json({ error: 'Checkout is not configured' }, { status: 500 });

  let body = {};
  try { body = await req.json(); } catch { /* defaults */ }
  const handle = String(body.product || 'seeker');
  const stripe = new Stripe(key);
  const [settings, sold] = await Promise.all([getSettings(modeOf(key)), soldCounts(stripe).catch(() => ({}))]);
  const product = settings.products[handle];
  if (!product || product.status === 'draft') return Response.json({ error: 'Unknown product' }, { status: 404 });
  const left = product.stockStart - (sold[handle] || 0);
  if (product.status === 'soldout' || left < 1) return Response.json({ error: `${product.title} is sold out.`, soldOut: true }, { status: 409 });
  const maxQty = Math.max(1, Math.min(product.maxPerOrder || 5, left));
  const pickup = body.delivery === 'pickup' && settings.shipping.pickup.enabled;

  let promo = null;
  const code = String(body.code || '').trim().slice(0, 40);
  if (code) {
    promo = await findCode(stripe, code).catch(() => null);
    if (!promo) return Response.json({ error: 'This discount code isn\'t valid.', badCode: true }, { status: 400 });
  }
  if (body.checkCode) return Response.json({ ok: true });
  const meta = { shop: 'hrl', handle, delivery: pickup ? 'pickup' : 'ship', ...(promo ? { code: promo.code } : {}), ...attribution(body.attribution) };

  const origin = new URL(req.url).origin;

  try {
    /* Card (with Apple Pay / Google Pay), PayPal and Klarna only. PayPal is dropped if it isn't activated on the Stripe account. */
    const create = (types) => stripe.checkout.sessions.create({
      allowed_payment_method_types: types,
      ui_mode: 'elements',
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'eur',
          unit_amount: product.price,
          product_data: { name: product.title, description: product.description, metadata: { handle } },
        },
        quantity: 1,
        adjustable_quantity: { enabled: maxQty > 1, minimum: 1, maximum: maxQty },
      }],
      ...(pickup ? {} : { shipping_address_collection: { allowed_countries: (settings.shipping.countries || EU_COUNTRIES).filter((c) => EU_COUNTRIES.includes(c)) } }),
      shipping_options: pickup ? [rate('pickup', settings.shipping.pickup.name, 0)] : shipRates(settings.shipping),
      ...(promo ? { discounts: [{ promotion_code: promo.id }] } : {}),
      billing_address_collection: pickup ? 'required' : 'auto',
      customer_creation: 'always',
      invoice_creation: {
        enabled: true,
        invoice_data: {
          description: `Hyper Real Love – ${product.title} cap${pickup ? ' (pickup)' : ''}`,
          footer: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.',
        },
      },
      metadata: meta,
      payment_intent_data: { metadata: meta },
      return_url: `${origin}/thank-you?session_id={CHECKOUT_SESSION_ID}`,
    });
    let session;
    try { session = await create(PAYMENT_METHODS); }
    catch (e) {
      if (!/paypal/i.test(e.message || '')) throw e;
      console.warn('PayPal not available on this Stripe account, continuing without it');
      session = await create(PAYMENT_METHODS.filter((t) => t !== 'paypal'));
    }
    const c = promo?.promotion?.coupon;
    const discount = c ? { code: promo.code, label: c.percent_off ? `${c.percent_off}% off` : `€${euros(c.amount_off)} off` } : null;
    return Response.json({ clientSecret: session.client_secret, publishableKey, freeFrom: settings.shipping.freeFrom, maxQty, pickup: settings.shipping.pickup.enabled, discount });
  } catch (err) {
    console.error('Stripe checkout failed:', err.message);
    return Response.json({ error: 'Checkout is unavailable right now. Please try again, or write to info@hyperreallove.com.', ...(process.env.STRIPE_SECRET_KEY?.includes('_test_') ? { detail: err.message } : {}) }, { status: 502 });
  }
};

export const config = { path: '/api/checkout' };
