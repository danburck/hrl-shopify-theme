/**
 * Orders admin API, behind the /admin password gate (edge function admin-auth.js).
 *
 * GET  /admin/api/orders            -> { mode, stats, orders[] }
 * POST /admin/api/orders  { paymentIntent, status: "open"|"shipped"|"picked_up", tracking? }
 *      stores fulfilment on the payment's metadata in Stripe and returns the updated order.
 *
 * Env: STRIPE_SECRET_KEY (or STRIPE_ADMIN_KEY, a restricted key with read access to Checkout Sessions,
 *      Customers, Invoices, Charges, Balance, and write access to PaymentIntents),
 *      ADMIN_PASSWORD, STOCK_START (caps available when the new shop opened, default 49).
 */
import Stripe from 'stripe';

const STATUSES = ['open', 'shipped', 'picked_up'];

function authorised(req) {
  const password = process.env.ADMIN_PASSWORD;
  const header = req.headers.get('authorization') || '';
  if (!password || !header.startsWith('Basic ')) return false;
  try { return Buffer.from(header.slice(6), 'base64').toString().split(':').slice(1).join(':') === password; }
  catch { return false; }
}

function toOrder(s) {
  const pi = typeof s.payment_intent === 'object' ? s.payment_intent : null;
  const charge = pi && typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
  const rate = s.shipping_cost && typeof s.shipping_cost.shipping_rate === 'object' ? s.shipping_cost.shipping_rate : null;
  const ship = s.collected_information?.shipping_details || s.shipping_details || null;
  const cust = typeof s.customer === 'object' && s.customer ? s.customer : null;
  const inv = typeof s.invoice === 'object' && s.invoice ? s.invoice : null;
  const items = (s.line_items?.data || []).map((li) => ({ name: li.description, quantity: li.quantity, amount: li.amount_total }));
  const delivery = s.metadata?.delivery || (rate?.metadata?.rule === 'pickup' ? 'pickup' : 'ship');
  const refunded = charge ? charge.amount_refunded : 0;
  const meta = pi?.metadata || {};
  return {
    id: s.id,
    paymentIntent: pi?.id || null,
    number: inv?.number || null,
    invoiceUrl: inv?.hosted_invoice_url || null,
    invoicePdf: inv?.invoice_pdf || null,
    created: s.created,
    livemode: s.livemode,
    email: s.customer_details?.email || cust?.email || '',
    name: s.customer_details?.name || ship?.name || cust?.name || '',
    shipName: ship?.name || '',
    phone: s.customer_details?.phone || '',
    address: ship?.address || null,
    billing: s.customer_details?.address || null,
    billingName: s.customer_details?.name || '',
    note: meta.note || '',
    delivery,
    shippingName: rate?.display_name || '',
    shippingAmount: s.shipping_cost?.amount_total || 0,
    items,
    quantity: items.reduce((n, i) => n + (i.quantity || 0), 0),
    total: s.amount_total,
    currency: s.currency,
    refunded,
    payment: refunded >= s.amount_total && refunded > 0 ? 'refunded' : refunded > 0 ? 'partially_refunded' : 'paid',
    fulfilment: STATUSES.includes(meta.fulfilment) ? meta.fulfilment : 'open',
    tracking: meta.tracking || '',
    fulfilledAt: meta.fulfilled_at || '',
    withdrawalAt: cust?.metadata?.withdrawal_received_at || '',
    withdrawalItems: cust?.metadata?.withdrawal_items || '',
    customerId: cust?.id || null,
  };
}

