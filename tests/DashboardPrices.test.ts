import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDashboardPriceCache, pricesFromPairs, readTokenPrices } from "../src/features/dashboard/marketData";
afterEach(() => { vi.unstubAllGlobals(); clearDashboardPriceCache(); });
describe("dashboard market quotes", () => {
  it("derives an omitted DEGEN USD quote through a live OINK market", () => {
    const pairs = [
      { chainId: "pulsechain", baseToken: { address: "degen" }, quoteToken: { address: "oink" }, priceNative: "0.0001891" },
      { chainId: "pulsechain", baseToken: { address: "oink" }, priceUsd: "0.000024" },
    ];
    expect(pricesFromPairs(["degen"], pairs).degen).toBeCloseTo(.0001891 * .000024, 18);
    expect(pricesFromPairs(["degen"], pairs.slice(0, 1))).toEqual({ degen: null });
  });
  it("uses the deepest PulseChain market and derives quote-token USD from priceNative", () => {
    expect(pricesFromPairs(["0xAA", "0xBB", "0xCC"], [
      { chainId: "ethereum", baseToken: { address: "0xaa" }, priceUsd: "999", liquidity: { usd: 999999 } },
      { chainId: "pulsechain", baseToken: { address: "0xaa" }, priceUsd: "100", liquidity: { usd: 1 } },
      { chainId: "pulsechain", baseToken: { address: "0xaa" }, quoteToken: { address: "0xbb" }, priceUsd: "10", priceNative: "2", liquidity: { usd: 100 } },
    ])).toEqual({ "0xaa": 10, "0xbb": 5, "0xcc": null });
  });
  it("deduplicates concurrent quotes, normalizes keys, and caches them briefly", async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => [{ chainId: "pulsechain", baseToken: { address: "0xaa" }, priceUsd: "2" }] }));
    vi.stubGlobal("fetch", fetch);
    const [first, second] = await Promise.all([readTokenPrices(["0xAA", "0xaa"]), readTokenPrices(["0xaa"])]);
    expect(first).toEqual({ "0xaa": 2 });
    expect(second).toEqual(first);
    await readTokenPrices(["0xAA"]);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("requests only missing quotes and preserves primary prices", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [{ chainId: "pulsechain", baseToken: { address: "0xaa" }, priceUsd: "2" }] })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: [
        { id: "pulsechain_0xbb", attributes: { address: "0xBB", price_usd: "0.0000000020466" } },
        { id: "pulsechain_0xaa", attributes: { address: "0xaa", price_usd: "99" } },
      ] }) });
    vi.stubGlobal("fetch", fetch);
    expect(await readTokenPrices(["0xaa", "0xbb"])).toEqual({ "0xaa": 2, "0xbb": 2.0466e-9 });
    expect(fetch.mock.calls[1][0]).toMatch(/pulsechain\/tokens\/multi\/0xbb$/);
    expect(await readTokenPrices(["0xbb"])).toEqual({ "0xbb": 2.0466e-9 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("rejects wrong-chain and invalid quotes and retries after an outage", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => [] })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: [
        { id: "ethereum_0xaa", attributes: { address: "0xaa", price_usd: "10" } },
        { id: "pulsechain_0xaa", attributes: { address: "0xaa", price_usd: "0" } },
      ] }) })
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: [
        { id: "pulsechain_0xaa", attributes: { address: "0xaa", price_usd: "3" } },
      ] }) });
    vi.stubGlobal("fetch", fetch);
    expect(await readTokenPrices(["0xaa"])).toEqual({ "0xaa": null });
    expect(await readTokenPrices(["0xaa"])).toEqual({ "0xaa": 3 });
  });
  it("represents a failed price request as unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Offline"); }));
    expect(await readTokenPrices(["0xaa"])).toEqual({ "0xaa": null });
  });
});
