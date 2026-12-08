const API = "https://v3.football.api-sports.io";
const EUROPE_RE = /^uefa (champions league|europa league|europa conference league|conference league|super cup)( women)?$/i;
const FIXTURES_TTL = 300;
const STATUS_TTL = 60;
const ANALYSIS_TTL = 21600;
const ERROR_TTL = 60;
const TEAM_TTL = 86400;

export default {
  async fetch(request, env) {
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
      return out({ ok: true, service: "iddaa-ai-scanner-api", apiKeyConfigured: Boolean(env.API_FOOTBALL_KEY) }, 200, cors);
    }
    const route = url.pathname;
    if (!["/status", "/fixtures", "/analysis"].includes(route)) return out({ ok: false, error: "Not found" }, 404, cors);
    if (!env.API_FOOTBALL_KEY) return out({ ok: false, error: "API_FOOTBALL_KEY secret is not configured" }, 503, cors);

    const isStatus = route === "/status";
    const date = url.searchParams.get("date");
    const fixtureId = url.searchParams.get("fixture");
    if (route === "/fixtures" && (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      return out({ ok: false, error: "date parameter must be YYYY-MM-DD" }, 400, cors);
    }
    if (route === "/analysis" && (!fixtureId || !/^\d+$/.test(fixtureId))) {
      return out({ ok: false, error: "fixture parameter must be a numeric fixture ID" }, 400, cors);
    }

    const cacheUrl = isStatus
      ? "https://iddaa-ai-scanner-cache.local/status"
      : route === "/fixtures"
        ? "https://iddaa-ai-scanner-cache.local/fixtures?date=" + encodeURIComponent(date)
        : "https://iddaa-ai-scanner-cache.local/analysis?fixture=" + encodeURIComponent(fixtureId);
    const cacheKey = new Request(cacheUrl);
    const cache = caches.default;
    const cached = await cache.match(cacheKey);
    if (cached) {
      const data = await cached.json();
      return out({ ...data, cached: true }, data.responseStatus || 200, cors);
    }

    const providerFetch = async (path) => {
      const response = await fetch(API + path, {
        headers: { "x-apisports-key": env.API_FOOTBALL_KEY }
      });
      const body = await response.json();
      const errors = body.errors && Object.keys(body.errors).length > 0;
      if (!response.ok || errors) {
        const rateLimited = response.status === 429 ||
          Boolean(body.errors?.rateLimit) ||
          /too many requests|rate limit/i.test(JSON.stringify(body.errors || {}));
        const error = new Error(rateLimited
          ? "API-Football dakikalık istek sınırı dolu. Bir dakika bekleyin."
          : "API-Football veri sağlayıcısı hata döndürdü.");
        error.status = rateLimited ? 429 : 502;
        error.details = body.errors || {};
        throw error;
      }
      return body;
    };

    try {
      let result;
      if (isStatus) {
        const body = await providerFetch("/status");
        const account = body.response?.account || {};
        const subscription = body.response?.subscription || {};
        const requests = body.response?.requests || {};
        result = {
          ok: true,
          account: { name: account.firstname || null },
          subscription: { plan: subscription.plan || null, active: subscription.active ?? null, end: subscription.end || null },
          requests: {
            current: requests.current ?? null,
            dailyLimit: requests.limit_day ?? null,
            remaining: requests.limit_day != null && requests.current != null ? Math.max(0, requests.limit_day - requests.current) : null
          },
          provider: "API-Football"
        };
        await storeCache(cache, cacheKey, result, STATUS_TTL);
      } else if (route === "/fixtures") {
        const body = await providerFetch("/fixtures?date=" + encodeURIComponent(date));
        const matches = Array.isArray(body.response) ? body.response : [];
        result = {
          ok: true, date, results: Number(body.results ?? matches.length), response: matches,
          categories: { detectedEuropeCount: matches.filter(m => EUROPE_RE.test(m.league?.name || "")).length },
          provider: "API-Football"
        };
        await storeCache(cache, cacheKey, result, FIXTURES_TTL);
      } else {
        // Takım kimlikleri fikstür cevabından gelir; analiz için ek fixture isteği yapılmaz.
        const homeId = url.searchParams.get("home");
        const awayId = url.searchParams.get("away");
        const homeName = url.searchParams.get("homeName") || "Ev sahibi";
        const awayName = url.searchParams.get("awayName") || "Deplasman";
        if (!homeId || !awayId || !/^\\d+$/.test(homeId) || !/^\\d+$/.test(awayId)) {
          return out({ ok: false, error: "home ve away takım ID bilgileri gerekli" }, 400, cors);
        }
        const [homeRecent, awayRecent] = await Promise.all([
          getTeamRecent(cache, homeId, providerFetch),
          getTeamRecent(cache, awayId, providerFetch)
        ]);
        result = {
          ok: true,
          fixture: { id: fixtureId, home: homeName, away: awayName },
          sampleSize: { home: homeRecent.length, away: awayRecent.length },
          home: summarize(homeRecent, Number(homeId)),
          away: summarize(awayRecent, Number(awayId)),
          note: "Takımların son 10 tamamlanmış maçı. Takım verileri 24 saat önbellekte tutulur; istatistiksel özet kesin bahis önerisi değildir.",
          provider: "API-Football"
        };
        await storeCache(cache, cacheKey, result, ANALYSIS_TTL);
      }
      return out(result, 200, cors);
    } catch (error) {
      const status = error.status || 502;
      const failure = {
        ok: false,
        error: error.message || "Unable to contact football data provider",
        providerErrors: error.details || {},
        responseStatus: status
      };
      await storeCache(cache, cacheKey, failure, ERROR_TTL);
      return out(failure, status, { ...cors, ...(status === 429 ? { "Retry-After": "60" } : {}) });
    }
  }
};


