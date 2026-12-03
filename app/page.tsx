"use client";

import { useEffect, useState } from "react";
import { createPublicClient, http, formatEther, parseEther } from "viem";
import { arbitrumSepolia } from "viem/chains";

const RPC = "https://sepolia-rollup.arbitrum.io/rpc";
const EXPLORER = "https://sepolia.arbiscan.io";

const ENGINE_ABI = [
  {
    type: "function",
    name: "policies",
    stateMutability: "view",
    inputs: [{ name: "wallet", type: "address" }],
    outputs: [
      { name: "maxPerTx", type: "uint256" },
      { name: "dailyCap", type: "uint256" },
      { name: "cooldownSeconds", type: "uint32" },
      { name: "allowlistEnabled", type: "bool" },
    ],
  },
  {
    type: "function",
    name: "spentInCurrentWindow",
    stateMutability: "view",
    inputs: [{ name: "wallet", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const WALLET_ABI = [
  {
    type: "function",
    name: "previewAgentCall",
    stateMutability: "view",
    inputs: [
      { name: "target", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ name: "bits", type: "uint8" }],
  },
] as const;

const BIT_MEANINGS: Record<number, string> = {
  1: "per-transaction cap exceeded",
  2: "daily cap exceeded",
  4: "cooldown not elapsed",
  8: "target not allowlisted",
};

type Deployments = {
  policyEngine: string;
  agentWallet: string;
  agentShop: string;
  owner: string;
  agent: string;
};

function decodeBits(bits: number): string[] {
  return Object.entries(BIT_MEANINGS)
    .filter(([bit]) => bits & Number(bit))
    .map(([, meaning]) => meaning);
}

export default function Home() {
  const [dep, setDep] = useState<Deployments | null>(null);
  const [policy, setPolicy] = useState<string>("");
  const [spent, setSpent] = useState<string>("");
  const [balance, setBalance] = useState<string>("");
  const [amount, setAmount] = useState<string>("0.001");
  const [preview, setPreview] = useState<string>("");

  useEffect(() => {
    fetch("/deployments.json")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setDep(d))
      .catch(() => setDep(null));
  }, []);

  useEffect(() => {
    if (!dep) return;
    const client = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });
    (async () => {
      try {
        const p = await client.readContract({
          address: dep.policyEngine as `0x${string}`,
          abi: ENGINE_ABI,
          functionName: "policies",
          args: [dep.agentWallet as `0x${string}`],
        });
        setPolicy(
          `max ${formatEther(p[0])} ETH/tx · ${formatEther(p[1])} ETH/day · ${p[2]}s cooldown · allowlist ${p[3] ? "on" : "off"}`
        );
        const s = await client.readContract({
          address: dep.policyEngine as `0x${string}`,
          abi: ENGINE_ABI,
          functionName: "spentInCurrentWindow",
          args: [dep.agentWallet as `0x${string}`],
        });
        setSpent(`${formatEther(s)} ETH spent in current 24h window`);
        const b = await client.getBalance({ address: dep.agentWallet as `0x${string}` });
        setBalance(`${formatEther(b)} ETH in wallet`);
      } catch {
        setPolicy("could not read chain state");
      }
    })();
  }, [dep]);

  async function runPreview() {
    if (!dep) return;
    const client = createPublicClient({ chain: arbitrumSepolia, transport: http(RPC) });
    try {
      const bits = await client.readContract({
        address: dep.agentWallet as `0x${string}`,
        abi: WALLET_ABI,
        functionName: "previewAgentCall",
        args: [dep.agentShop as `0x${string}`, parseEther(amount || "0")],
      });
      setPreview(
        bits === 0
          ? "ALLOWED — the agent call would go through."
          : `REJECTED — ${decodeBits(bits).join("; ")} (bits=${bits})`
      );
    } catch (e: any) {
      setPreview(`error: ${e.shortMessage ?? e.message}`);
    }
  }

  return (
    <main style={{ maxWidth: 860, margin: "0 auto", padding: "2rem 1rem", fontFamily: "system-ui, sans-serif" }}>
      <h1>AgentGuard</h1>
      <p style={{ fontSize: "1.15rem" }}>
        Give an AI agent a <strong>session key</strong>, not your wallet. Every agent transaction on
        Arbitrum is checked against an on-chain spending policy — per-transaction cap, daily cap,
        cooldown, target allowlist — before it executes. Violations revert with diagnostic bits
        naming the rule. Keys expire and can be revoked instantly, one by one or all at once.
      </p>

      <h2>Live deployment (Arbitrum Sepolia)</h2>
      {dep ? (
        <ul>
          <li>
            PolicyEngine:{" "}
            <a href={`${EXPLORER}/address/${dep.policyEngine}`}>{dep.policyEngine}</a>
          </li>
          <li>
            AgentWallet: <a href={`${EXPLORER}/address/${dep.agentWallet}`}>{dep.agentWallet}</a>
          </li>
          <li>
            AgentShop (demo): <a href={`${EXPLORER}/address/${dep.agentShop}`}>{dep.agentShop}</a>
          </li>
          <li>Policy: {policy}</li>
          <li>{spent}</li>
          <li>{balance}</li>
        </ul>
      ) : (
        <p>Deployment pending — run the deploy script to populate deployments.json.</p>
      )}

      <h2>Try the policy check</h2>
      <p>
        Would an agent call to the shop for this amount pass right now? (read-only, no wallet needed)
      </p>
      <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          style={{ padding: "0.5rem", width: 140 }}
          aria-label="Amount in ETH"
        />
        <span>ETH</span>
        <button onClick={runPreview} style={{ padding: "0.5rem 1rem" }}>
          Preview
        </button>
      </div>
      {preview && <p style={{ marginTop: "0.75rem", fontWeight: 600 }}>{preview}</p>}

      <h2>How it works</h2>
      <ol>
        <li>Owner deploys AgentWallet and sets a policy in PolicyEngine.</li>
        <li>Owner issues the agent a session key with an expiry (minutes to days).</li>
        <li>
          Agent calls <code>execute(target, value, data)</code>. The wallet checks the policy,
          executes, then records the spend. Rejections revert with <code>PolicyRejected(bits)</code>.
        </li>
        <li>Owner revokes a key — or bumps the epoch to kill every key at once.</li>
      </ol>

      <h2>Who is it for?</h2>
      <p>
        Builders of AI agents that pay for APIs, compute and data on Arbitrum; teams that want
        agent spending rules users can audit on chain instead of trusting a backend; anyone who
        wants a kill switch that works in one transaction.
      </p>
    </main>
  );
}
