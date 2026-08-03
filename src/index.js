export default {
  // 1. The "User Request" Handler
  async fetch(request, env, ctx) {
    const cacheUrl = new URL(request.url);
    const cacheKey = new Request(cacheUrl.toString(), request);
    // Optional - omitted entirely, the response is identical to before this
    // param existed. Cloudflare's edge cache already keys on the full URL,
    // so a given currency value naturally gets its own cache entry.
    const requestedCurrency = cacheUrl.searchParams.get("currency");

    // Check Cloudflare Cache first (super fast)
    const cache = caches.default;
    let cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      return cachedResponse;
    }

    // Check KV Storage (fast)
    const kvData = await env.PRICES_KV.get("paxg_data");

    if (kvData) {
      const data = JSON.parse(kvData);
      if (requestedCurrency) {
        await applyCurrencyConversion(data, requestedCurrency, env);
      }
      const response = new Response(JSON.stringify(data), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=60",
          "X-DataSource": "KV-Storage"
        }
      });
      // Save to Edge Cache for 60s
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    // Fallback: If KV is empty (first run), fetch live
    console.log("KV empty, fetching live...");
    const freshData = await updatePrices(env);
    if (requestedCurrency) {
      await applyCurrencyConversion(freshData, requestedCurrency, env);
    }
    return new Response(JSON.stringify(freshData), {
      headers: { "Content-Type": "application/json" }
    });
  },

  // 2. The "Cron Trigger" Handler
  async scheduled(event, env, ctx) {
    console.log("Cron trigger fired: Updating prices...");
    ctx.waitUntil(updatePrices(env));
    ctx.waitUntil(updateFxRates(env));
  }
};

// --- Shared Logic Function ---
async function updatePrices(env) {
  const providers = [
    {
      name: 'Binance',
      url: 'https://api.binance.com/api/v3/ticker/price?symbol=PAXGUSDT',
      parse: (d) => parseFloat(d.price) 
    },
    {
      name: 'CoinGecko',
      url: 'https://api.coingecko.com/api/v3/simple/price?ids=pax-gold&vs_currencies=usd',
      parse: (d) => d['pax-gold']['usd'] 
    }
  ];

  const results = await Promise.all(
    providers.map(async (provider) => {
      try {
        const response = await fetch(provider.url, {
          headers: { 'User-Agent': 'Cloudflare-Worker-Price-Fetcher/1.0' }
        });
        if (!response.ok) throw new Error(`Status ${response.status}`);
        const data = await response.json();
        return {
          provider: provider.name,
          price: provider.parse(data),
          success: true
        };
      } catch (error) {
        console.error(`Error fetching ${provider.name}:`, error);
        return {
          provider: provider.name,
          price: null,
          success: false,
          error: error.message
        };
      }
    })
  );

  const validPrices = results.filter(r => r.success).map(r => r.price);
  const averagePrice = validPrices.length > 0 
    ? validPrices.reduce((a, b) => a + b, 0) / validPrices.length 
    : 0;

  let finalPrice = averagePrice;
  if (finalPrice === 0) {
    const lastKnownData = await env.PRICES_KV.get("paxg_data", "json");
    if (lastKnownData) finalPrice = lastKnownData.average_price;
  }

  const finalData = {
    asset: "PAXG",
    currency: "USD",
    average_price: finalPrice,
    sources: results,
    updated_at: new Date().toISOString()
  };

  await env.PRICES_KV.put("paxg_data", JSON.stringify(finalData));
  return finalData;
}

// --- FX rate fetching (open.er-api.com - no API key required) ---

// Fetches USD-based FX rates and caches them in KV under "fx_rates".
// Mirrors updatePrices' own fetch-then-store pattern: on failure, the
// previously-cached rates (if any) are left untouched rather than wiped,
// so a transient outage never makes conversion worse than "using
// yesterday's rate" - matching how updatePrices falls back to its own
// last-known KV value above.
async function updateFxRates(env) {
  try {
    const response = await fetch("https://open.er-api.com/v6/latest/USD", {
      headers: { "User-Agent": "Cloudflare-Worker-Price-Fetcher/1.0" }
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const data = await response.json();
    if (!data.rates) throw new Error("Response missing rates");

    const fxData = {
      base: "USD",
      rates: data.rates,
      updated_at: new Date().toISOString()
    };
    await env.PRICES_KV.put("fx_rates", JSON.stringify(fxData));
    return fxData;
  } catch (error) {
    console.error("Error fetching FX rates:", error);
    return await env.PRICES_KV.get("fx_rates", "json");
  }
}

// Mutates [priceData] in place, adding requested_currency/fx_rate/
// requested_currency_price when a rate for [currencyCode] is available. Leaves
// priceData untouched (no new fields, no error) for an unrecognized code
// or when no FX rates have ever been successfully fetched - callers
// should treat the existing base USD fields as the safe fallback either
// way, exactly as if no currency had been requested at all.
async function applyCurrencyConversion(priceData, currencyCode, env) {
  const code = currencyCode.toUpperCase();
  if (code === "USD") return; // already USD, nothing to convert

  let fxData = await env.PRICES_KV.get("fx_rates", "json");
  if (!fxData) {
    // Cold start: fx_rates has never been populated yet (fresh deploy,
    // before the first cron tick) - fetch once synchronously, the same
    // "KV empty, fetch live" fallback updatePrices uses for gold price.
    fxData = await updateFxRates(env);
  }

  const rate = fxData?.rates?.[code];
  if (!rate) return; // unsupported/unknown code - keep the base USD response

  priceData.requested_currency = code;
  priceData.fx_rate = rate;
  priceData.requested_currency_price = priceData.average_price * rate;
}
