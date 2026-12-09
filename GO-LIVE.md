# Going live on Netlify

Status on 9 Dec 2026. Shopify is charged next on **11 Jan 2027**, so all of this has to be done before then.

## Done and checked

- **All 18 pages render the same as on Shopify.** Checked page by page against hyperreallove.com: the text is
  identical, and the screenshots differ by about 1% (the glowing dot). There are only three deliberate changes. The Shopify
  cookie banner is gone, because there are no Shopify trackers any more. Privacy policy names Stripe and Netlify
  instead of Shopify. The footer, the refund policy and the cancellation rights page link the new
  withdrawal form (`/withdraw`).
- **Old Shopify URLs redirect (301).** `/pages/*`, `/products/seeker`, `/collections/all`, `/cart` and
  `/policies/*` go to the new addresses.
- **Kit signup.** The form loads on every page that had it (footer, home, manifesto, journal club).
- **Checkout, test mode.** Shipping and pickup both work: they're paid, the invoice is created with the shipping
  cost and § 19 footer, and the PDF link works. Invoice numbers run HRL-3817, HRL-3818, … (set in Stripe).
- **Shopify admin screenshots** are archived in `shopify-archive/`.

## Steps that need Daniel

1. **Export the Shopify data**, because the screenshots aren't the export. In Shopify admin, download:
   Orders → Export (all orders, CSV), Customers → Export (CSV), Products → Export (CSV), and
   Settings → Billing → download each bill as a PDF. Put them in `shopify-archive/exports/`.
2. **Ship or hand over order #1001.** It's still unfulfilled in Shopify. Mark it fulfilled before closing.
3. **Live Stripe keys in Netlify.** Netlify → hyperreallove-preview → Site configuration → Environment
   variables. Set `STRIPE_SECRET_KEY` to the live secret key (or a restricted key with Checkout
   Sessions, Customers and Invoices write access), and `STRIPE_PUBLISHABLE_KEY` to the live publishable key.
   Scope both to **Production** only, so draft links stay in test mode.
4. **Stripe customer emails (live).** Stripe → Settings → Customer emails: turn on "Successful payments"
   (receipt with the invoice PDF) and "Refunds".
4b. **Email sender for the withdrawal form.** `/withdraw` saves each withdrawal on the Stripe customer, but it
   only emails the legally required confirmation once `RESEND_API_KEY` and `WITHDRAW_FROM` are set
   (a free resend.com account, with hyperreallove.com verified there by adding DNS records).
5. **Publish the site.** Say "deploy to production". Claude then publishes the `netlify-port` branch with
   `netlify deploy --prod`. Then do one real purchase, refund it, and check the receipt and invoice.
6. **Point the domain at Netlify.** The DNS is at Squarespace (registrar GoDaddy). Netlify → Domain
   management → Add `hyperreallove.com`. Then, at Squarespace DNS, change only these two records:
   - `@` A `23.227.38.65` (Shopify) → `75.2.60.5` (Netlify)
   - `www` CNAME `shops.myshopify.com` → `hyperreallove-preview.netlify.app`

   **Don't touch the MX records (Google mail) or the TXT records.** Netlify issues the HTTPS certificate
   by itself within about an hour.
7. **Close Shopify**, only after the site has been live on Netlify for a day. Settings → Plan →
   Deactivate store. Do it before 11 Jan 2027.

## Orders admin (/admin)

`/admin` lists the shop's orders from Stripe, like Shopify's Orders page: tiles (to fulfil, revenue, caps
sold and left), tabs (Unfulfilled, Fulfilled, Pickup, Refunded), search, and an order panel with the
address to copy for the DHL label, "Mark as shipped / picked up" with a tracking number, an email-the-customer
button and links to the invoice and to Stripe for refunds. Fulfilment is saved on the payment's metadata in Stripe.

- Set `ADMIN_PASSWORD` in Netlify (all scopes). Until then `/admin` stays locked. Log in with any username.
- Optional: `STOCK_START` (caps available at launch, default 49) and `STRIPE_ADMIN_KEY`, a restricted key
  (read: Checkout Sessions, Customers, Invoices, Charges, Balance; write: PaymentIntents) used instead of the
  checkout key.
