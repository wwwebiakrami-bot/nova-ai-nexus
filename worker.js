export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "Content-Type"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        service: "NOVA AI NEXUS Worker",
        market_source: "CoinGecko with CoinCap fallback",
        timestamp: new Date().toISOString()
      }, { headers });
    }
    if (url.pathname === "/api/global") {
      return proxyJson("https://api.coingecko.com/api/v3/global", headers);
    }
    if (url.pathname === "/api/markets") {
      const cg = "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=100&page=1&sparkline=false&price_change_percentage=24h%2C7d";
      try {
        const response = await fetch(cg, {
          headers: { "accept": "application/json" },
          signal: AbortSignal.timeout(10000)
        });
        if (response.ok) return new Response(await response.text(), { status: 200, headers });
      } catch (_) {}

      // Fallback source: CoinCap. It does not provide the 7-day change here,
      // so that field is intentionally null rather than fabricated.
      try {
        const response = await fetch("https://api.coincap.io/v2/assets?limit=100", {
          headers: { "accept": "application/json" },
          signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error("CoinCap HTTP " + response.status);
        const payload = await response.json();
        const normalized = (payload.data || []).map((c, i) => ({
          id: c.id,
          symbol: c.symbol,
          name: c.name,
          image: "",
          current_price: Number(c.priceUsd),
          market_cap: Number(c.marketCapUsd),
          market_cap_rank: Number(c.rank) || i + 1,
          total_volume: Number(c.volumeUsd24Hr),
          price_change_percentage_24h: Number(c.changePercent24Hr),
          price_change_percentage_7d_in_currency: null
        }));
        return Response.json(normalized, { headers });
      } catch (e) {
        return Response.json({
          error: "market_sources_unavailable",
          message: "CoinGecko and CoinCap could not be reached"
        }, { status: 502, headers });
      }
    }
    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "not_found" }, { status: 404, headers });
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("NOVA AI NEXUS assets binding is not configured.", { status: 500 });
  }
};

async function proxyJson(target, headers) {
  try {
    const response = await fetch(target, {
      headers: { "accept": "application/json" },
      signal: AbortSignal.timeout(10000)
    });
    const body = await response.text();
    return new Response(body, { status: response.status, headers });
  } catch (_) {
    return Response.json({ error: "upstream_unavailable" }, { status: 502, headers });
  }
}
