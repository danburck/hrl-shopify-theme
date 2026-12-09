/**
 * Order admin API, behind a password. Orders are Stripe Checkout Sessions; the fulfilment state
 * (fulfilled, tracking number, note) is stored in the PaymentIntent's metadata, so Stripe stays
 * the one source of truth and nothing else needs a database.
 *
 *   POST /api/admin/login          { password }  -> sets the session cookie
 *   POST /api/admin/logout
 *   GET  /api/admin/orders                        -> list
 *   GET  /api/admin/orders/:id                    -> one order with its line items
 *   POST /api/admin/orders/:id/fulfill    { tracking?, carrier? }
 *   POST /api/admin/orders/:id/unfulfill
 *   POST /api/admin/orders/:id/note       { note }
 *   POST /api/admin/orders/:id/refund     { amount? }  (cents; default: everything not yet refunded)
 *
 * Env: STRIPE_SECRET_KEY, ADMIN_PASSWORD (the login password, also the key that signs the cookie).
 */
import Stripe from 'stripe';
import crypto from 'node:crypto';

const COOKIE = 'hrl_admin';
const DAYS = 30;

const json = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } });
const sign = (v, secret) => crypto.createHmac('sha256', secret).update(v).digest('base64url');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function authed(req, secret) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, mac] = m[1].split('.');
  return Number(exp) > Date.now() && same(mac, sign(exp, secret));
}

const clean = (v, max) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);

/* One order, shaped for the page */
function shape(s, items) {
  const pi = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null;
  const charge = pi && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
  const inv = s.invoice && typeof s.invoice === 'object' ? s.invoice : null;
  const rate = s.shipping_cost?.shipping_rate && typeof s.shipping_cost.shipping_rate === 'object' ? s.shipping_cost.shipping_rate : null;
  const ship = s.collected_information?.shipping_details || s.shipping_details || null;
  const md = pi?.metadata || {};
  const refunded = charge?.amount_refunded || 0;
  return {
    id: s.id,
    number: inv?.number || null,
    created: s.created,
    total: s.amount_total,
    subtotal: s.amount_subtotal,
    shippingCost: s.shipping_cost?.amount_total ?? 0,
    currency: s.currency,
    email: s.customer_details?.email || null,
    name: ship?.name || s.customer_details?.name || null,
    phone: s.customer_details?.phone || null,
    address: ship?.address || null,
    billing: s.customer_details?.address || null,
    delivery: s.metadata?.delivery || (ship ? 'ship' : 'pickup'),
    rate: rate?.display_name || null,
    paid: s.payment_status === 'paid',
    refunded,
    refundStatus: refunded === 0 ? 'none' : refunded >= (charge?.amount || s.amount_total) ? 'full' : 'partial',
    fulfilled: md.fulfillment === 'fulfilled',
    fulfilledAt: md.fulfilled_at ? Number(md.fulfilled_at) : null,
    tracking: md.tracking || '',
    carrier: md.carrier || '',
    note: md.note || '',
    paymentIntent: pi?.id || null,
    invoiceUrl: inv?.hosted_invoice_url || null,
    invoicePdf: inv?.invoice_pdf || null,
    receiptUrl: charge?.receipt_url || null,
    livemode: s.livemode,
    items: items ? items.map((i) => ({ name: i.description, quantity: i.quantity, amount: i.amount_total })) : null,
    quantity: items ? items.reduce((n, i) => n + i.quantity, 0) : null,
  };
}

const EXPAND = ['payment_intent.latest_charge', 'invoice', 'shipping_cost.shipping_rate'];

export default async (req) => {
  const secret = process.env.ADMIN_PASSWORD;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!secret || !key) return json({ error: 'Admin is not configured (ADMIN_PASSWORD, STRIPE_SECRET_KEY)' }, 500);

  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/admin\/?/, '').split('/').filter(Boolean);
  let body = {};
  if (req.method === 'POST') { try { body = await req.json(); } catch { body = {}; } }

  if (parts[0] === 'login' && req.method === 'POST') {
    if (!same(clean(body.password, 200), secret)) {
      await new Promise((r) => setTimeout(r, 600)); // slows down guessing
      return json({ error: 'Wrong password' }, 401);
    }
    const exp = String(Date.now() + DAYS * 864e5);
    const secure = url.protocol === 'https:' ? '; Secure' : '';
    return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=${exp}.${sign(exp, secret)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${DAYS * 86400}${secure}` });
  }
  if (parts[0] === 'logout') return json({ ok: true }, 200, { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });

  if (!authed(req, secret)) return json({ error: 'Please log in' }, 401);
  // Actions must come from our own page
  if (req.method === 'POST') {
    const origin = req.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Bad origin' }, 403);
  }

  const stripe = new Stripe(key);
  try {
    if (parts[0] === 'orders' && !parts[1] && req.method === 'GET') {
      const orders = [];
      for await (const s of stripe.checkout.sessions.list({ status: 'complete', limit: 100, expand: EXPAND.map((e) => `data.${e}`) })) {
        orders.push(s);
        if (orders.length >= 500) break;
      }
      const items = await Promise.all(orders.map((s) => stripe.checkout.sessions.listLineItems(s.id, { limit: 20 }).then((r) => r.data).catch(() => null)));
      return json({ livemode: !key.startsWith('sk_test') && !key.startsWith('rk_test'), orders: orders.map((s, i) => shape(s, items[i])) });
    }

    if (parts[0] === 'orders' && parts[1]) {
      const id = clean(parts[1], 100);
      if (!/^cs_[A-Za-z0-9_]+$/.test(id)) return json({ error: 'Unknown order' }, 404);
      const load = async () => {
        const [s, li] = await Promise.all([stripe.checkout.sessions.retrieve(id, { expand: EXPAND }), stripe.checkout.sessions.listLineItems(id, { limit: 20 })]);
        return shape(s, li.data);
      };
      const order = await load();
      if (!parts[2] && req.method === 'GET') return json({ order });
      if (req.method !== 'POST' || !order.paymentIntent) return json({ error: 'Not allowed' }, 405);

      const action = parts[2];
      if (action === 'fulfill') {
        await stripe.paymentIntents.update(order.paymentIntent, { metadata: {
          fulfillment: 'fulfilled', fulfilled_at: String(Math.floor(Date.now() / 1000)),
          tracking: clean(body.tracking, 80), carrier: clean(body.carrier, 40) } });
      } else if (action === 'unfulfill') {
        await stripe.paymentIntents.update(order.paymentIntent, { metadata: { fulfillment: '', fulfilled_at: '', tracking: '', carrier: '' } });
      } else if (action === 'note') {
        await stripe.paymentIntents.update(order.paymentIntent, { metadata: { note: clean(body.note, 480) } });
      } else if (action === 'refund') {
        const left = order.total - order.refunded;
        const amount = body.amount == null ? left : Math.round(Number(body.amount));
        if (!Number.isFinite(amount) || amount < 1 || amount > left) return json({ error: `Refund must be between €0,01 and the €${(left / 100).toFixed(2).replace('.', ',')} not yet refunded` }, 400);
        await stripe.refunds.create({ payment_intent: order.paymentIntent, amount, reason: 'requested_by_customer' },
          { idempotencyKey: `refund-${order.paymentIntent}-${order.refunded}-${amount}` });
      } else return json({ error: 'Unknown action' }, 404);
      return json({ order: await load() });
    }
    return json({ error: 'Not found' }, 404);
  } catch (err) {
    console.error('admin failed:', err.message);
    return json({ error: err.message || 'Stripe request failed' }, 502);
  }
};

export const config = { path: ['/api/admin', '/api/admin/*'] };
