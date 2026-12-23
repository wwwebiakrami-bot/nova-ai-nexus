export default {async fetch(request,env){
 const u=new URL(request.url),h={"content-type":"application/json; charset=utf-8","access-control-allow-origin":"*","cache-control":"public, max-age=45"};
 if(u.pathname==="/api/health")return new Response(JSON.stringify({ok:true,service:"NOVA AI NEXUS"}),{headers:h});
 try{
  let target=null;
  if(u.pathname==="/api/global")target="https://api.coingecko.com/api/v3/global";
  else if(u.pathname==="/api/markets")target="https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&sparkline=false&price_change_percentage=1h%2C24h%2C7d";
  else if(u.pathname.startsWith("/api/history/")){let id=decodeURIComponent(u.pathname.slice(13));if(!/^[a-z0-9-]{1,80}$/i.test(id))return new Response('{"error":"invalid id"}',{status:400,headers:h});target="https://api.coingecko.com/api/v3/coins/"+encodeURIComponent(id)+"/market_chart?vs_currency=usd&days=7&interval=hourly"}
  if(target){let r=await fetch(target,{headers:{"accept":"application/json","user-agent":"NOVA-AI-NEXUS/1.0"}});return new Response(await r.text(),{status:r.status,headers:h})}
 }catch(e){return new Response(JSON.stringify({error:"upstream unavailable",detail:String(e)}),{status:502,headers:h})}
 if(env.ASSETS)return env.ASSETS.fetch(request);return new Response("Not found",{status:404})
}};