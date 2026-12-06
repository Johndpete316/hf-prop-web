// Cloudflare Worker: serves the static app from ./dist and proxies the KC2G
// ionosonde feed (which sends no CORS headers) at /api/stations.
// All propagation physics runs in the browser.
interface Env {
  ASSETS: Fetcher;
}

const UPSTREAM = 'https://prop.kc2g.com/api/stations.json';

async function stations(): Promise<Response> {
  try {
    const res = await fetch(UPSTREAM, {
      headers: { Accept: 'application/json', 'User-Agent': 'AroundTheWorld-HF-sim' },
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    if (!res.ok) return Response.json({ error: `upstream ${res.status}` }, { status: 502 });
    return new Response(res.body, {
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/stations') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
      }
      return stations();
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
