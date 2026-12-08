/**
 * POST /api/withdraw  body: { name, email, order, items? }
 * Electronic withdrawal function (§ 356a BGB, "Vertrag widerrufen" → "Widerruf bestätigen").
 *
 * 1. Stamps the time of receipt.
 * 2. Notes the withdrawal on the matching Stripe customer (metadata), so it shows in the Dashboard.
 * 3. Emails the receipt to the customer and a copy to the shop, if an email sender is set up.
 *
 * Env:
 *   STRIPE_SECRET_KEY            (already set for checkout)
 *   RESEND_API_KEY               optional, enables the receipt email (resend.com)
 *   WITHDRAW_FROM                e.g. "Hyper Real Love <info@hyperreallove.com>" (a domain verified in Resend)
 *   WITHDRAW_NOTIFY              shop inbox for the copy, default info@hyperreallove.com
 */
import Stripe from 'stripe';

const clean = (v, max = 300) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });

  let body = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const name = clean(body.name, 120);
  const email = clean(body.email, 200);
  const order = clean(body.order, 120);
  const items = clean(body.items, 300) || 'the whole order';
  if (!name || !order || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: 'Please fill in your name, a valid email and your order' }, { status: 400 });
  }

  const receivedAt = new Date().toISOString();
  const berlin = new Date(receivedAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'long', timeStyle: 'medium' });
  console.log('withdrawal', JSON.stringify({ receivedAt, name, email, order, items }));

  /* Note it on the Stripe customer, if there is one with this email */
  let stripeCustomer = null;
  if (process.env.STRIPE_SECRET_KEY) {
    try {
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
      const found = await stripe.customers.list({ email, limit: 1 });
      if (found.data[0]) {
        stripeCustomer = found.data[0].id;
        await stripe.customers.update(stripeCustomer, {
          metadata: { withdrawal_received_at: receivedAt, withdrawal_order: order, withdrawal_items: items.slice(0, 450) },
        });
      }
    } catch (err) {
      console.error('stripe note failed', err.message);
    }
  }

  /* Receipt on a durable medium (email), plus a copy for the shop */
  let emailed = false;
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.WITHDRAW_FROM;
  const notify = process.env.WITHDRAW_NOTIFY || 'info@hyperreallove.com';
  if (apiKey && from) {
    const lines = [
      ['Name', name], ['E-Mail', email], ['Bestellung / Order', order], ['Widerruf für / Withdrawal of', items],
      ['Eingegangen am / Received', `${berlin} (Europe/Berlin)`],
    ];
    const table = lines.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${k}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join('');
    const html = `<p>Hallo ${esc(name)},</p>
<p>wir haben deinen Widerruf erhalten. / We have received your withdrawal.</p>
<table style="border-collapse:collapse">${table}</table>
<p>Bitte schicke die Ware innerhalb von 14 Tagen zurück an / Please send the item back within 14 days to:<br>
Daniel Martin Burckhardt, Hyper Real Love, Bouchéstr. 53, 12059 Berlin, Germany</p>
<p>Wir erstatten dir den Betrag innerhalb von 14 Tagen über die Zahlungsart, mit der du bezahlt hast. / We'll refund you within 14 days to the payment method you used.</p>
<p>Hyper Real Love<br><a href="mailto:info@hyperreallove.com">info@hyperreallove.com</a></p>`;
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from, to: [email], bcc: [notify], reply_to: notify,
          subject: `Eingangsbestätigung Widerruf / Withdrawal received – ${order}`,
          html,
        }),
      });
      emailed = res.ok;
      if (!res.ok) console.error('receipt email failed', res.status, await res.text());
    } catch (err) {
      console.error('receipt email failed', err.message);
    }
  }

  return Response.json({ ok: true, receivedAt, emailed, noted: Boolean(stripeCustomer) });
};

export const config = { path: '/api/withdraw' };
