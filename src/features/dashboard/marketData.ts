type Pair = { chainId?: string; baseToken?: { address?: string }; quoteToken?: { address?: string }; priceUsd?: string; priceNative?: string; liquidity?: { usd?: number } };
const cache = new Map<string, { value: number | null; at: number }>();
const pending = new Map<string, Promise<Record<string, number | null>>>();

/** Market estimates only. Never use these numbers to construct transactions. */
export function pricesFromPairs(addresses: readonly string[], pairs: readonly Pair[]): Record<string, number | null> {
  const tokens = [...new Set([...addresses, ...pairs.flatMap(pair => [pair.baseToken?.address, pair.quoteToken?.address].filter((address): address is string => Boolean(address)))].map(address => address.toLowerCase()))];
  const values: Record<string, number | null> = Object.fromEntries(tokens.map(address => {
    const key = address.toLowerCase();
    const candidates = pairs.flatMap(pair => {
      if (pair.chainId !== "pulsechain") return [];
      const base = Number(pair.priceUsd), native = Number(pair.priceNative);
      const value = pair.baseToken?.address?.toLowerCase() === key ? base
        : pair.quoteToken?.address?.toLowerCase() === key && native > 0 ? base / native : NaN;
      return Number.isFinite(value) && value > 0 ? [{ value, liquidity: Number(pair.liquidity?.usd) || 0 }] : [];
    }).sort((a, b) => b.liquidity - a.liquidity);
    return [key, candidates[0]?.value ?? null];
  }));
  // Some markets expose only the base/quote exchange rate. Resolve those from
  // a quoted token's USD price; unanchored cycles remain unavailable.
  for (let pass = 0; pass < tokens.length; pass++) {
    const updates: Record<string, number> = {};
    for (const key of tokens) {
      if (values[key] !== null) continue;
      const candidates = pairs.flatMap(pair => {
        if (pair.chainId !== "pulsechain") return [];
        const base = pair.baseToken?.address?.toLowerCase(), quote = pair.quoteToken?.address?.toLowerCase();
        const ratio = Number(pair.priceNative);
        if (!base || !quote || !Number.isFinite(ratio) || ratio <= 0) return [];
        const value = base === key && values[quote] ? ratio * values[quote]!
          : quote === key && values[base] ? values[base]! / ratio : NaN;
        return Number.isFinite(value) && value > 0 ? [{ value, liquidity: Number(pair.liquidity?.usd) || 0 }] : [];
      }).sort((a, b) => b.liquidity - a.liquidity);
      if (candidates[0]) updates[key] = candidates[0].value;
    }
    if (!Object.keys(updates).length) break;
    Object.assign(values, updates);
  }
  return Object.fromEntries(addresses.map(address => [address.toLowerCase(), values[address.toLowerCase()]]));
}

export async function fetchQuotes(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_500);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.ok ? await response.json() : null;
  } catch { return null; }
  finally { clearTimeout(timer); }
}

async function readBatch(batch: string[], key: string) {
  // Keep both requests within the portfolio reader's eight-second deadline.
  const pairs = await fetchQuotes(`https://api.dexscreener.com/tokens/v1/pulsechain/${key}`);
  const values = pricesFromPairs(batch, Array.isArray(pairs) ? pairs.filter(Boolean) : []);
  const missing = batch.filter(address => values[address] === null);
  if (missing.length) {
    const fallback = await fetchQuotes(`https://api.geckoterminal.com/api/v2/networks/pulsechain/tokens/multi/${missing.join(",")}`);
    for (const token of Array.isArray(fallback?.data) ? fallback.data : []) {
      const address = token?.attributes?.address;
      if (typeof address !== "string") continue;
      const id = address.toLowerCase();
      const price = token.attributes.price_usd;
      if (token.id !== `pulsechain_${id}` || !missing.includes(id) || typeof price !== "string") continue;
      const usd = Number(price);
      if (Number.isFinite(usd) && usd > 0) values[id] = usd;
    }
  }
  for (const address of batch) {
    if (values[address] !== null) cache.set(address, { value: values[address], at: Date.now() });
  }
  return values;
}

export async function readTokenPrices(addresses: readonly string[]): Promise<Record<string, number | null>> {
  const unique = [...new Set(addresses.map(address => address.toLowerCase()))];
  const missing = unique.filter(address => !cache.has(address) || Date.now() - cache.get(address)!.at > 60_000);
  for (let start = 0; start < missing.length; start += 30) {
    const batch = missing.slice(start, start + 30).sort();
    const key = batch.join(",");
    let read = pending.get(key);
    if (!read) {
      read = readBatch(batch, key).finally(() => pending.delete(key));
      pending.set(key, read);
    }
    await read.catch(() => undefined);
  }
  // Failed refreshes do not present stale quotes as current prices.
  return Object.fromEntries(unique.map(address => {
    const value = cache.get(address);
    return [address, value && Date.now() - value.at <= 60_000 ? value.value : null];
  }));
}

export async function readTokenUsd(address: string): Promise<number | null> {
  const key = address.toLowerCase();
  return (await readTokenPrices([key]))[key] ?? null;
}

export function clearDashboardPriceCache() { cache.clear(); }