async function listOrders(stripe) {
  const orders = [];
  let starting_after;
  for (let page = 0; page < 5; page++) {
    const res = await stripe.checkout.sessions.list({
      status: 'complete', limit: 100, starting_after,
      expand: ['data.line_items', 'data.payment_intent.latest_charge', 'data.shipping_cost.shipping_rate', 'data.customer', 'data.invoice'],
    });
    for (const s of res.data) {
      const ours = s.metadata?.shop === 'hrl' || (s.line_items?.data || []).some((li) => /SEEKER/i.test(li.description || ''));
      if (ours && s.payment_status === 'paid') orders.push(toOrder(s));
    }
    if (!res.has_more) break;
    starting_after = res.data[res.data.length - 1].id;
  }
  return orders;
}

function statsFor(orders) {
  const now = new Date();
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000;
  const net = (o) => o.total - o.refunded;
  const kept = orders.filter((o) => o.payment !== 'refunded');
  const sold = kept.reduce((n, o) => n + o.quantity, 0);
  const start = Number(process.env.STOCK_START || 49);
  return {
    revenueMonth: orders.filter((o) => o.created >= monthStart).reduce((n, o) => n + net(o), 0),
    revenueAll: orders.reduce((n, o) => n + net(o), 0),
    orders: orders.length,
    toFulfil: kept.filter((o) => o.fulfilment === 'open').length,
    capsSold: sold,
    capsLeft: start - sold,
  };
}

export default async (req) => {
  if (!authorised(req)) return Response.json({ error: 'Login required' }, { status: 401 });
  const key = process.env.STRIPE_ADMIN_KEY || process.env.STRIPE_SECRET_KEY;
  if (!key) return Response.json({ error: 'Stripe key missing' }, { status: 500 });
  const stripe = new Stripe(key);
  const headers = { 'Cache-Control': 'no-store' };

  try {
    if (req.method === 'GET') {
      const orders = await listOrders(stripe);
      let payout = null;
      try {
        const b = await stripe.balance.retrieve();
        const eur = (arr) => (arr || []).filter((x) => x.currency === 'eur').reduce((n, x) => n + x.amount, 0);
        payout = { available: eur(b.available), pending: eur(b.pending) };
      } catch { /* key without balance access */ }
      return Response.json({ mode: key.includes('_live_') ? 'live' : 'test', stats: statsFor(orders), payout, orders }, { headers });
    }

    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const status = body.status === undefined ? null : String(body.status);
      const hasNote = typeof body.note === 'string';
      if (!/^pi_[A-Za-z0-9]+$/.test(String(body.paymentIntent || '')) || (status !== null && !STATUSES.includes(status)) || (status === null && !hasNote)) {
        return Response.json({ error: 'Bad request' }, { status: 400 });
      }
      const tracking = String(body.tracking || '').trim().slice(0, 200);
      const pi = await stripe.paymentIntents.retrieve(body.paymentIntent);
      if (pi.metadata?.shop !== 'hrl') {
        /* older test orders were made before the shop tag existed; allow them, but never touch other apps' payments */
        const sessions = await stripe.checkout.sessions.list({ payment_intent: pi.id, limit: 1, expand: ['data.line_items'] });
        const s = sessions.data[0];
        if (!s || !(s.line_items?.data || []).some((li) => /SEEKER/i.test(li.description || ''))) {
          return Response.json({ error: 'Not an HRL order' }, { status: 403 });
        }
      }
      const metadata = {};
      if (status !== null) Object.assign(metadata, {
        fulfilment: status,
        tracking: status === 'open' ? '' : tracking,
        fulfilled_at: status === 'open' ? '' : new Date().toISOString(),
      });
      if (hasNote) metadata.note = body.note.trim().slice(0, 500);
      const updated = await stripe.paymentIntents.update(pi.id, { metadata });
      const m = updated.metadata || {};
      return Response.json({ ok: true, paymentIntent: pi.id, fulfilment: m.fulfilment || 'open', tracking: m.tracking || '', fulfilledAt: m.fulfilled_at || '', note: m.note || '' }, { headers });
    }

    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  } catch (err) {
    console.error('admin orders failed', err.message);
    return Response.json({ error: err.message }, { status: 502 });
  }
};

export const config = { path: '/admin/api/orders' };
