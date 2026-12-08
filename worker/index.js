const API = "https://v3.football.api-sports.io";
const EUROPE = [
  "UEFA Champions League",
  "UEFA Europa League",
  "UEFA Europa Conference League",
  "UEFA Super Cup"
];
const CACHE_TTL = 300;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin"
    };

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "GET") return out({ error: "Method not allowed" }, 405, cors);
    if (url.pathname === "/health") {
      return out({ ok: true, service: "iddaa-ai-scanner-api", apiKeyConfigured: Boolean(env.API_FOOTBALL_KEY) }, 200, cors);
    }
    if (url.pathname !== "/fixtures") return out({ error: "Not found" }, 404, cors);
    if (!env.API_FOOTBALL_KEY) return out({ error: "API_FOOTBALL_KEY secret is not configured" }, 503, cors);

    const date = url.searchParams.get("date");
    if (!date || !/^\\d{4}-\\d{2}-\\d{2}$/.test(date)) {
      return out({ error: "date parameter must be YYYY-MM-DD" }, 400, cors);
    }

    // Cache by date so repeated page loads do not consume API-Football quota.
    const cacheKey = new Request("https://iddaa-ai-scanner-cache.local/fixtures?date=" + date);
    const cache = caches.default;
    const cached = await cache.match(cacheKey);
    if (cached) {
      const data = await cached.json();
      return out({ ...data, cached: true }, 200, cors);
    }

    try {
      const upstream = await fetch(API + "/fixtures?date=" + encodeURIComponent(date), {
        headers: { "x-apisports-key": env.API_FOOTBALL_KEY }
      });
      const body = await upstream.json();

      // API-Football sometimes returns rate-limit errors with HTTP 200.
      if (body.errors && Object.keys(body.errors).length > 0) {
        const limited = Boolean(body.errors.rateLimit);
        const status = limited ? 429 : (upstream.ok ? 502 : upstream.status);
        return out({
          ok: false,
          date,
          error: limited ? "API-Football dakikalık istek sınırı doldu. 60 saniye bekleyip tekrar deneyin." : "Football data provider error",
          providerStatus: upstream.status,
          errors: body.errors,
          retryAfterSeconds: limited ? 60 : null
        }, status, { ...cors, "Retry-After": limited ? "60" : "0" });
      }

      if (!upstream.ok) {
        return out({ ok: false, error: "Football data provider error", providerStatus: upstream.status }, upstream.status, cors);
      }

      const matches = Array.isArray(body.response) ? body.response : [];
      const data = {
        ok: true,
        date,
        results: Number(body.results ?? matches.length),
        response: matches,
        categories: {
          europe: EUROPE,
          detectedEuropeCount: matches.filter(m => EUROPE.includes(m.league?.name)).length
        },
        provider: "API-Football"
      };

      // Store successful responses for five minutes.
      ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(data), {
        headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + CACHE_TTL }
      })));

      return out(data, 200, cors);
    } catch (e) {
      return out({ ok: false, error: "Unable to contact football data provider", message: e.message }, 502, cors);
    }
  }
};

function out(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
