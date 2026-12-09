const API = "https://v3.football.api-sports.io";
const FIXTURES_TTL = 300;
const TEAM_TTL = 86400;
const ANALYSIS_TTL = 21600;
const ERROR_TTL = 15;
const inFlight = new Map();

export default {
  async scheduled(controller, env, ctx) {
    // API-Football otomatik taraması varsayılan olarak kapalıdır. Nesine birincil kaynak
    // olarak doğrulanana kadar cron istekleri kota tüketmesin. Gerekirse secret/var ile açılır.
    if (env.ENABLE_API_FOOTBALL_CRON !== "true" || !env.API_FOOTBALL_KEY || !env.SCANNER_STORE) return;
    const now = new Date(controller.scheduledTime || Date.now());
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    const store = env.SCANNER_STORE.get(env.SCANNER_STORE.idFromName('global'));
    const save = record => store.fetch('https://scanner-store/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record) });
    const headers = { 'x-apisports-key': env.API_FOOTBALL_KEY };
    if (controller.cron === '0 5 * * *') {
      try {
        const r = await fetch(API + '/fixtures?date=' + date + '&timezone=Europe/Istanbul', { headers });
        const body = await r.json();
        if (!r.ok || (body.errors && Object.keys(body.errors).length)) throw new Error(JSON.stringify(body.errors || body));
        await save({ type: 'fixtures', date, at: now.toISOString(), count: body.results || (body.response || []).length, data: body.response || [] });
      } catch (e) { await save({ type: 'error', source: 'fixtures', date, at: now.toISOString(), error: String(e.message || e) }); }
    }
    if (controller.cron === '0 */3 * * *') {
      try {
        const r = await fetch(API + '/odds?date=' + date + '&page=1', { headers });
        const body = await r.json();
        if (!r.ok || (body.errors && Object.keys(body.errors).length)) throw new Error(JSON.stringify(body.errors || body));
        await save({ type: 'odds', date, at: now.toISOString(), count: body.results || (body.response || []).length, page: 1, data: body.response || [] });
      } catch (e) { await save({ type: 'error', source: 'odds', date, at: now.toISOString(), error: String(e.message || e) }); }
    }
  },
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

    if (url.pathname === "/nesine/probe") {
      const source = url.searchParams.get("source") || "stats";
      const matchId = url.searchParams.get("match") || "2869591";
      if (!["stats", "bulletin"].includes(source)) return out({ ok: false, error: "source stats veya bulletin olmalı" }, 400, cors);
      if (source === "stats" && !/^\d+$/.test(matchId)) return out({ ok: false, error: "match sayısal olmalı" }, 400, cors);
      try {
        const pageUrl = source === "bulletin" ? "https://www.nesine.com/" : "https://istatistik.nesine.com/p1/" + matchId;
        const response = await fetch(pageUrl, { headers: { "User-Agent": "Mozilla/5.0", "Accept": "text/html" } });
        const html = await response.text();
        const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map(x => x[1]);
        // Sayfanın kendisinin yüklediği herkese açık JS dosyalarını sınırlı şekilde inceleriz.
        const scriptInsights = [];
        const isBulletin = source === "bulletin";
        const relevantScripts = scripts.filter(src => {
          if (isBulletin) {
            return /react-app-loader|NesineAllJS|BetListAll|CCAll|CSAll/i.test(src);
          }
          return /h2hfootball|broadageCore/i.test(src);
        }).slice(0, isBulletin ? 5 : 2);

        for (const src of relevantScripts) {
          try {
            const absolute = new URL(src, pageUrl);
            if (absolute.hostname !== "cdnsc.nesine.com") continue;

            const jsResponse = await fetch(absolute.toString(), {
              headers: {
                "User-Agent": "Mozilla/5.0",
                "Accept": "application/javascript,*/*"
              }
            });
            const js = (await jsResponse.text()).slice(0, 900000);

            // Basit desenler kullanılır; karmaşık kaçışlı regex Cloudflare editöründe hata çıkarabiliyor.
            const foundUrls = js.match(/https:\/\/[^\s"'<>]+/g) || [];
            const urls = [...new Set(foundUrls)].slice(0, 40);

            const quotedPaths = js.match(/["']\/[^"']{1,180}["']/g) || [];
            const paths = [...new Set(
              quotedPaths
                .map(value => value.slice(1, -1))
                .filter(value => /api|ajax|data|bulletin|bulten|match|fixture|event|odds|coupon|bet|statistic|h2h|standing|team/i.test(value))
            )].slice(0, 60);

            const keywordSnippets = [];
            const keywords = ["fetch(", "$.ajax", "$.get", "axios", "XMLHttpRequest", "bulten", "bulletin", "odds", "matchId", "api/"];
            for (const keyword of keywords) {
              const at = js.toLowerCase().indexOf(keyword.toLowerCase());
              if (at >= 0) {
                keywordSnippets.push({
                  keyword,
                  snippet: js.slice(Math.max(0, at - 180), Math.min(js.length, at + 420))
                });
              }
            }

            scriptInsights.push({
              file: absolute.pathname.split("/").pop(),
              httpStatus: jsResponse.status,
              bytesInspected: js.length,
              urls,
              paths,
              keywordSnippets
            });
          } catch (e) {
            scriptInsights.push({ file: src, error: String(e.message || e) });
          }
        }
        const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "";
        const sections = ["Puan Durumu", "Aralarındaki Son Karşılaşmalar", "Son 6 Maç Formu", "Sezonsal Takım İstatistikleri", "Maçlara Göre İddaa İstatistikleri", "Sakat & Cezalı Listesi"];
        const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ").trim();
        const oddsPattern = /(?:Maç Sonucu|MS 1|MS X|MS 2|2,5 Alt|2,5 Üst)/i;
        return out({ ok: response.ok, source: source === "bulletin" ? "Nesine maç bülteni" : "Nesine İstatistik", url: pageUrl, httpStatus: response.status, contentType: response.headers.get("content-type"), htmlBytes: html.length, title: title.replace(/<[^>]+>/g, "").trim(), visibleSections: sections.filter(x => html.includes(x)), scriptUrls: scripts, scriptInsights, hasEmbeddedJson: /__NEXT_DATA__|application\/ld\+json|__INITIAL_STATE__/.test(html), bulletinTextHasOdds: source === "bulletin" ? oddsPattern.test(text) : null, textPreview: text.slice(0, 1200), note: "Bu kontrol yalnızca herkese açık HTML yanıtını inceler; dinamik veri çağrısı veya oran akışı doğrulanmış sayılmaz." }, response.ok ? 200 : 502, cors);
      } catch (error) {
        return out({ ok: false, source: "Nesine", error: error.message || "Nesine sayfasına erişilemedi" }, 502, cors);
      }
    }
    if (url.pathname === "/monitor") {
      if (!env.SCANNER_STORE) return out({ ok: false, error: "Arka plan kayıt deposu yapılandırılmadı" }, 503, cors);
      const store = env.SCANNER_STORE.get(env.SCANNER_STORE.idFromName("global"));
      const response = await store.fetch("https://scanner-store/history");
      return new Response(response.body, { status: response.status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
    }
    const route = url.pathname;
    if (!["/fixtures", "/analysis", "/status"].includes(route)) {
      return out({ ok: false, error: "Not found" }, 404, cors);
    }
    if (!env.API_FOOTBALL_KEY) {
      return out({ ok: false, error: "API_FOOTBALL_KEY secret is not configured" }, 503, cors);
    }

    const date = url.searchParams.get("date");
    const fixture = url.searchParams.get("fixture");
    const homeId = url.searchParams.get("home");
    const awayId = url.searchParams.get("away");

    if (route === "/fixtures" && (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      return out({ ok: false, error: "date parametresi YYYY-MM-DD olmalı" }, 400, cors);
    }
    if (route === "/analysis" &&
        (!/^\d+$/.test(fixture || "") || !/^\d+$/.test(homeId || "") || !/^\d+$/.test(awayId || ""))) {
      return out({ ok: false, error: "fixture, home ve away sayısal ID bilgileri gerekli" }, 400, cors);
    }

    const cache = caches.default;
    const cacheUrl = route === "/fixtures"
      ? "https://iddaa-ai-cache.local/fixtures/" + date
      : route === "/analysis"
        ? "https://iddaa-ai-cache.local/analysis/" + fixture + "/" + homeId + "/" + awayId
        : "https://iddaa-ai-cache.local/status";
    const cacheKey = new Request(cacheUrl);

    const cached = await cache.match(cacheKey);
    if (cached) {
      const value = await cached.json();
      return out({ ...value, cached: true }, value.responseStatus || 200, cors);
    }

    const providerFetch = async path => {
      const response = await fetch(API + path, {
        headers: { "x-apisports-key": env.API_FOOTBALL_KEY }
      });
      let body;
      try { body = await response.json(); }
      catch { throw providerError("API-Football geçersiz yanıt döndürdü.", 502, {}); }

      const errors = body.errors && Object.keys(body.errors).length;
      if (!response.ok || errors) {
        const details = body.errors || {};
        const message = JSON.stringify(details);
        const limited = response.status === 429 ||
          /too many requests|rate.?limit|requests per minute/i.test(message);
        throw providerError(
          limited ? "API-Football dakikalık istek kotası dolu." : "API-Football isteği reddetti.",
          limited ? 429 : 502,
          details
        );
      }
      return body;
    };

    try {
      let result;

      if (route === "/fixtures") {
        const body = await providerFetch("/fixtures?date=" + encodeURIComponent(date));
        const matches = Array.isArray(body.response) ? body.response : [];
        result = {
          ok: true,
          date,
          results: Number(body.results ?? matches.length),
          response: matches,
          provider: "API-Football"
        };
        await putCache(cache, cacheKey, result, FIXTURES_TTL);

      } else if (route === "/status") {
        const body = await providerFetch("/status");
        result = {
          ok: true,
          account: body.response?.account || {},
          subscription: body.response?.subscription || {},
          requests: body.response?.requests || {},
          provider: "API-Football"
        };
        await putCache(cache, cacheKey, result, 60);

      } else {
        // Takım başına yalnızca ilk sorguda API çağrılır; sonuç 24 saat saklanır.
        const homeRecent = await getTeamRecent(cache, homeId, providerFetch);
        const awayRecent = await getTeamRecent(cache, awayId, providerFetch);

        const home = summarize(homeRecent, Number(homeId));
        const away = summarize(awayRecent, Number(awayId));
        const markets = buildMarkets(home, away);

        result = {
          ok: true,
          fixture: {
            id: fixture,
            home: url.searchParams.get("homeName") || "Ev sahibi",
            away: url.searchParams.get("awayName") || "Deplasman"
          },
          sampleSize: { home: home.played, away: away.played },
          home,
          away,
          markets,
          note: "Olasılıklar son 10 tamamlanmış maçın gol verilerinden oluşturulan basit istatistiksel tahminlerdir; kesin sonuç veya bahis tavsiyesi değildir.",
          provider: "API-Football"
        };
        await putCache(cache, cacheKey, result, ANALYSIS_TTL);
      }

      return out(result, 200, cors);

    } catch (error) {
      // TypeScript editöründe Error nesnesinin özel alanları için güvenli tip.
      /** @type {any} */
      const apiError = error;
      const status = Number(apiError && apiError.status) || 502;
      const failure = {
        ok: false,
        error: apiError.message || "Veri sağlayıcısına ulaşılamadı.",
        providerErrors: apiError.details || {},
        responseStatus: status
      };
      // Kota hatasını önbelleğe alma; bekleme süresi dolunca yeniden denenebilsin.
      if (status !== 429) await putCache(cache, cacheKey, failure, ERROR_TTL);
      return out(failure, status, {
        ...cors,
        ...(status === 429 ? { "Retry-After": "60" } : {})
      });
    }
  }
};

function providerError(message, status, details) {
  return Object.assign(new Error(message), { status, details });
}

async function getTeamRecent(cache, teamId, providerFetch) {
  const key = new Request("https://iddaa-ai-cache.local/team/" + teamId + "/last10");
  const cached = await cache.match(key);
  if (cached) return (await cached.json()).fixtures || [];

  // Aynı Worker örneğinde aynı takım için eşzamanlı tekrar sorguyu önle.
  if (inFlight.has(teamId)) return inFlight.get(teamId);

  const task = (async () => {
    const body = await providerFetch("/fixtures?team=" + encodeURIComponent(teamId) + "&last=10");
    const fixtures = (body.response || [])
      .filter(x => ["FT", "AET", "PEN"].includes(x.fixture?.status?.short))
      .sort((a, b) => new Date(b.fixture.date).getTime() - new Date(a.fixture.date).getTime())
      .slice(0, 10);
    await putCache(cache, key, { fixtures }, TEAM_TTL);
    return fixtures;
  })();

  inFlight.set(teamId, task);
  try { return await task; }
  finally { inFlight.delete(teamId); }
}

function summarize(fixtures, teamId) {
  const rows = fixtures.map(x => {
    const homeSide = x.teams?.home?.id === teamId;
    const scored = Number(homeSide ? x.goals?.home : x.goals?.away);
    const conceded = Number(homeSide ? x.goals?.away : x.goals?.home);
    const htHome = x.score?.halftime?.home;
    const htAway = x.score?.halftime?.away;
    const htScored = Number(homeSide ? htHome : htAway);
    const htConceded = Number(homeSide ? htAway : htHome);
    return {
      scored, conceded,
      htTotal: Number.isFinite(htScored) && Number.isFinite(htConceded)
        ? htScored + htConceded : null,
      result: scored > conceded ? "W" : scored < conceded ? "L" : "D"
    };
  }).filter(x => Number.isFinite(x.scored) && Number.isFinite(x.conceded));

  const n = rows.length;
  const sum = k => rows.reduce((s, x) => s + x[k], 0);
  const wins = rows.filter(x => x.result === "W").length;
  const draws = rows.filter(x => x.result === "D").length;
  const losses = rows.filter(x => x.result === "L").length;
  const btts = rows.filter(x => x.scored > 0 && x.conceded > 0).length;
  const over15 = rows.filter(x => x.scored + x.conceded >= 2).length;
  const over25 = rows.filter(x => x.scored + x.conceded >= 3).length;
  const sixPlus = rows.filter(x => x.scored + x.conceded >= 6).length;
  const htRows = rows.filter(x => x.htTotal !== null);
  const htOver05 = htRows.filter(x => x.htTotal >= 1).length;
  const htOver15 = htRows.filter(x => x.htTotal >= 2).length;

  return {
    played: n,
    form: rows.map(x => x.result).join(""),
    wins, draws, losses, points: wins * 3 + draws,
    goalsFor: sum("scored"),
    goalsAgainst: sum("conceded"),
    avgGoalsFor: n ? round(sum("scored") / n) : null,
    avgGoalsAgainst: n ? round(sum("conceded") / n) : null,
    bttsRate: n ? pct(btts, n) : null,
    over15Rate: n ? pct(over15, n) : null,
    over25Rate: n ? pct(over25, n) : null,
    sixPlusRate: n ? pct(sixPlus, n) : null,
    halftime: {
      sample: htRows.length,
      over05Rate: htRows.length ? pct(htOver05, htRows.length) : null,
      over15Rate: htRows.length ? pct(htOver15, htRows.length) : null
    }
  };
}

function buildMarkets(home, away) {
  const hGF = home.avgGoalsFor;
  const hGA = home.avgGoalsAgainst;
  const aGF = away.avgGoalsFor;
  const aGA = away.avgGoalsAgainst;

  if ([hGF, hGA, aGF, aGA].some(x => x === null) ||
      home.played < 3 || away.played < 3) {
    return [
      unavailable("MS 1-X-2", "Yeterli takım maçı verisi yok"),
      unavailable("2.5 Alt / Üst", "Yeterli takım maçı verisi yok"),
      unavailable("KG Var / Yok", "Yeterli takım maçı verisi yok"),
      unavailable("İlk yarı", "İlk yarı verisi yetersiz"),
      unavailable("Korner", "Korner istatistiği henüz alınmadı"),
      unavailable("1.5 Alt / Üst", "Yeterli takım maçı verisi yok"),
      unavailable("6+ gol", "Yeterli takım maçı verisi yok")
    ];
  }

  const lambdaHome = clamp((hGF + aGA) / 2, 0.15, 4.5);
  const lambdaAway = clamp((aGF + hGA) / 2, 0.15, 4.5);
  const total = lambdaHome + lambdaAway;
  const grid = scoreGrid(lambdaHome, lambdaAway);
  const homeWin = grid.filter(x => x.h > x.a).reduce((s, x) => s + x.p, 0);
  const draw = grid.filter(x => x.h === x.a).reduce((s, x) => s + x.p, 0);
  const awayWin = Math.max(0, 1 - homeWin - draw);
  const over15 = 1 - poisson(1, total);
  const over25 = 1 - poisson(2, total);
  const sixPlus = 1 - poisson(5, total);
  const btts = (1 - Math.exp(-lambdaHome)) * (1 - Math.exp(-lambdaAway));

  const htSamples = [home.halftime.sample, away.halftime.sample];
  const ht05 = htSamples.every(x => x >= 3)
    ? (home.halftime.over05Rate + away.halftime.over05Rate) / 200 : null;
  const ht15 = htSamples.every(x => x >= 3)
    ? (home.halftime.over15Rate + away.halftime.over15Rate) / 200 : null;

  return [
    market("MS 1-X-2", [
      ["1", homeWin], ["X", draw], ["2", awayWin]
    ]),
    market("2.5 Alt / Üst", [["Alt 2.5", 1 - over25], ["Üst 2.5", over25]]),
    market("KG Var / Yok", [["Var", btts], ["Yok", 1 - btts]]),
    ht05 === null
      ? unavailable("İlk yarı", "İlk yarı skor örneği yetersiz")
      : market("İlk yarı", [["İY 0.5 Üst", ht05], ["İY 1.5 Üst", ht15]]),
    unavailable("Korner", "Gerçek korner verisi için ayrı maç istatistikleri API isteği gerekir; şu an tahmin üretilmiyor"),
    market("1.5 Alt / Üst", [["Alt 1.5", 1 - over15], ["Üst 1.5", over15]]),
    market("6+ gol", [["6+ gol", sixPlus], ["5 veya altı", 1 - sixPlus]])
  ];
}

function market(name, outcomes) {
  const options = outcomes.map(([label, p]) => ({
    label, probability: Math.round(clamp(p, 0, 1) * 100),
    risk: p >= 0.75 ? "Daha düşük" : p >= 0.60 ? "Orta" : "Yüksek"
  }));
  return { name, available: true, options };
}
function unavailable(name, reason) {
  return { name, available: false, reason };
}
function scoreGrid(lh, la) {
  const h = poissonArray(lh, 10);
  const a = poissonArray(la, 10);
  const out = [];
  for (let i = 0; i < h.length; i++) {
    for (let j = 0; j < a.length; j++) out.push({ h: i, a: j, p: h[i] * a[j] });
  }
  return out;
}
function poissonArray(lambda, max) {
  const values = [Math.exp(-lambda)];
  for (let i = 1; i <= max; i++) values[i] = values[i - 1] * lambda / i;
  return values;
}
function poisson(k, lambda) {
  let sum = 0;
  const arr = poissonArray(lambda, k);
  for (let i = 0; i <= k; i++) sum += arr[i];
  return sum;
}
function pct(a, b) { return Math.round(a / b * 100); }
function round(x) { return Math.round(x * 100) / 100; }
function clamp(x, min, max) { return Math.max(min, Math.min(max, x)); }

async function putCache(cache, key, data, ttl) {
  await cache.put(key, new Response(JSON.stringify(data), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=" + ttl
    }
  }));
}
function out(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...headers,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

export class ScannerStore {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/save" && request.method === "POST") {
      const item = await request.json();
      const rows = (await this.state.storage.get("history")) || [];
      rows.push({ type: item.type, source: item.source || null, date: item.date, at: item.at, count: item.count ?? null, page: item.page ?? null, error: item.error || null, data: Array.isArray(item.data) ? item.data : [] });
      await this.state.storage.put("history", rows.slice(-100));
      return Response.json({ ok: true, saved: true });
    }
    if (url.pathname === "/history") {
      const rows = (await this.state.storage.get("history")) || [];
      const records = rows.map(({ data, ...meta }) => meta).reverse();
      return Response.json({ ok: true, backgroundMonitoring: true, records, latestFixtures: rows.filter(x => x.type === "fixtures").slice(-1)[0]?.at || null, latestOdds: rows.filter(x => x.type === "odds").slice(-1)[0]?.at || null });
    }
    return new Response("Not found", { status: 404 });
  }
}