async function getTeamRecent(cache, teamId, providerFetch) {
  const key = new Request("https://iddaa-ai-scanner-cache.local/team/" + teamId + "?last=10");
  const hit = await cache.match(key);
  if (hit) {
    const data = await hit.json();
    return data.fixtures || [];
  }
  const body = await providerFetch("/fixtures?team=" + encodeURIComponent(teamId) + "&last=10");
  const fixtures = finished(body.response || []);
  await storeCache(cache, key, { fixtures }, TEAM_TTL);
  return fixtures;
}
\nfunction finished(fixtures) {
  return fixtures.filter(x => ["FT", "AET", "PEN"].includes(x.fixture?.status?.short))
    .sort((a, b) => new Date(b.fixture.date) - new Date(a.fixture.date))
    .slice(0, 10);
}
function summarize(fixtures, teamId) {
  const rows = fixtures.map(x => {
    const isHome = x.teams?.home?.id === teamId;
    const scored = Number(isHome ? x.goals?.home : x.goals?.away);
    const conceded = Number(isHome ? x.goals?.away : x.goals?.home);
    const valid = Number.isFinite(scored) && Number.isFinite(conceded);
    return { scored, conceded, valid, result: scored > conceded ? "W" : scored < conceded ? "L" : "D" };
  }).filter(x => x.valid);
  const count = rows.length;
  const sum = key => rows.reduce((a, x) => a + x[key], 0);
  const wins = rows.filter(x => x.result === "W").length;
  const draws = rows.filter(x => x.result === "D").length;
  const losses = rows.filter(x => x.result === "L").length;
  const btts = rows.filter(x => x.scored > 0 && x.conceded > 0).length;
  const over25 = rows.filter(x => x.scored + x.conceded > 2).length;
  const last5 = rows.slice(0, 5);
  const last5Wins = last5.filter(x => x.result === "W").length;
  const last5Draws = last5.filter(x => x.result === "D").length;
  const last5Losses = last5.filter(x => x.result === "L").length;
  return {
    played: count, form: rows.map(x => x.result).join(""),
    wins, draws, losses, points: wins * 3 + draws,
    goalsFor: sum("scored"), goalsAgainst: sum("conceded"),
    avgGoalsFor: count ? round(sum("scored") / count) : null,
    avgGoalsAgainst: count ? round(sum("conceded") / count) : null,
    bttsCount: btts, bttsRate: count ? round(btts / count * 100) : null,
    over25Count: over25, over25Rate: count ? round(over25 / count * 100) : null,
    last5: {
      played: last5.length, form: last5.map(x => x.result).join(""),
      wins: last5Wins, draws: last5Draws, losses: last5Losses,
      points: last5Wins * 3 + last5Draws
    }
  };
}
function round(n) { return Math.round(n * 100) / 100; }
async function storeCache(cache, key, data, ttl) {
  await cache.put(key, new Response(JSON.stringify(data), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=" + ttl }
  }));
}
function out(data, status, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
