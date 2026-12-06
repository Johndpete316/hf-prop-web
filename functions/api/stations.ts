// Cloudflare Pages Function: same-origin pass-through for the KC2G ionosonde feed,
// which does not send CORS headers. All physics stays in the browser.
const UPSTREAM = 'https://prop.kc2g.com/api/stations.json';

export const onRequestGet: PagesFunction = async () => {
  try {
    const res = await fetch(UPSTREAM, {
      headers: { Accept: 'application/json', 'User-Agent': 'AroundTheWorld-HF-sim' },
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    if (!res.ok) {
      return Response.json({ error: `upstream ${res.status}` }, { status: 502 });
    }
    return new Response(res.body, {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=300',
      },
    });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
};
