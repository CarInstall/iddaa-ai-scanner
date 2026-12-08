const API="https://v3.football.api-sports.io";
const EUROPE=["UEFA Champions League","UEFA Europa League","UEFA Europa Conference League","UEFA Super Cup"];
export default { async fetch(request,env) {
 const url=new URL(request.url), origin=request.headers.get("Origin")||"*";
 const cors={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"GET, OPTIONS","Access-Control-Allow-Headers":"Content-Type","Vary":"Origin"};
 if(request.method==="OPTIONS")return new Response(null,{headers:cors});
 if(request.method!=="GET")return out({error:"Method not allowed"},405,cors);
 if(url.pathname==="/health")return out({ok:true,service:"iddaa-ai-scanner-api",apiKeyConfigured:Boolean(env.API_FOOTBALL_KEY)},200,cors);
 if(url.pathname!=="/fixtures")return out({error:"Not found"},404,cors);
 if(!env.API_FOOTBALL_KEY)return out({error:"API_FOOTBALL_KEY secret is not configured"},503,cors);
 const date=url.searchParams.get("date");
 if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date))return out({error:"date parameter must be YYYY-MM-DD"},400,cors);
 try {
  const upstream=await fetch(API+"/fixtures?date="+encodeURIComponent(date),{headers:{"x-apisports-key":env.API_FOOTBALL_KEY}});
  const body=await upstream.json();
  if(!upstream.ok)return out({error:"Football data provider error",providerStatus:upstream.status,details:body.errors||null},upstream.status,cors);
  const matches=Array.isArray(body.response)?body.response:[];
  return out({date,results:Number(body.results??matches.length),response:matches,categories:{europe:EUROPE,detectedEuropeCount:matches.filter(m=>EUROPE.includes(m.league?.name)).length},provider:"API-Football"},200,cors);
 } catch(e){return out({error:"Unable to contact football data provider",message:e.message},502,cors);}
}};
function out(data,status,headers){return new Response(JSON.stringify(data),{status,headers:{...headers,"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});}