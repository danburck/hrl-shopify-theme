/**
 * POST /api/checkout  body: { "product": "seeker", "delivery": "ship" | "pickup" }
 * Creates a Stripe Checkout Session for our own checkout page (/checkout, ui_mode "elements")
 * and returns { clientSecret, publishableKey }.
 *
 * Env: STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY (test or live pair).
 */
import Stripe from 'stripe';

const PRODUCTS = {
  seeker: {
    name: 'SEEKER',
    description: 'Limited pre-order cap. 100% organic cotton canvas (380 GSM), white embroidery on crown and back. Made in Portugal, designed in Berlin.',
    amount: 6500,
  },
};

const EU_COUNTRIES = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];

/* Rates from the shipping policy. The checkout page shows the one that fits the
   country and order total; metadata.rule tells it which is which. */
const rate = (rule, name, amount, min, max) => ({
  shipping_rate_data: {
    type: 'fixed_amount',
    display_name: name,
    fixed_amount: { amount, currency: 'eur' },
    ...(min ? { delivery_estimate: { minimum: { unit: 'business_day', value: min }, maximum: { unit: 'business_day', value: max } } } : {}),
    metadata: { rule },
  },
});
const SHIP_RATES = [
  rate('de', 'DHL Warenpost', 455, 1, 3),
  rate('eu', 'DHL Warenpost International', 590, 4, 7),
  rate('de_free', 'DHL Warenpost · free over €100', 0, 1, 3),
  rate('eu_free', 'DHL Warenpost International · free over €100', 0, 4, 7),
];
const PICKUP_RATES = [rate('pickup', 'Pickup at the next HRL Journal Club or HQ Kreuzberg', 0)];

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });

  const key = process.env.STRIPE_SECRET_KEY;
  const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY;
  if (!key || !publishableKey) return Response.json({ error: 'Checkout is not configured' }, { status: 500 });

  let body = {};
  try { body = await req.json(); } catch { /* defaults */ }
  const handle = String(body.product || 'seeker');
  const product = PRODUCTS[handle];
  if (!product) return Response.json({ error: 'Unknown product' }, { status: 404 });
  const pickup = body.delivery === 'pickup';

  const origin = new URL(req.url).origin;
  const stripe = new Stripe(key);

  try {
    const session = await stripe.checkout.sessions.create({
      ui_mode: 'elements',
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'eur',
          unit_amount: product.amount,
          product_data: { name: product.name, description: product.description, metadata: { handle } },
        },
        quantity: 1,
        adjustable_quantity: { enabled: true, minimum: 1, maximum: 5 },
      }],
      ...(pickup ? {} : { shipping_address_collection: { allowed_countries: EU_COUNTRIES } }),
      shipping_options: pickup ? PICKUP_RATES : SHIP_RATES,
      billing_address_collection: pickup ? 'required' : 'auto',
      customer_creation: 'always',
      invoice_creation: {
        enabled: true,
        invoice_data: {
          description: `Hyper Real Love – ${product.name} cap${pickup ? ' (pickup)' : ''}`,
          footer: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.',
        },
      },
      metadata: { shop: 'hrl', handle, delivery: pickup ? 'pickup' : 'ship' },
      payment_intent_data: { metadata: { shop: 'hrl', handle, delivery: pickup ? 'pickup' : 'ship' } },
      return_url: `${origin}/thank-you?session_id={CHECKOUT_SESSION_ID}`,
    });
    return Response.json({ clientSecret: session.client_secret, publishableKey });
  } catch (err) {
    console.error('Stripe checkout failed:', err.message);
    return Response.json({ error: 'Checkout is unavailable right now. Please try again, or write to info@hyperreallove.com.' }, { status: 502 });
  }
};

export const config = { path: '/api/checkout' };
