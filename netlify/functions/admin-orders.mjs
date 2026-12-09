/**
 * Orders admin API, behind the /admin password gate (edge function admin-auth.js).
 *
 * GET  /admin/api/orders            -> { mode, stats, orders[] }
 * POST /admin/api/orders  { paymentIntent, status: "open"|"shipped"|"picked_up", tracking? }
 *      stores fulfilment on the payment's metadata in Stripe and returns the updated order.
 * POST /admin/api/orders  { paymentIntent, action: "note", note }      private note, on the payment's metadata
 * POST /admin/api/orders  { paymentIntent, action: "refund", amount }  refund in cents (to the card)
 *
 * Env: STRIPE_SECRET_KEY (or STRIPE_ADMIN_KEY, a restricted key with read access to Checkout Sessions,
 *      Customers, Invoices, Charges, Balance, and write access to PaymentIntents),
 *      ADMIN_PASSWORD, STOCK_START (caps available when the new shop opened, default 49).
 */
import Stripe from 'stripe';
import { authorised, getSettings, modeOf } from '../lib/shop.mjs';

const STATUSES = ['open', 'shipped', 'picked_up'];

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
    name: ship?.name || s.customer_details?.name || cust?.name || '',
    phone: s.customer_details?.phone || '',
    address: ship?.address || null,
    billing: s.customer_details?.address || null,
    receiptUrl: charge?.receipt_url || null,
    paidAt: charge?.created || s.created,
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
    refundedAt: meta.refunded_at || '',
    withdrawalAt: cust?.metadata?.withdrawal_received_at || '',
    withdrawalItems: cust?.metadata?.withdrawal_items || '',
    customerId: cust?.id || null,
    discount: s.total_details?.amount_discount || 0,
    code: s.metadata?.code || '',
    source: { utm_source: s.metadata?.utm_source || '', utm_medium: s.metadata?.utm_medium || '', utm_campaign: s.metadata?.utm_campaign || '',
      referrer: s.metadata?.referrer || '', landing: s.metadata?.landing || '' },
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

function statsFor(orders, stockStart) {
  const now = new Date();
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000;
  const net = (o) => o.total - o.refunded;
  const kept = orders.filter((o) => o.payment !== 'refunded');
  const sold = kept.reduce((n, o) => n + o.quantity, 0);
  return {
    revenueMonth: orders.filter((o) => o.created >= monthStart).reduce((n, o) => n + net(o), 0),
    revenueAll: orders.reduce((n, o) => n + net(o), 0),
    orders: orders.length,
    toFulfil: kept.filter((o) => o.fulfilment === 'open').length,
    capsSold: sold,
    capsLeft: stockStart - sold,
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
      const [orders, settings] = await Promise.all([listOrders(stripe), getSettings(modeOf(key))]);
      let payout = null;
      try {
        const b = await stripe.balance.retrieve();
        const eur = (arr) => (arr || []).filter((x) => x.currency === 'eur').reduce((n, x) => n + x.amount, 0);
        payout = { available: eur(b.available), pending: eur(b.pending) };
      } catch { /* key without balance access */ }
      return Response.json({ mode: key.includes('_live_') ? 'live' : 'test', stats: statsFor(orders, settings.products.seeker.stockStart), payout, orders }, { headers });
    }

    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      const status = String(body.status || '');
      const action = String(body.action || 'fulfil');
      if (!/^pi_[A-Za-z0-9]+$/.test(String(body.paymentIntent || '')) || (action === 'fulfil' && !STATUSES.includes(status)) || !['fulfil', 'note', 'refund'].includes(action)) {
        return Response.json({ error: 'Bad request' }, { status: 400 });
      }
      const pi = await stripe.paymentIntents.retrieve(body.paymentIntent);
      if (pi.metadata?.shop !== 'hrl') {
        /* older test orders were made before the shop tag existed; allow them, but never touch other apps' payments */
        if (!/SEEKER/i.test(pi.description || '') && !(pi.metadata?.handle)) {
          const sessions = await stripe.checkout.sessions.list({ payment_intent: pi.id, limit: 1, expand: ['data.line_items'] });
          const s = sessions.data[0];
          if (!s || !(s.line_items?.data || []).some((li) => /SEEKER/i.test(li.description || ''))) {
            return Response.json({ error: 'Not an HRL order' }, { status: 403 });
          }
        }
      }
      if (action === 'note') {
        const note = String(body.note || '').replace(/[\r\t]+/g, ' ').trim().slice(0, 490);
        await stripe.paymentIntents.update(pi.id, { metadata: { note } });
        return Response.json({ ok: true, paymentIntent: pi.id, note }, { headers });
      }
      if (action === 'refund') {
        const charge = pi.latest_charge ? await stripe.charges.retrieve(pi.latest_charge) : null;
        const left = charge ? charge.amount - charge.amount_refunded : 0;
        const amount = Math.round(Number(body.amount));
        if (!Number.isFinite(amount) || amount < 1 || amount > left) {
          return Response.json({ error: `Refund must be between €0,01 and €${(left / 100).toFixed(2).replace('.', ',')}` }, { status: 400 });
        }
        await stripe.refunds.create({ payment_intent: pi.id, amount, reason: 'requested_by_customer' },
          { idempotencyKey: `refund-${pi.id}-${charge.amount_refunded}-${amount}` });
        await stripe.paymentIntents.update(pi.id, { metadata: { refunded_at: new Date().toISOString() } });
        return Response.json({ ok: true, paymentIntent: pi.id, refunded: charge.amount_refunded + amount }, { headers });
      }
      const tracking = String(body.tracking || '').trim().slice(0, 200);
      await stripe.paymentIntents.update(pi.id, {
        metadata: {
          fulfilment: status,
          tracking: status === 'open' ? '' : tracking,
          fulfilled_at: status === 'open' ? '' : new Date().toISOString(),
        },
      });
      return Response.json({ ok: true, paymentIntent: pi.id, fulfilment: status, tracking: status === 'open' ? '' : tracking }, { headers });
    }

    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  } catch (err) {
    console.error('admin orders failed', err.message);
    return Response.json({ error: err.message }, { status: 502 });
  }
};

export const config = { path: '/admin/api/orders' };
