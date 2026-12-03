import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "AgentGuard — policy-guarded wallets for AI agents on Arbitrum",
  description:
    "Give an AI agent a session key, not your wallet. On-chain spending policies (per-tx cap, daily cap, cooldown, allowlist) enforced before every agent transaction on Arbitrum, with instant revocation.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
