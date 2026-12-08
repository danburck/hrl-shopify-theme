/**
 * POST /api/checkout (form field "product" = the product handle)
 * Creates a Stripe Checkout Session in the HRL look and redirects to it.
 *
 * Env: STRIPE_SECRET_KEY. A sk_test_/rk_test_ key uses the "test" IDs below, any other key the "live" IDs.
 */
import Stripe from 'stripe';

const IDS = {
  test: {
    seeker: {
      price: 'price_1UkTMACvSRHAV0ZNpRdny8ww',
      shipping_rates: ['shr_1UkTMHCvSRHAV0ZNjR5x5YYk', 'shr_1UkTMJCvSRHAV0ZNxoLkjoub', 'shr_1UkTMLCvSRHAV0ZNGXgGBRh2'],
    },
  },
  live: {},
};

const EU_COUNTRIES = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
  'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];

/* Same look as hyperreallove.com: black page, yellow button, serif text, rounded corners */
const BRANDING = {
  display_name: 'Hyper Real Love',
  background_color: '#101010',
  button_color: '#fffb29',
  font_family: 'pt_serif',
  border_style: 'rounded',
};

export default async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return new Response('Checkout is not configured', { status: 500 });
  const mode = /^(sk|rk)_test_/.test(key) ? 'test' : 'live';

  const form = await req.formData();
  const handle = String(form.get('product') || 'seeker');
  const product = IDS[mode][handle];
  if (!product) return new Response('Unknown product', { status: 404 });

  const origin = new URL(req.url).origin;
  const stripe = new Stripe(key);

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      locale: 'auto',
      submit_type: 'pay',
      line_items: [{
        price: product.price,
        quantity: 1,
        adjustable_quantity: { enabled: true, minimum: 1, maximum: 5 },
      }],
      shipping_address_collection: { allowed_countries: EU_COUNTRIES },
      shipping_options: product.shipping_rates.map((id) => ({ shipping_rate: id })),
      billing_address_collection: 'required',
      invoice_creation: {
        enabled: true,
        invoice_data: {
          description: 'Hyper Real Love – SEEKER cap',
          footer: 'Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.',
        },
      },
      branding_settings: { ...BRANDING, logo: { type: 'url', url: `${origin}/assets/HRL_logo.png` } },
      metadata: { handle },
      success_url: `${origin}/thank-you`,
      cancel_url: `${origin}/${handle}`,
    });
    return Response.redirect(session.url, 303);
  } catch (err) {
    console.error('Stripe checkout failed:', err.message);
    return new Response('Checkout is unavailable right now. Please try again, or write to info@hyperreallove.com.', { status: 502 });
  }
};

export const config = { path: '/api/checkout' };
