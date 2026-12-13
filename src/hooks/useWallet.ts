import { BrowserProvider } from "ethers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CHAIN_ID, CHAIN_HEX, PULSECHAIN } from "../config/contracts";
import { readableError } from "../lib/chain";
import { useWalletProviders } from "./useWalletProviders";

export function useWallet() {
  const discovered = useWalletProviders();
  const [provider, setProvider] = useState(() => window.ethereum);
  const activeProvider = useRef(provider);
  const [choosing, setChoosing] = useState(false);
  const providers = useMemo(() => provider && !discovered.some(item => item.provider === provider)
    ? [...discovered, { provider, name: "Browser wallet", rdns: "" }] : discovered, [provider, discovered]);
  const providerName = providers.find(item => item.provider === provider)?.name;
  const [address, setAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<bigint | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");

  const refreshSequence = useRef(0);
  const connectingRef = useRef(false);
  const transactionRequest = useRef(false);

  const refresh = useCallback(async () => {
    if (!provider || activeProvider.current !== provider) return;
    const sequence = ++refreshSequence.current;
    const browserProvider = new BrowserProvider(provider);
    const [accounts, network] = await Promise.all([
      browserProvider.send("eth_accounts", []) as Promise<string[]>,
      browserProvider.getNetwork(),
    ]);
    if (sequence !== refreshSequence.current) return;
    setAddress(accounts[0] ?? null);
    setChainId(network.chainId);
    setError("");
  }, [provider]);

  useEffect(() => {
    const safelyRefresh = () => {
      const pending = refresh();
      const sequence = refreshSequence.current;
      void pending.catch(() => {
        if (sequence === refreshSequence.current) setError("Wallet unavailable. Check your wallet connection.");
      });
    };
    safelyRefresh();
    const changed = () => {
      ++refreshSequence.current;
      setAddress(null);
      setChainId(null);
      setError("");
      safelyRefresh();
    };
    provider?.on?.("accountsChanged", changed);
    provider?.on?.("chainChanged", changed);
    return () => {
      ++refreshSequence.current;
      provider?.removeListener?.("accountsChanged", changed);
      provider?.removeListener?.("chainChanged", changed);
    };
  }, [refresh, provider]);

  const switchNetwork = useCallback(async () => {
    if (!provider || activeProvider.current !== provider)
      throw new Error("Install MetaMask, Rabby, or another EVM wallet.");
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: CHAIN_HEX }],
      });
    } catch (switchError) {
      const code = (switchError as { code?: number }).code;
      if (code !== 4902) throw switchError;
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [PULSECHAIN],
      });
    }
    await refresh();
  }, [refresh, provider]);

  const selectProvider = useCallback(async (selected?: Eip1193Provider) => {
    setChoosing(false);
    if (connectingRef.current || transactionRequest.current) return;
    connectingRef.current = true;
    setError("");
    setConnecting(true);
    try {
      if (!selected)
        throw new Error("Install MetaMask, Rabby, or another EVM wallet.");
      const accounts = await selected.request({ method: "eth_requestAccounts" });
      if (!Array.isArray(accounts) || !accounts.length) throw new Error("No wallet account selected.");
      if (selected === provider) await refresh();
      else {
        ++refreshSequence.current;
        activeProvider.current = selected;
        setAddress(null);
        setChainId(null);
        setProvider(selected);
      }
    } catch (connectError) {
      setError(readableError(connectError));
    } finally {
      connectingRef.current = false;
      setConnecting(false);
    }
  }, [refresh, provider]);

  const connect = useCallback(async () => {
    if (providers.length > 1) setChoosing(true);
    else await selectProvider(providers[0]?.provider ?? window.ethereum);
  }, [providers, selectProvider]);

  const getSigner = useCallback(async () => {
    const ethereum = provider;
    if (!ethereum || !address) throw new Error("Connect an EVM wallet first.");
    const expectedAddress = address.toLowerCase();
    const session = refreshSequence.current;
    const validate = async () => {
      const [accounts, chain] = await Promise.all([
        ethereum.request({ method: "eth_accounts" }) as Promise<string[]>,
        ethereum.request({ method: "eth_chainId" }),
      ]);
      if (activeProvider.current !== ethereum || session !== refreshSequence.current || accounts[0]?.toLowerCase() !== expectedAddress) {
        throw new Error("Wallet changed. Choose the action again.");
      }
      if (BigInt(chain as string) !== CHAIN_ID) throw new Error("Switch to PulseChain before continuing.");
    };
    await validate();
    const signer = await new BrowserProvider(ethereum).getSigner(address);
    await validate();
    // Contracts may perform multiple asynchronous preflight reads after obtaining
    // a signer. Revalidate again at the final wallet request boundary.
    const send = signer.sendTransaction.bind(signer);
    signer.sendTransaction = async transaction => {
      if (transactionRequest.current) throw new Error("Finish the open wallet request before starting another action.");
      transactionRequest.current = true;
      try {
        await validate();
        if (transaction.chainId != null && BigInt(transaction.chainId) !== CHAIN_ID) throw new Error("Switch to PulseChain before continuing.");
        return await send({ ...transaction, chainId: CHAIN_ID });
      } finally { transactionRequest.current = false; }
    };
    return signer;
  }, [address, provider]);

  return useMemo(
    () => ({
      address,
      chainId,
      isConnected: Boolean(address),
      isWrongNetwork: Boolean(address) && chainId !== null && chainId !== CHAIN_ID,
      connecting,
      error,
      connect,
      providerName,
      canChooseWallet: providers.length > 1,
      picker: choosing ? { providers, selectProvider, close: () => setChoosing(false) } : null,
      switchNetwork,
      getSigner,
    }),
    [address, chainId, connecting, error, connect, switchNetwork, getSigner, providerName, choosing, providers, selectProvider],
  );
}

export type WalletState = ReturnType<typeof useWallet>;
