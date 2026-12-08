const API = "https://v3.football.api-sports.io";
const EUROPE = [
  "UEFA Champions League",
  "UEFA Europa League",
  "UEFA Europa Conference League",
  "UEFA Super Cup"
];

const FIXTURES_TTL = 300;
const STATUS_TTL = 60;
const ERROR_TTL = 60;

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
    if (request.method !== "GET") return out({ ok: false, error: "Method not allowed" }, 405, cors);

    if (url.pathname === "/" || url.pathname === "/health") {
      return out({
        ok: true,
        service: "iddaa-ai-scanner-api",
        apiKeyConfigured: Boolean(env.API_FOOTBALL_KEY)
      }, 200, cors);
    }

    if (url.pathname !== "/status" && url.pathname !== "/fixtures") {
      return out({ ok: false, error: "Not found" }, 404, cors);
    }

    if (!env.API_FOOTBALL_KEY) {
      return out({ ok: false, error: "API_FOOTBALL_KEY secret is not configured" }, 503, cors);
    }

    const isStatus = url.pathname === "/status";
    const date = url.searchParams.get("date");

    if (!isStatus && (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      return out({ ok: false, error: "date parameter must be YYYY-MM-DD" }, 400, cors);
    }

    const cacheUrl = isStatus
      ? "https://iddaa-ai-scanner-cache.local/status"
      : "https://iddaa-ai-scanner-cache.local/fixtures?date=" + encodeURIComponent(date);
    const cacheKey = new Request(cacheUrl);
    const cache = caches.default;

    // Return cached data before contacting API-Football.
    const cached = await cache.match(cacheKey);
    if (cached) {
      const data = await cached.json();
      return out({ ...data, cached: true }, data.ok === false && data.providerStatus === 429 ? 429 : 200, cors);
    }

    try {
      const path = isStatus ? "/status" : "/fixtures?date=" + encodeURIComponent(date);
      const upstream = await fetch(API + path, {
        method: "GET",
        headers: { "x-apisports-key": env.API_FOOTBALL_KEY }
      });
      const body = await upstream.json();
      const hasErrors = body.errors && Object.keys(body.errors).length > 0;

      if (hasErrors || !upstream.ok) {
        const rateLimited = Boolean(body.errors?.rateLimit) ||
          upstream.status === 429 ||
          /too many requests|rate limit/i.test(JSON.stringify(body.errors || {}));

        const errorData = {
          ok: false,
          date: isStatus ? undefined : date,
          error: rateLimited
            ? "API-Football dakikalık istek sınırı dolu. Bekleyin; aynı isteği tekrar tekrar göndermeyin."
            : "API-Football veri sağlayıcısı hata döndürdü.",
          providerStatus: upstream.status,
          errors: body.errors || {},
          retryAfterSeconds: rateLimited ? 60 : null
        };

        // Cache errors too, so refreshing the page cannot repeatedly hit the provider.
        await storeCache(ctx, cache, cacheKey, errorData, ERROR_TTL);
        return out(errorData, rateLimited ? 429 : 502, {
          ...cors,
          ...(rateLimited ? { "Retry-After": "60" } : {})
        });
      }

      let result;
      if (isStatus) {
        const account = body.response?.account || {};
        const subscription = body.response?.subscription || {};
        const requests = body.response?.requests || {};
        result = {
          ok: true,
          account: { name: account.firstname || null },
          subscription: {
            plan: subscription.plan || null,
            active: subscription.active ?? null,
            end: subscription.end || null
          },
          requests: {
            current: requests.current ?? null,
            dailyLimit: requests.limit_day ?? null,
            remaining: requests.limit_day != null && requests.current != null
              ? Math.max(0, requests.limit_day - requests.current)
              : null
          },
          provider: "API-Football"
        };
        await storeCache(ctx, cache, cacheKey, result, STATUS_TTL);
      } else {
        const matches = Array.isArray(body.response) ? body.response : [];
        result = {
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
        await storeCache(ctx, cache, cacheKey, result, FIXTURES_TTL);
      }

      return out(result, 200, cors);
    } catch (error) {
      const failure = {
        ok: false,
        error: "Unable to contact football data provider",
        message: error?.message || "Unknown error"
      };
      await storeCache(ctx, cache, cacheKey, failure, ERROR_TTL);
      return out(failure, 502, cors);
    }
  }
};

async function storeCache(ctx, cache, key, data, ttl) {
  const response = new Response(JSON.stringify(data), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=" + ttl
    }
  });
  ctx.waitUntil(cache.put(key, response));
}

function out(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}
