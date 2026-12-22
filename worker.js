export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "no-store"
    };
    if (request.method === "OPTIONS") return new Response(null, {headers});
    if (url.pathname === "/api/health") {
      return new Response(JSON.stringify({ok:true, service:"NOVA AI NEXUS", timestamp:new Date().toISOString()}), {headers});
    }
    if (url.pathname === "/api/global") {
      try {
        const r = await fetch("https://api.coingecko.com/api/v3/global", {headers:{"accept":"application/json"}});
        return new Response(await r.text(), {status:r.status, headers});
      } catch (e) {
        return new Response(JSON.stringify({error:"Market data provider unavailable"}), {status:502, headers});
      }
    }
    if (url.pathname === "/api/markets") {
      try {
        const r = await fetch("https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=50&page=1&sparkline=false&price_change_percentage=24h", {headers:{"accept":"application/json"}});
        if (r.ok) return new Response(await r.text(), {headers});
      } catch (e) {}
      try {
        const r = await fetch("https://api.coincap.io/v2/assets?limit=50", {headers:{"accept":"application/json"}});
        if (!r.ok) throw new Error("fallback failed");
        const j = await r.json();
        const data = (j.data||[]).map(x=>({rank:Number(x.rank),name:x.name,symbol:x.symbol,price_usd:Number(x.priceUsd),market_cap_usd:Number(x.marketCapUsd),change_24h:Number(x.changePercent24Hr)}));
        return new Response(JSON.stringify(data), {headers});
      } catch (e) {
        return new Response(JSON.stringify({error:"Market providers unavailable"}), {status:502, headers});
      }
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", {status:404});
  }
};