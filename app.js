(() => {
const $=id=>document.getElementById(id);
const state={matches:[],filter:"all"};
const api=(window.SCANNER_API_URL||"").replace(/\/+$/,"");
const now=new Date();$("matchDate").value=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
function europe(m){const n=(m.league?.name||"").trim().toLowerCase();return /^uefa (champions league|europa league|conference league|super cup)( women)?$/.test(n);}
function notice(msg){$("notice").textContent=msg;}
function render(){
 const q=$("searchInput").value.trim().toLocaleLowerCase("tr");
 const list=state.matches.filter(m=>(state.filter==="all"||(state.filter==="europe"?europe(m):!europe(m)))&&[m.teams?.home?.name,m.teams?.away?.name,m.league?.name,m.league?.country].join(" ").toLocaleLowerCase("tr").includes(q));
 const root=$("matches");root.replaceChildren();
 if(!list.length){const empty=document.createElement("div");empty.className="empty";const h=document.createElement("h3");h.textContent=state.matches.length?"Bu filtrede maç bulunamadı":"Bu tarih için maç verisi bulunamadı";const p=document.createElement("p");p.textContent="Arama kelimesini veya kategori filtresini değiştirebilirsiniz.";empty.append(h,p);root.append(empty);return;}
 for(const m of list){const card=document.createElement("article");card.className="match-card";const home=document.createElement("strong");home.textContent=m.teams?.home?.name||"Ev sahibi";const away=document.createElement("strong");away.textContent=m.teams?.away?.name||"Deplasman";const middle=document.createElement("span");middle.className="versus";middle.textContent=m.fixture?.date?new Date(m.fixture.date).toLocaleTimeString("tr-TR",{hour:"2-digit",minute:"2-digit"}):"Saat bilgisi yok";const meta=document.createElement("small");meta.textContent=[m.league?.name,m.league?.country,m.fixture?.status?.short].filter(Boolean).join(" · ");card.append(home,middle,away,meta);root.append(card);}
}
async function load(){
 if(!api){notice("API adresi henüz tanımlanmadı. Worker yayınlandıktan sonra config.js dosyasına adresi ekleyin.");$("connection-label").textContent="API yapılandırılmadı";return;}
 const b=$("refreshBtn");b.disabled=true;b.textContent="Yükleniyor…";notice("Gerçek fikstür verisi alınıyor…");
 try{const r=await fetch(api+"/fixtures?date="+encodeURIComponent($("matchDate").value));const data=await r.json();if(!r.ok)throw new Error(data.error||"HTTP "+r.status);state.matches=Array.isArray(data.response)?data.response:[];$("matchCount").textContent=state.matches.length;$("leagueCount").textContent=state.matches.filter(x=>!europe(x)).length;$("europeCount").textContent=state.matches.filter(europe).length;$("dataStatus").textContent=(data.results??state.matches.length)+" kayıt · API-Football";$("connection-label").textContent="Veri bağlantısı aktif";notice(state.matches.length?"Gerçek fikstür alındı. Tahmin modeli henüz etkin değil.":"Kaynak bu tarih için maç döndürmedi.");render();}
 catch(e){notice("Veri alınamadı: "+e.message);$("connection-label").textContent="Bağlantı hatası";}
 finally{b.disabled=false;b.textContent="Maçları getir";}
}
$("refreshBtn").addEventListener("click",load);$("matchDate").addEventListener("change",load);$("searchInput").addEventListener("input",render);
document.querySelectorAll(".filter").forEach(b=>b.addEventListener("click",()=>{document.querySelectorAll(".filter").forEach(x=>x.classList.toggle("active",x===b));state.filter=b.dataset.filter;render();}));
if(api)load();
})();