/**
 * POST /admin/api/image?handle=seeker   body: the image file itself (Content-Type image/webp or image/png)
 * Saves a new product photo and makes it the product's image. Behind the /admin password gate.
 * The caps page builds the 3D cap from the photo's outline, so it has to be a cut-out with a transparent background.
 * Each upload gets a new name, so browsers and the CDN can cache images forever.
 */
import { getStore } from '@netlify/blobs';
import { authorised, getSettings, saveSettings, modeOf } from '../lib/shop.mjs';

const TYPES = { 'image/webp': 'webp', 'image/png': 'png' };
const MAX = 4 * 1024 * 1024;

export default async (req) => {
  if (!authorised(req)) return Response.json({ error: 'Login required' }, { status: 401 });
  if (req.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405 });
  const handle = new URL(req.url).searchParams.get('handle') || '';
  const type = (req.headers.get('content-type') || '').split(';')[0].trim();
  if (!TYPES[type]) return Response.json({ error: 'Use a WebP or PNG with a transparent background.' }, { status: 415 });

  const mode = modeOf(process.env.STRIPE_ADMIN_KEY || process.env.STRIPE_SECRET_KEY);
  const settings = await getSettings(mode);
  if (!settings.products[handle]) return Response.json({ error: 'Unknown product' }, { status: 404 });

  const data = await req.arrayBuffer();
  if (!data.byteLength || data.byteLength > MAX) return Response.json({ error: 'The image must be under 4 MB.' }, { status: 413 });

  const key = `${handle}-${Date.now().toString(36)}.${TYPES[type]}`;
  await getStore('hrl-images').set(key, data, { metadata: { type } });
  settings.products[handle].image = `/api/img/${key}`;
  await saveSettings(mode, settings);
  return Response.json({ ok: true, image: settings.products[handle].image, settings }, { headers: { 'Cache-Control': 'no-store' } });
};

export const config = { path: '/admin/api/image' };
