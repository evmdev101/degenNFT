import { useEffect, useState } from "react";

export type WalletProvider = { provider: Eip1193Provider; name: string; rdns: string };

// Discover extension-owned handles without writing to the shared ethereum global.
export function useWalletProviders() {
  const [providers, setProviders] = useState<WalletProvider[]>([]);
  useEffect(() => {
    function announce(event: Event) {
      const { provider, info } = (event as CustomEvent).detail ?? {};
      if (typeof provider?.request !== "function" || typeof info?.name !== "string" ||
          typeof info.rdns !== "string" || !info.name.trim() || !info.rdns.trim()) return;
      const entry = { provider, name: info.name.slice(0, 60), rdns: info.rdns.slice(0, 100) };
      setProviders(list => list.some(item => item.provider === provider) ? list : [...list, entry]);
    }
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    return () => window.removeEventListener("eip6963:announceProvider", announce);
  }, []);
  return providers;
}
