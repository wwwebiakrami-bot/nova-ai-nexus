
const API_BASE = "https://api.coingecko.com/api/v3";

const FRESH_TTL = {
  global: 180,
  markets: 120,
  history: 3600
};

const STALE_TTL = {
  global: 86400,
  markets: 21600,
  history: 604800
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
      "cache-control": "no-store",
      ...extraHeaders
    }
  });
}

function cacheKey(path) {
  return new Request(
    `https://nova-cache.invalid${path}`,
    { method: "GET" }
  );
}

async function getCached(cache, path) {
  const response = await cache.match(cacheKey(path));
  if (!response) return null;

  const storedAt = Number(
    response.headers.get("x-nova-stored-at") || 0
  );

  const age = storedAt
    ? Math.max(0, Math.floor(Date.now() / 1000 - storedAt))
    : 999999999;

  return { response, age };
}

async function fetchCached(path, upstreamUrl, kind) {
  const cache = caches.default;
  const cached = await getCached(cache, path);

  if (cached && cached.age <= FRESH_TTL[kind]) {
    const headers = new Headers(cached.response.headers);
    headers.set("x-nova-cache", "HIT");
    headers.set("x-nova-age", String(cached.age));

    return new Response(cached.response.body, {
      status: 200,
      headers
    });
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      headers: {
        accept: "application/json",
        "user-agent": "NOVA-AI-NEXUS/1.1"
      }
    });

    if (!upstream.ok) {
      if (cached && cached.age <= STALE_TTL[kind]) {
        const headers = new Headers(cached.response.headers);
        headers.set("x-nova-cache", "STALE");
        headers.set("x-nova-upstream-status", String(upstream.status));
        headers.set("x-nova-age", String(cached.age));

        return new Response(cached.response.body, {
          status: 200,
          headers
        });
      }

      return json({
        ok: false,
        error: upstream.status === 429
          ? "محدودیت درخواست منبع داده؛ کمی بعد تلاش کنید."
          : `خطای منبع داده: ${upstream.status}`,
        upstream_status: upstream.status
      }, 503, {
        "retry-after": upstream.headers.get("retry-after") || "60"
      });
    }

    const data = await upstream.json();
    const storedAt = String(Math.floor(Date.now() / 1000));

    await cache.put(
      cacheKey(path),
      new Response(JSON.stringify(data), {
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-nova-stored-at": storedAt,
          "cache-control": `public, max-age=${STALE_TTL[kind]}`
        }
      })
    );

    return json(data, 200, {
      "x-nova-cache": "MISS",
      "x-nova-age": "0"
    });

  } catch (error) {
    if (cached && cached.age <= STALE_TTL[kind]) {
      const headers = new Headers(cached.response.headers);
      headers.set("x-nova-cache", "STALE");
      headers.set("x-nova-age", String(cached.age));

      return new Response(cached.response.body, {
        status: 200,
        headers
      });
    }

    return json({
      ok: false,
      error: "ارتباط با منبع داده برقرار نشد."
    }, 503);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "content-type"
        }
      });
    }

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "NOVA AI NEXUS",
        cache: "enabled",
        ai_available: Boolean(env.AI),
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/global") {
      return fetchCached(
        "/api/global",
        `${API_BASE}/global`,
        "global"
      );
    }

    if (
      url.pathname === "/api/markets" ||
      url.pathname === "/api/market"
    ) {
      const upstream =
        `${API_BASE}/coins/markets?vs_currency=usd` +
        `&order=market_cap_desc&per_page=100&page=1` +
        `&sparkline=false&price_change_percentage=1h%2C24h%2C7d`;

      return fetchCached("/api/markets", upstream, "markets");
    }

    if (url.pathname.startsWith("/api/history/")) {
      const id = decodeURIComponent(
        url.pathname.slice("/api/history/".length)
      );

      if (!/^[a-z0-9-]{1,80}$/i.test(id)) {
        return json({ ok: false, error: "شناسه نامعتبر است." }, 400);
      }

      const path = `/api/history/${id}`;
      const upstream =
        `${API_BASE}/coins/${encodeURIComponent(id)}` +
        `/market_chart?vs_currency=usd&days=7&interval=hourly`;

      return fetchCached(path, upstream, "history");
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

    return new Response("Assets binding missing", { status: 500 });
  }
};
