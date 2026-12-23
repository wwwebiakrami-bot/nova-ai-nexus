const API = "https://api.coingecko.com/api/v3";
const FRESH = { global: 180, markets: 120, history: 3600 };
const STALE = { global: 21600, markets: 21600, history: 172800 };

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};

function reply(data, status = 200, headers = {}) {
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

function keyFor(path) {
  return new Request(`https://nova-cache.invalid${path}`, {
    method: "GET"
  });
}

async function readCache(cache, path) {
  const res = await cache.match(keyFor(path));
  if (!res) return null;

  const stored = Number(res.headers.get("x-nova-stored-at") || 0);
  const age = stored
    ? Math.max(0, Math.floor(Date.now() / 1000 - stored))
    : Infinity;

  return { res, age };
}

async function cachedUpstream(path, url, kind) {
  const cache = caches.default;
  const cached = await readCache(cache, path);

  if (cached && cached.age <= FRESH[kind]) {
    const headers = new Headers(cached.res.headers);
    headers.set("x-nova-cache", "HIT");
    headers.set("x-nova-age", String(cached.age));

    return new Response(cached.res.body, {
      status: 200,
      headers
    });
  }

  try {
    const upstream = await fetch(url, {
      headers: {
        "accept": "application/json",
        "user-agent": "NOVA-AI-NEXUS/2.0"
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!upstream.ok) {
      if (cached && cached.age <= STALE[kind]) {
        const headers = new Headers(cached.res.headers);
        headers.set("x-nova-cache", "STALE");
        headers.set("x-nova-age", String(cached.age));
        headers.set("x-nova-upstream-status", String(upstream.status));

        return new Response(cached.res.body, {
          status: 200,
          headers
        });
      }

      return reply({
        ok: false,
        error: upstream.status === 429
          ? "منبع داده محدودیت درخواست اعمال کرده است؛ داده تازه در دسترس نیست."
          : `منبع داده پاسخ ${upstream.status} داد.`,
        upstream_status: upstream.status,
        retry_after: upstream.headers.get("retry-after") || "60"
      }, 503, {
        "retry-after": upstream.headers.get("retry-after") || "60"
      });
    }

    const body = await upstream.text();
    JSON.parse(body);

    const storedAt = String(Math.floor(Date.now() / 1000));

    const storedResponse = new Response(body, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": `public, max-age=${STALE[kind]}`,
        "x-nova-stored-at": storedAt
      }
    });

    await cache.put(keyFor(path), storedResponse.clone());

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

  } catch (err) {
    if (cached && cached.age <= STALE[kind]) {
      const headers = new Headers(cached.res.headers);
      headers.set("x-nova-cache", "STALE");
      headers.set("x-nova-age", String(cached.age));
      headers.set("x-nova-upstream-error", "1");

      return new Response(cached.res.body, {
        status: 200,
        headers
      });
    }

    return reply({
      ok: false,
      error: "ارتباط با منبع داده برقرار نشد و داده ذخیره‌شده معتبری هم وجود ندارد.",
      detail: String(err).slice(0, 180)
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
      return reply({
        ok: false,
        error: "Method not allowed"
      }, 405, {
        allow: "GET, OPTIONS"
      });
    }

    if (url.pathname === "/api/health") {
      return reply({
        ok: true,
        service: "NOVA AI NEXUS",
        version: "2.0",
        routes: [
          "/api/global",
          "/api/markets",
          "/api/history/{coin-id}"
        ],
        cache: "enabled",
        ai_binding_available: Boolean(env.AI),
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/global") {
      return cachedUpstream(
        "/api/global",
        `${API}/global`,
        "global"
      );
    }

    if (
      url.pathname === "/api/markets" ||
      url.pathname === "/api/market"
    ) {
      const query = new URLSearchParams({
        vs_currency: "usd",
        order: "market_cap_desc",
        per_page: "100",
        page: "1",
        sparkline: "false",
        price_change_percentage: "1h,24h,7d"
      });

      return cachedUpstream(
        "/api/markets",
        `${API}/coins/markets?${query}`,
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
        return reply({
          ok: false,
          error: "شناسه رمزارز نامعتبر است."
        }, 400);
      }

      if (!/^[a-z0-9-]{1,80}$/i.test(id)) {
        return reply({
          ok: false,
          error: "شناسه رمزارز نامعتبر است."
        }, 400);
      }

      const path = `/api/history/${id}`;

      const query = new URLSearchParams({
        vs_currency: "usd",
        days: "7",
        interval: "hourly"
      });

      return cachedUpstream(
        path,
        `${API}/coins/${encodeURIComponent(id)}/market_chart?${query}`,
        "history"
      );
    }

    if (url.pathname.startsWith("/api/")) {
      return reply({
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
