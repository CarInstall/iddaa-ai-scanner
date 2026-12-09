(() => {
const $ = id => document.getElementById(id);
const state = { matches: [], filter: "all", analyses: new Map(), loading: new Set() };
const api = (window.SCANNER_API_URL || "").replace(/\/+$/, "");
const now = new Date();
$("matchDate").value = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

function europe(m) {
  return /^UEFA (Champions League|Europa League|Europa Conference League|Conference League|Super Cup)( Women)?$/i.test((m.league?.name || "").trim());
}
function notice(msg) { $("notice").textContent = msg; }
function timeTR(value) {
  if (!value) return "Saat bilgisi yok";
  return new Intl.DateTimeFormat("tr-TR", { timeZone: "Europe/Istanbul", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}
function render() {
  const q = $("searchInput").value.trim().toLocaleLowerCase("tr");
  const list = state.matches.filter(m =>
    (state.filter === "all" || (state.filter === "europe" ? europe(m) : !europe(m))) &&
    [m.teams?.home?.name, m.teams?.away?.name, m.league?.name, m.league?.country].join(" ").toLocaleLowerCase("tr").includes(q)
  );
  const root = $("matches");
  root.replaceChildren();
  if (!list.length) {
    const empty = document.createElement("div"); empty.className = "empty";
    const h = document.createElement("h3"); h.textContent = state.matches.length ? "Bu filtrede maç bulunamadı" : "Bu tarih için maç verisi bulunamadı";
    const p = document.createElement("p"); p.textContent = "Arama kelimesini veya kategori filtresini değiştirebilirsiniz.";
    empty.append(h, p); root.append(empty); return;
  }
  for (const m of list) {
    const id = String(m.fixture?.id);
    const card = document.createElement("article"); card.className = "match-card";
    const home = document.createElement("strong"); home.textContent = m.teams?.home?.name || "Ev sahibi";
    const away = document.createElement("strong"); away.textContent = m.teams?.away?.name || "Deplasman";
    const middle = document.createElement("span"); middle.className = "versus"; middle.textContent = timeTR(m.fixture?.date);
    const meta = document.createElement("small"); meta.textContent = [m.league?.name, m.league?.country, m.fixture?.status?.short].filter(Boolean).join(" · ");
    const actions = document.createElement("div"); actions.className = "match-actions";
    const analyze = document.createElement("button"); analyze.className = "analyze-btn";
    analyze.dataset.fixture = id;
    analyze.textContent = state.loading.has(id) ? "Analiz ediliyor…" : state.analyses.has(id) ? "Analizi göster / yenile" : "Takım formunu analiz et";
    analyze.disabled = state.loading.has(id);
    actions.append(analyze); card.append(home, middle, away, meta, actions);
    if (state.analyses.has(id)) card.append(makeAnalysis(state.analyses.get(id)));
    root.append(card);
  }
}
function makeAnalysis(data) {
  const box = document.createElement("div"); box.className = "analysis-result";
  if (!data?.ok) { box.textContent = data?.error || "Analiz alınamadı."; return box; }
  const title = document.createElement("strong"); title.textContent = "Son 10 tamamlanmış maç – takım formu · " + (data.provider || "Veri kaynağı belirtilmedi");
  const grid = document.createElement("div"); grid.className = "analysis-grid";
  for (const [label, item, teamName] of [
    ["Ev sahibi", data.home, data.fixture.home],
    ["Deplasman", data.away, data.fixture.away]
  ]) {
    const panel = document.createElement("div"); panel.className = "analysis-team";
    const h = document.createElement("b"); h.textContent = label + ": " + teamName;
    const p = document.createElement("p");
    p.textContent = "Form: " + (item.form || "Veri yok") + " · " + item.played + " maç\n" +
      "G-B-M: " + item.wins + "-" + item.draws + "-" + item.losses + " · Puan: " + item.points + "\n" +
      "Gol: " + item.goalsFor + " / Yenen: " + item.goalsAgainst + "\n" +
      "Maç başı gol: " + item.avgGoalsFor + " · Yenen: " + item.avgGoalsAgainst + "\n" +
      "KG Var: %" + item.bttsRate + " · 2.5 Üst: %" + item.over25Rate;
    panel.append(h, p); grid.append(panel);
  }
  box.append(title, grid);

  const marketTitle = document.createElement("h4");
  marketTitle.textContent = "Market olasılıkları";
  box.append(marketTitle);
  const markets = document.createElement("div");
  markets.className = "market-results";
  for (const item of (data.markets || [])) {
    const row = document.createElement("div");
    row.className = "market-result";
    const heading = document.createElement("b");
    heading.textContent = item.name;
    row.append(heading);
    if (!item.available) {
      const reason = document.createElement("small");
      reason.textContent = item.reason || "Veri yok; tahmin üretilmedi.";
      row.append(reason);
    } else {
      for (const option of item.options) {
        const line = document.createElement("p");
        line.textContent = option.label + ": %" + option.probability + " · Risk: " + option.risk;
        row.append(line);
      }
    }
    markets.append(row);
  }
  box.append(markets);
  const note = document.createElement("small"); note.textContent = data.note || "İstatistiksel tahminler kesin sonuç garantisi vermez.";
  box.append(note);
  return box;
}
async function analyze(fixtureId) {
  const id = String(fixtureId);
  if (!api || !id || state.loading.has(id)) return;
  const match = state.matches.find(m => String(m.fixture?.id) === id);
  if (!match?.teams?.home?.id || !match?.teams?.away?.id) {
    state.analyses.set(id, { ok: false, error: "Maçın takım kimlikleri bulunamadı." }); render(); return;
  }
  state.loading.add(id); render();
  try {
    const params = new URLSearchParams({
      fixture: id,
      home: String(match.teams.home.id),
      away: String(match.teams.away.id),
      homeName: match.teams.home.name || "Ev sahibi",
      awayName: match.teams.away.name || "Deplasman"
    });
    const response = await fetch(api + "/analysis?" + params.toString());
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "HTTP " + response.status);
    state.analyses.set(id, data);
  } catch (e) {
    state.analyses.set(id, { ok: false, error: "Analiz alınamadı: " + e.message });
  } finally { state.loading.delete(id); render(); }
}
async function loadMonitor() {
  const status = $("monitorStatus");
  const history = $("monitorHistory");
  if (!status || !history) return;
  status.textContent = "Arka plan kayıtları kontrol ediliyor…";
  try {
    const response = await fetch(api + "/monitor");
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "HTTP " + response.status);
    status.textContent = "Arka plan takip servisi aktif · Son fikstür: " + (data.latestFixtures ? timeTR(data.latestFixtures) : "henüz yok") + " · Son oran: " + (data.latestOdds ? timeTR(data.latestOdds) : "henüz yok");
    history.replaceChildren();
    for (const item of (data.records || []).slice(0, 12)) {
      const row = document.createElement("div"); row.className = "market-result";
      const title = document.createElement("b");
      title.textContent = item.type === "fixtures" ? "Günlük fikstür" : item.type === "odds" ? "Bahis oranları" : "Tarama hatası";
      const detail = document.createElement("small");
      detail.textContent = (item.date || "") + " · " + timeTR(item.at) + (item.count != null ? " · " + item.count + " kayıt" : "") + (item.error ? " · " + item.error : "");
      row.append(title, detail); history.append(row);
    }
  } catch (e) { status.textContent = "Arka plan geçmişi alınamadı: " + e.message; }
}
async function load() {
  if (!api) { notice("API adresi yapılandırılmadı."); $("connection-label").textContent = "API yapılandırılmadı"; return; }
  const b = $("refreshBtn"); b.disabled = true; b.textContent = "Yükleniyor…"; notice("Nesine birincil kaynağına erişim kontrolü yapılamıyor; API-Football yedek kaynağından fikstür alınıyor…");
  try {
    const r = await fetch(api + "/fixtures?date=" + encodeURIComponent($("matchDate").value));
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || "HTTP " + r.status);
    state.matches = Array.isArray(data.response) ? data.response : [];
    state.analyses.clear();
    $("matchCount").textContent = state.matches.length;
    $("leagueCount").textContent = state.matches.filter(x => !europe(x)).length;
    $("europeCount").textContent = state.matches.filter(europe).length;
    $("dataStatus").textContent = (data.results ?? state.matches.length) + " kayıt · " + (data.provider || "Yedek kaynak");
    $("connection-label").textContent = "Yedek veri bağlantısı aktif";
    notice(state.matches.length ? "Nesine bültenine Worker üzerinden bölge kısıtlaması nedeniyle erişilemiyor. Fikstür API-Football yedek kaynağından alındı. Analiz için maç kartındaki düğmeyi kullanın." : "API-Football yedek kaynağı bu tarih için maç döndürmedi.");
    render();
  } catch (e) {
    notice("Yedek kaynak da veri sağlayamadı: " + e.message + ". API_FOOTBALL_KEY secret ve API-Football hesap kotasını kontrol edin.");
    $("connection-label").textContent = /dakikalık istek|too many requests|rate limit/i.test(e.message) ? "API istek limiti dolu" : "API bağlantı hatası";
  } finally { b.disabled = false; b.textContent = "Maçları getir"; }
}
$("matches").addEventListener("click", e => {
  const button = e.target.closest(".analyze-btn");
  if (button) analyze(button.dataset.fixture);
});
$("refreshBtn").addEventListener("click", load);
$("matchDate").addEventListener("change", load);
$("searchInput").addEventListener("input", render);
document.querySelectorAll(".filter").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll(".filter").forEach(x => x.classList.toggle("active", x === b));
  state.filter = b.dataset.filter; render();
}));
if (api) { load(); loadMonitor(); }
})();