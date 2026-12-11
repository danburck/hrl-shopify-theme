/* ============================================================
   HRL checkout — our own page on Stripe Checkout (ui_mode "elements").
   Layout and look follow the old Shopify checkout.
   ============================================================ */
'use strict';

(function () {
  const PRODUCT = 'seeker';
  let FREE_SHIPPING_FROM = 10000; // cents; the API sends the value set in Admin → Settings → Shipping
  let MAX_QTY = 5;
  let code = '';       // applied discount code
  let discount = null; // { code, label } from the API
  const attribution = (function () { var q = new URLSearchParams(location.search); return { source: q.get('utm_source'), medium: q.get('utm_medium'), campaign: q.get('utm_campaign'), referrer: q.get('hrl_ref'), landing: q.get('hrl_land') }; })(); // from the link that brought them here (see theme.js)
  const KIT_FORM = 'https://app.kit.com/forms/9524089/subscriptions';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* same cap photo as the caps page; uses the one uploaded in Admin → Products when there is one */
  fetch('/api/product?handle=' + PRODUCT).then((r) => r.ok ? r.json() : null).then((d) => {
    const img = $('[data-cap-img]');
    if (img && d && d.image && /^\/[\w./?=&%-]+$/.test(d.image)) img.src = d.image;
  }).catch(() => {});

  const form = $('#checkout-form');
  const payBtn = $('#pay');
  const errorBox = $('#checkout-error');
  const emailInput = $('#email');

  let delivery = 'ship';
  let checkout = null;   // Stripe Checkout Elements SDK
  let actions = null;    // loaded actions
  let session = null;    // latest session snapshot
  /* The shipping address as typed (complete) in the address form. The session only gets
   * the address when the order is confirmed, so the shipping methods go by this. */
  let shipAddress = null;
  let busy = false;
  let first = true;      // first session comes from the request started in the page head

  /* Stripe.js is loaded async; wait for it */
  function stripeReady() {
    return new Promise((resolve) => {
      (function check() { if (window.Stripe) resolve(window.Stripe); else setTimeout(check, 20); })();
    });
  }

  /* Same look as the old Shopify checkout: white fields on black, yellow accents */
  const appearance = {
    theme: 'stripe',
    labels: 'floating',
    variables: {
      fontFamily: '-apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Roboto, Arial, sans-serif',
      fontSizeBase: '14px',
      // Yellow like the links on the old Shopify checkout. It also colours Link's
      // "Secure, fast checkout with Link" line, which was black on black before
      colorPrimary: '#fffb29',
      colorBackground: '#ffffff',
      colorText: '#101010',
      colorTextSecondary: '#6b6b6b',
      colorTextPlaceholder: '#707070',
      colorDanger: '#ff4d4f',
      borderRadius: '12px',
      spacingUnit: '4px',
      focusBoxShadow: '0 0 0 2px #fffb29',
      focusOutline: 'none',
    },
    rules: {
      '.Input': { border: '1px solid #dedede', boxShadow: 'none', padding: '14px 12px' },
      '.Input:focus': { border: '1px solid #fffb29', boxShadow: '0 0 0 1px #fffb29' },
      '.Label': { color: '#ffffff', fontWeight: '400' },
      '.Label--floating': { color: '#707070' },
      '.Label--resting': { color: '#707070' },
      '.Tab': { border: '1px solid #dedede', boxShadow: 'none', padding: '12px 14px' },
      '.Tab--selected': { border: '2px solid #fffb29', backgroundColor: '#fafaf2', boxShadow: 'none' },
      '.Tab--selected:focus': { boxShadow: '0 0 0 1px #fffb29' },
      '.TabLabel': { fontWeight: '600' },
      '.TabLabel--selected': { color: '#101010' },
      '.TabIcon--selected': { fill: '#101010' },
      '.Block': { backgroundColor: '#ffffff', border: '1px solid #dedede' },
      '.CheckboxLabel': { color: '#ffffff' },
      '.CheckboxInput': { borderColor: '#ffffff' },
      '.CheckboxInput--checked': { backgroundColor: '#fffb29', borderColor: '#fffb29' },
      '.Text': { color: '#ffffff' },
      '.TermsText': { color: '#bdbdbd' },
      '.Error': { color: '#ff4d4f' },
      '.AccordionItem': { border: '1px solid #dedede', boxShadow: 'none' },
    },
  };

  function showError(msg) {
    errorBox.textContent = msg || '';
    errorBox.hidden = !msg;
  }

  function setBusy(on) {
    busy = on;
    payBtn.disabled = on || !checkout;
    payBtn.textContent = on ? 'Processing…' : 'Pay now';
  }

  /* Discount in cents: per-discount amounts if Stripe sends them, else the total's discount line */
  function discountCents(s) {
    const per = (s.discountAmounts || []).reduce((n, d) => n + Math.abs(Number(d.minorUnitsAmount ?? (d.amount && d.amount.minorUnitsAmount)) || 0), 0);
    if (per) return per;
    const t = s.total && s.total.discount;
    return t ? Math.abs(Number(t.minorUnitsAmount) || 0) : 0;
  }

  /* ---------------- Summary (right column) ---------------- */
  function renderSummary(s) {
    if (!s) return;
    const item = s.lineItems[0];
    if (item) {
      $$('[data-qty]').forEach((el) => { el.textContent = item.quantity; });
      $('[data-line]').textContent = item.subtotal.amount;
    }
    $('[data-subtotal]').textContent = s.total.subtotal.amount;
    const off = discountCents(s);
    $('[data-discount-row]').hidden = !off;
    if (off) {
      $('[data-discount]').textContent = '−€' + (off / 100).toFixed(2);
      $('[data-code]').innerHTML = '';
      $('[data-code]').append(code, Object.assign(document.createElement('button'), { type: 'button', textContent: '×', title: 'Remove code', onclick: () => applyCode('') }));
    }
    const shipEl = $('[data-shipping]');
    // Like Shopify: no shipping cost (and a total without it) until there is an address to ship to
    const hasAddress = delivery === 'pickup' || !!shipAddress;
    if (hasAddress && s.shipping && s.shipping.shippingOption) {
      shipEl.textContent = s.shipping.shippingOption.minorUnitsAmount === 0 ? 'Free' : s.shipping.shippingOption.amount;
      shipEl.classList.remove('co-muted');
    } else {
      shipEl.textContent = delivery === 'pickup' ? 'Free' : 'Enter shipping address';
      shipEl.classList.toggle('co-muted', delivery !== 'pickup');
    }
    $$('[data-total]').forEach((el) => { el.textContent = hasAddress ? s.total.total.amount : s.total.subtotal.amount; });
  }

  /* ---------------- Shipping methods ---------------- */
  /* Show only the rate that fits the country and order total, like Shopify did */
  function matchingRates(s) {
    const country = shipAddress && shipAddress.address && shipAddress.address.country;
    if (!country) return [];
    const domestic = country === 'DE';
    const free = s.total.subtotal.minorUnitsAmount >= FREE_SHIPPING_FROM;
    return s.shippingOptions.filter((o) => {
      const name = o.displayName || '';
      const intl = /International/i.test(name);
      const isFree = /free over/i.test(name);
      return intl !== domestic && isFree === free;
    });
  }

  function estimate(o) {
    const e = o.deliveryEstimate;
    if (!e || !e.minimum || !e.maximum) return '';
    return `${e.minimum.value}–${e.maximum.value} business days`;
  }

  let choosing = false;
  async function syncShipping(s) {
    if (delivery !== 'ship' || !actions) return;
    const box = $('#shipping-methods');
    const rates = matchingRates(s);
    if (!rates.length) {
      box.innerHTML = '<p class="co-methods__empty">Enter your shipping address to view available shipping methods.</p>';
      return;
    }
    const current = s.shipping && s.shipping.shippingOption && s.shipping.shippingOption.id;
    box.innerHTML = '';
    rates.forEach((o) => {
      const label = document.createElement('label');
      label.className = 'co-method';
      label.innerHTML = '<input type="radio" name="shipping-method"><span class="co-method__name"></span><span class="co-method__price"></span>';
      const input = $('input', label);
      input.value = o.id;
      input.checked = o.id === current;
      const nameEl = $('.co-method__name', label);
      nameEl.textContent = o.displayName;
      const est = estimate(o);
      if (est) { const small = document.createElement('small'); small.textContent = est; nameEl.appendChild(small); }
      $('.co-method__price', label).textContent = o.minorUnitsAmount === 0 ? 'Free' : o.amount;
      input.addEventListener('change', () => chooseRate(o.id));
      box.appendChild(label);
    });
    if (!rates.some((o) => o.id === current) && !choosing) await chooseRate(rates[0].id);
  }

  async function chooseRate(id) {
    choosing = true;
    const res = await actions.updateShippingOption(id);
    choosing = false;
    if (res.type === 'error') showError(res.error.message);
  }

  /* ---------------- Stripe setup ---------------- */
  async function start() {
    showError('');
    setBusy(true);
    payBtn.disabled = true;

    /* The first session was already requested in the page head; later ones (Ship/Pickup switch) here */
    const sessionPromise = (first && window.HRL_SESSION) ? window.HRL_SESSION : fetch('/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product: PRODUCT, delivery, code, attribution }),
    }).then((r) => r.json().then((d) => { if (!r.ok) throw Object.assign(new Error(d.error), d); return d; }));
    first = false;
    sessionPromise.then((d) => {
      if (d.freeFrom != null) FREE_SHIPPING_FROM = d.freeFrom;
      if (d.maxQty) MAX_QTY = d.maxQty;
      discount = d.discount || null;
      if (d.pickup === false) $$('.co-toggle [data-delivery="pickup"]').forEach((b) => { b.hidden = true; });
    }, () => {});

    const fail = (err) => {
      setBusy(false);
      payBtn.disabled = true;
      showError((err && err.message) || 'Checkout is unavailable right now.');
    };

    let publishableKey = window.HRL_STRIPE_PK;
    if (!publishableKey || publishableKey.indexOf('pk_') !== 0) {
      try { publishableKey = (await sessionPromise).publishableKey; } catch (err) { fail(err); return; }
    }
    sessionPromise.catch(fail);

    const stripe = (await stripeReady())(publishableKey);
    /* Hand Stripe the secret as a promise, so it loads in parallel with our API call */
    checkout = stripe.initCheckoutElementsSdk({
      clientSecret: sessionPromise.then((d) => d.clientSecret),
      elementsOptions: { appearance, syncAddressCheckbox: delivery === 'ship' ? 'billing' : 'none' },
    });

    /* Mount the forms straight away; Stripe shows them as soon as the session is ready */
    const addressEl = delivery === 'ship'
      ? checkout.createShippingAddressElement({ display: { name: 'split' } })
      : checkout.createBillingAddressElement({ display: { name: 'split' } });
    addressEl.on('ready', () => $(delivery === 'ship' ? '#shipping-address' : '#billing-address').classList.remove('co-skeleton'));
    shipAddress = null;
    if (delivery === 'ship') {
      addressEl.on('change', (e) => {
        shipAddress = e.complete ? e.value : null;
        if (session) { renderSummary(session); syncShipping(session); }
      });
    }
    addressEl.mount(delivery === 'ship' ? '#shipping-address' : '#billing-address');
    const paymentEl = checkout.createPaymentElement({ layout: 'tabs', paymentMethodOrder: ['apple_pay', 'google_pay', 'card', 'paypal', 'klarna'] });
    paymentEl.on('ready', () => $('#payment-element').classList.remove('co-skeleton'));
    paymentEl.mount('#payment-element');

    checkout.on('change', (s) => {
      session = s;
      renderSummary(s);
      syncShipping(s);
    });

    const loaded = await checkout.loadActions();
    if (loaded.type === 'error') {
      setBusy(false);
      payBtn.disabled = true;
      showError(loaded.error.message);
      return;
    }
    actions = loaded.actions;
    session = actions.getSession();
    renderSummary(session);


    const express = checkout.createExpressCheckoutElement({
      buttonHeight: 48,
      buttonTheme: { applePay: 'white', googlePay: 'white', paypal: 'gold' },
      buttonType: { applePay: 'plain', googlePay: 'plain' },
      layout: { maxColumns: 3, maxRows: 1, overflow: 'auto' },
    });
    express.on('ready', (e) => {
      const any = e.availablePaymentMethods && Object.values(e.availablePaymentMethods).some(Boolean);
      $('.co-express').hidden = !any;
    });
    express.on('confirm', async (event) => {
      const res = await actions.confirm({ expressCheckoutConfirmEvent: event });
      if (res.type === 'error') showError(res.error.message);
    });
    express.mount('#express-checkout');

    if (emailInput.value) await actions.updateEmail(emailInput.value);
    setBusy(false);
  }

  /* Re-create the session when switching between Ship and Pickup */
  function teardown() {
    if (!checkout) return;
    ['getPaymentElement', 'getShippingAddressElement', 'getBillingAddressElement', 'getExpressCheckoutElement'].forEach((fn) => {
      const el = checkout[fn] && checkout[fn]();
      if (el) el.destroy();
    });
    checkout = null;
    actions = null;
  }

  $$('.co-toggle [data-delivery]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.delivery;
      if (next === delivery || busy) return;
      delivery = next;
      $$('.co-toggle [data-delivery]').forEach((b) => b.setAttribute('aria-checked', String(b === btn)));
      $$('[data-show]').forEach((el) => { el.hidden = el.dataset.show !== delivery; });
      $('#shipping-methods').innerHTML = '<p class="co-methods__empty">Enter your shipping address to view available shipping methods.</p>';
      ['#shipping-address', '#billing-address', '#payment-element'].forEach((sel) => $(sel).classList.add('co-skeleton'));
      teardown();
      start();
    });
  });

  /* Quantity stepper in the summary */
  $$('[data-step]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!actions || !session) return;
      const item = session.lineItems[0];
      const qty = Math.min(MAX_QTY, Math.max(1, item.quantity + Number(btn.dataset.step)));
      if (qty === item.quantity) return;
      const res = await actions.updateLineItemQuantity({ lineItem: item.id, quantity: qty });
      if (res.type === 'error') showError(res.error.message);
    });
  });

  /* Discount code: a new session with the code (checked against Admin → Discounts) */
  function codeMessage(msg, isError) {
    const el = $('#code-msg');
    el.textContent = msg || '';
    el.hidden = !msg;
    el.classList.toggle('is-error', !!isError);
  }
  async function applyCode(next) {
    if (busy) return;
    if (next) {
      $('#code-apply').disabled = true;
      const r = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ product: PRODUCT, delivery, code: next, checkCode: true }) }).catch(() => null);
      $('#code-apply').disabled = false;
      if (!r || !r.ok) { codeMessage(r ? ((await r.json().catch(() => ({}))).error || 'This discount code isn\'t valid.') : 'Could not check the code. Try again.', true); return; }
    }
    code = next;
    codeMessage('');
    if (next) $('#code').value = '';
    ['#shipping-address', '#billing-address', '#payment-element'].forEach((sel) => $(sel).classList.add('co-skeleton'));
    teardown();
    await start();
    if (code && discount) codeMessage(`${discount.code}: ${discount.label} applied.`);
  }
  $('#code-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#code').value.trim().toUpperCase();
    if (v && v !== code) applyCode(v);
  });

  emailInput.addEventListener('change', async () => {
    if (!actions || !emailInput.value) return;
    const res = await actions.updateEmail(emailInput.value);
    if (res.type === 'error') showError(res.error.message);
    else showError('');
  });

  /* Newsletter opt-in goes to Kit, like the signup form in the footer */
  function subscribeToKit(email) {
    const body = new FormData();
    body.set('email_address', email);
    return Promise.race([
      fetch(KIT_FORM, { method: 'POST', body, mode: 'no-cors' }).catch(() => {}),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!actions || busy) return;
    showError('');
    const email = emailInput.value.trim();
    if (!email || !emailInput.checkValidity()) {
      showError('Enter a valid email address.');
      emailInput.focus();
      return;
    }
    setBusy(true);
    const emailRes = await actions.updateEmail(email);
    if (emailRes.type === 'error') { setBusy(false); showError(emailRes.error.message); return; }
    if ($('#newsletter').checked) await subscribeToKit(email);

    const res = await actions.confirm();
    if (res.type === 'error') {
      setBusy(false);
      showError(res.error.message);
    }
    /* on success Stripe redirects to /thank-you */
  });

  /* Mobile summary toggle */
  const toggle = $('.co-summary-toggle');
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('co-summary-open', open);
  });

  start();
})();
