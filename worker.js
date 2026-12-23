
const API = "https://api.coingecko.com/api/v3";

const FRESH = {
  global: 180,
  markets: 120,
  history: 3600
};

const STALE = {
  global: 21600,
  markets: 21600,
  history: 172800
};

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...cors,
      ...headers
    }
  });
}

function cacheKey(request, path) {
  const u = new URL(request.url);
  u.pathname = "/__nova_cache" + path;
  u.search = "";
  return new Request(u.toString(), {
    method: "GET"
  });
}

async function cachedFetch(request, path, upstreamUrl, kind) {
  const cache = caches.default;
  const key = cacheKey(request, path);

  let cached = await cache.match(key);

  let age = cached
    ? Math.max(
        0,
        Math.floor(
          (Date.now() -
            Number(cached.headers.get("x-nova-stored-at") || 0)) / 1000
        )
      )
    : Infinity;

  if (cached && age <= FRESH[kind]) {
    const h = new Headers(cached.headers);
    h.set("x-nova-cache", "HIT");
    h.set("x-nova-age", String(age));

    return new Response(cached.body, {
      status: 200,
      headers: h
    });
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      headers: {
        "accept": "application/json"
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!upstream.ok) {
      if (cached && age <= STALE[kind]) {
        const h = new Headers(cached.headers);
        h.set("x-nova-cache", "STALE");
        h.set("x-nova-age", String(age));
        h.set(
          "x-nova-upstream-status",
          String(upstream.status)
        );

        return new Response(cached.body, {
          status: 200,
          headers: h
        });
      }

      return json({
        ok: false,
        error: upstream.status === 429
          ? "محدودیت درخواست منبع داده (429). کمی بعد دوباره تلاش کنید."
          : `منبع داده پاسخ ${upstream.status} داد.`,
        upstream_status: upstream.status,
        retry_after: upstream.headers.get("retry-after") || "60"
      }, 503, {
        "retry-after": upstream.headers.get("retry-after") || "60"
      });
    }

    const body = await upstream.text();
    JSON.parse(body);

    const h = {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${STALE[kind]}`,
      "x-nova-stored-at": String(Date.now())
    };

    await cache.put(
      key,
      new Response(body, { headers: h })
    );

    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-nova-cache": "MISS",
        "x-nova-age": "0",
        ...cors
      }
    });

  } catch (e) {
    if (cached && age <= STALE[kind]) {
      const h = new Headers(cached.headers);
      h.set("x-nova-cache", "STALE");
      h.set("x-nova-age", String(age));
      h.set("x-nova-upstream-error", "1");

      return new Response(cached.body, {
        status: 200,
        headers: h
      });
    }

    return json({
      ok: false,
      error: "ارتباط با منبع داده برقرار نشد و داده ذخیره‌شده معتبری هم وجود ندارد.",
      detail: String(e).slice(0, 160)
    }, 503, {
      "retry-after": "60"
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    if (request.method !== "GET") {
      return json({
        ok: false,
        error: "Method not allowed"
      }, 405, {
        allow: "GET, OPTIONS"
      });
    }

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "NOVA AI NEXUS",
        version: "3.1-history-fix",
        data_source: "CoinGecko public API",
        routes: [
          "/api/global",
          "/api/markets",
          "/api/history/{coin-id}"
        ],
        cache: "edge cache with stale fallback",
        ai_binding_available: Boolean(env.AI),
        trading_enabled: false,
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/global") {
      return cachedFetch(
        request,
        "/global",
        `${API}/global`,
        "global"
      );
    }

    if (
      url.pathname === "/api/markets" ||
      url.pathname === "/api/market"
    ) {
      const q = new URLSearchParams({
        vs_currency: "usd",
        order: "market_cap_desc",
        per_page: "100",
        page: "1",
        sparkline: "false",
        price_change_percentage: "1h,24h,7d"
      });

      return cachedFetch(
        request,
        "/markets",
        `${API}/coins/markets?${q}`,
        "markets"
      );
    }

    if (url.pathname.startsWith("/api/history/")) {
      let id;

      try {
        id = decodeURIComponent(
          url.pathname.slice("/api/history/".length)
        );
      } catch {
        return json({
          ok: false,
          error: "شناسه رمزارز نامعتبر است."
        }, 400);
      }

      if (!/^[a-z0-9-]{1,80}$/i.test(id)) {
        return json({
          ok: false,
          error: "شناسه رمزارز نامعتبر است."
        }, 400);
      }

      // اصلاح درخواست تاریخچه:
      // پارامتر interval حذف شده است.
      const q = new URLSearchParams({
        vs_currency: "usd",
        days: "7"
      });

      return cachedFetch(
        request,
        `/history/${id}`,
        `${API}/coins/${encodeURIComponent(id)}/market_chart?${q}`,
        "history"
      );
    }

    if (url.pathname.startsWith("/api/")) {
      return json({
        ok: false,
        error: "API route not found"
      }, 404);
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response(
      "Static asset binding ASSETS is not configured.",
      { status: 500 }
    );
  }
};
