/**
 * Password gate for /admin and its API (/admin/api/*).
 * Browser login prompt (HTTP Basic auth). Any username; the password is the
 * ADMIN_PASSWORD environment variable. Without it, /admin stays locked.
 */
export default async (req, context) => {
  const password = Netlify.env.get('ADMIN_PASSWORD');
  const header = req.headers.get('authorization') || '';
  let given = '';
  if (header.startsWith('Basic ')) {
    try { given = atob(header.slice(6)).split(':').slice(1).join(':'); } catch { /* bad header */ }
  }
  if (password && given && timingSafeEqual(given, password)) return context.next();

  return new Response(password ? 'Login required' : 'Admin is not set up yet (ADMIN_PASSWORD missing)', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="HRL admin", charset="UTF-8"',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  });
};

function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

export const config = { path: ['/admin', '/admin/*'] };
