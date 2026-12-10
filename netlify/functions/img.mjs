/**
 * GET /api/img/<key>  serves a product photo uploaded under Admin → Products.
 */
import { getStore } from '@netlify/blobs';

export default async (req) => {
  const key = decodeURIComponent(new URL(req.url).pathname.split('/').pop() || '');
  if (!/^[\w-]+\.(webp|png)$/.test(key)) return new Response('Not found', { status: 404 });
  const hit = await getStore('hrl-images').getWithMetadata(key, { type: 'arrayBuffer' }).catch(() => null);
  if (!hit) return new Response('Not found', { status: 404 });
  return new Response(hit.data, { headers: { 'Content-Type': hit.metadata?.type || 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable' } });
};

export const config = { path: '/api/img/*' };
