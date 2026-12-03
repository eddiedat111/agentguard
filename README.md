# AgentGuard — policy-guarded wallets for AI agents on Arbitrum

**Give an AI agent a session key, not your wallet.**

AI agents increasingly need to pay for things on chain — API credits, compute, data, subscriptions. Handing an agent your private key is reckless; handing it a backend API key means trusting someone's server. AgentGuard puts the rules on chain: the owner issues the agent a **session key** that expires and can be revoked instantly, and every agent transaction is checked against an **on-chain spending policy** before it executes.

## How it works

1. **Owner deploys `AgentWallet`** and sets a policy in `PolicyEngine`: per-transaction cap, daily (rolling 24h) cap, cooldown between transactions, and an optional target allowlist.
2. **Owner issues a session key** to the agent with an expiry (minutes to days).
3. **Agent calls `execute(target, value, data)`.** The wallet asks the engine to evaluate the call. If any rule is violated, the transaction reverts with `PolicyRejected(bits)` — a bitmask naming exactly which rule fired:
   - `1` — per-transaction cap exceeded
   - `2` — daily cap exceeded
   - `4` — cooldown not elapsed
   - `8` — target not allowlisted
4. **Owner revokes** a single key, or bumps the epoch to kill every outstanding key in one transaction.

The owner bypasses policy checks — the policy constrains agents, not the human who set it. Policies are public: anyone can read exactly what an agent is allowed to do, and `previewAgentCall` lets the agent (or an auditor) check before sending.

## Components

| Contract | Role |
|---|---|
| `contracts/PolicyEngine.sol` | Stores per-wallet policies + allowlists, evaluates calls (diagnostic bits), tracks rolling-window spend |
| `contracts/AgentWallet.sol` | Owner + expiring/revocable session keys; policy-checked `execute`; epoch-based revoke-all |
| `contracts/AgentShop.sol` | Demo storefront agents buy from (fixed-price items) |

Plus a Next.js explorer (`app/page.tsx`) that reads the live deployment, shows the current policy/spend, and previews whether an agent call would pass — no wallet needed.

## Live on Arbitrum Sepolia (chain 421614)

| Contract | Address |
|---|---|
| PolicyEngine | `0x3e2888395c360889dd39102ed03345e614e72b3c` |
| AgentWallet | `0x0c2abfebff30b5fe685ebd262e3bd41ec7af7fca` |
| AgentShop | `0x23ef7ff531017d4d1f55dd4a54d93d60c9801d9b` |

Demo policy: max 0.002 ETH/tx · 0.005 ETH/day · 30s cooldown · allowlist = shop only. Full run in `demo-log.txt`; successful purchases: `0x992fba37d7fafacd21528aa231eb1089fd011f247e5c5870e676749b6db4709c` and `0xb1f9202db5f75e3a0a4a97ce6e1a5c616c9136f9be05df46fa5317eb8a403de9`. Over-cap, cooldown and post-revocation attempts all reverted as designed. The same contracts deploy unchanged to Arbitrum One (`--network arbitrumOne`).

## Tests

10/10 passing (`npm run test:contracts`): in-policy purchase + spend accounting, per-tx cap (bit 1), cooldown (bit 4) then success after elapse, daily cap (bit 2), allowlist (bit 8), session expiry, single + epoch revocation, unauthorized caller, owner bypass, 24h window rollover.

## Target users & business model

- **Who:** builders of AI agents that pay for APIs/compute/data on Arbitrum; teams that want agent spending rules users can audit on chain instead of trusting a backend; anyone who wants a one-transaction kill switch.
- **Reach:** open-source contracts + free explorer; integration support for agent frameworks shipping on Arbitrum.
- **Revenue:** hosted policy-monitoring/alerting API (watch an agent's spend against its policy in real time) and paid integration support. Core contracts stay open source.
- **Why users pay and stay:** the rules are auditable by anyone, forever, for free — that trust is the product. Once an agent's spending flows through a policy wallet, the monitoring relationship is sticky.

## Run it

```bash
npm install
npm run test:contracts          # 10 tests
set -a; source .env; set +a     # DEPLOYER_PRIVATE_KEY
npx hardhat run scripts/deploy.ts --network arbitrumSepolia
npm run dev                     # explorer at localhost:3000
```

Built during the Arbitrum Open House Dubai Online Buildathon (Dec 2026) with Solidity + Hardhat 3 + viem + Next.js.
