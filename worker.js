const API = "https://api.coinpaprika.com/v1";
const FRESH = { global: 180, markets: 180, history: 1800 };
const STALE = { global: 21600, markets: 21600, history: 172800 };
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store", ...cors, ...headers
  }});
}
function cacheKey(request, path) {
  const u = new URL(request.url);
  u.pathname = "/__nova_cache" + path;
  u.search = "";
  return new Request(u.toString());
}
async function cachedFetch(request, path, url, kind, transform = x => x) {
  const cache = caches.default;
  const key = cacheKey(request, path);
  const cached = await cache.match(key);
  const age = cached
    ? Math.max(0, Math.floor((Date.now() - Number(cached.headers.get("x-nova-stored-at") || 0)) / 1000))
    : Infinity;

  if (cached && age <= FRESH[kind]) {
    const h = new Headers(cached.headers);
    h.set("x-nova-cache", "HIT");
    h.set("x-nova-age", String(age));
    return new Response(cached.body, { status: 200, headers: h });
  }

  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const upstream = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(18000)
      });
      if (!upstream.ok) {
        const detail = (await upstream.text()).slice(0, 120);
        throw new Error(`CoinPaprika HTTP ${upstream.status}${detail ? `: ${detail}` : ""}`);
      }
      const raw = await upstream.json();
      const data = transform(raw);
      const body = JSON.stringify(data);
      await cache.put(key, new Response(body, { headers: {
        "content-type": "application/json; charset=utf-8",
        "x-nova-stored-at": String(Date.now())
      }}));
      return json(data, 200, { "x-nova-cache": "MISS", "x-nova-age": "0" });
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 450));
    }
  }

  if (cached && age <= STALE[kind]) {
    const h = new Headers(cached.headers);
    h.set("x-nova-cache", "STALE");
    h.set("x-nova-age", String(age));
    h.set("x-nova-upstream-error", String(lastError).slice(0, 120));
    return new Response(cached.body, { status: 200, headers: h });
  }
  return json({
    ok: false,
    error: "منبع تاریخچه/بازار موقتاً پاسخ نداد. چند دقیقه بعد دوباره تلاش کنید.",
    detail: String(lastError || "Unknown error").slice(0, 180),
    upstream: "CoinPaprika"
  }, 503, { "retry-after": "60" });
}

function globalShape(g) {
  return { data: {
    total_market_cap: { usd: g.market_cap_usd },
    total_volume: { usd: g.volume_24h_usd },
    market_cap_percentage: { btc: g.bitcoin_dominance_percentage },
    market_cap_change_percentage_24h_usd: g.market_cap_change_24h
  }};
}
function marketShape(list) {
  if (!Array.isArray(list)) throw new Error("پاسخ فهرست بازار نامعتبر است");
  return { data: list.map(c => {
    const q = c.quotes && c.quotes.USD ? c.quotes.USD : {};
    return {
      id: c.id, name: c.name, symbol: c.symbol, image: null,
      current_price: q.price, market_cap: q.market_cap, total_volume: q.volume_24h,
      market_cap_rank: c.rank, price_change_percentage_1h_in_currency: q.percent_change_1h,
      price_change_percentage_24h: q.percent_change_24h,
      price_change_percentage_7d_in_currency: q.percent_change_7d,
      circulating_supply: c.circulating_supply, max_supply: c.max_supply,
      ath: q.ath_price
    };
  }) };
}
function dateDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}
function historyShape(rows) {
  if (!Array.isArray(rows)) throw new Error("ساختار پاسخ تاریخچه آرایه نیست");
  const prices = rows.map(point => [
    new Date(point.timestamp).getTime(), Number(point.price)
  ]).filter(point => Number.isFinite(point[0]) && Number.isFinite(point[1]) && point[1] > 0);
  if (!prices.length) throw new Error("منبع تاریخچه داده قابل استفاده برنگرداند");
  return { prices, interval: "daily", points: prices.length, source: "CoinPaprika" };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") return json({ ok: false, error: "Method not allowed" }, 405, { allow: "GET, OPTIONS" });

    if (url.pathname === "/api/health") return json({
      ok: true,
      service: "NOVA AI NEXUS",
      version: "4.1-history-reliability-fix",
      data_source: "CoinPaprika public API",
      routes: ["/api/health", "/api/global", "/api/markets", "/api/history/{coin-id}"],
      history_interval: "daily",
      cache: "edge cache with stale fallback and retry",
      ai_binding_available: Boolean(env.AI),
      trading_enabled: false,
      timestamp: new Date().toISOString()
    });

    if (url.pathname === "/api/global") {
      return cachedFetch(request, "/global", `${API}/global`, "global", globalShape);
    }
    if (url.pathname === "/api/markets" || url.pathname === "/api/market") {
      return cachedFetch(request, "/markets", `${API}/tickers`, "markets", marketShape);
    }
    if (url.pathname.startsWith("/api/history/")) {
      let id;
      try { id = decodeURIComponent(url.pathname.slice("/api/history/".length)); }
      catch { return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400); }
      if (!/^[a-z0-9-]{1,80}$/i.test(id)) {
        return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400);
      }
      const start = dateDaysAgo(60);
      const end = dateDaysAgo(0);
      const endpoint = `${API}/tickers/${encodeURIComponent(id)}/historical?start=${start}&end=${end}&interval=1d&quote=usd`;
      return cachedFetch(request, `/history/${id}`, endpoint, "history", historyShape);
    }

    if (url.pathname.startsWith("/api/")) return json({ ok: false, error: "API route not found" }, 404);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Static asset binding ASSETS is not configured.", { status: 500 });
  }
};
