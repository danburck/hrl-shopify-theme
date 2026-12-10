/**
 * GET /admin/api/kit?email=…  -> { configured, found, state, created, tags[] }
 * Looks the customer up in Kit (the newsletter). Behind the /admin password gate.
 * Env: KIT_API_KEY (Kit → Settings → Developer → API keys, a v4 key). Without it, configured is false.
 */
import { authorised } from '../lib/shop.mjs';

const KIT = 'https://api.kit.com/v4';

export default async (req) => {
  if (!authorised(req)) return Response.json({ error: 'Login required' }, { status: 401 });
  const headers = { 'Cache-Control': 'no-store' };
  const key = process.env.KIT_API_KEY;
  if (!key) return Response.json({ configured: false }, { headers });
  const email = (new URL(req.url).searchParams.get('email') || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return Response.json({ error: 'Bad email' }, { status: 400 });
  const get = (path) => fetch(KIT + path, { headers: { 'X-Kit-Api-Key': key, Accept: 'application/json' } })
    .then(async (r) => { if (!r.ok) throw new Error(`Kit answered ${r.status}`); return r.json(); });
  try {
    const d = await get(`/subscribers?email_address=${encodeURIComponent(email)}&status=all&include=tags`);
    const s = (d.subscribers || [])[0];
    if (!s) return Response.json({ configured: true, found: false }, { headers });
    return Response.json({ configured: true, found: true, id: s.id, state: s.state, created: s.created_at, tags: (s.tags || []).map((x) => x.name || x) }, { headers });
  } catch (err) {
    return Response.json({ configured: true, error: err.message }, { status: 502, headers });
  }
};

export const config = { path: '/admin/api/kit' };
