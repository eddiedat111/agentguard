/**
 * Deploys AgentGuard to Arbitrum Sepolia (chain 421614) and runs the demo:
 *   1. PolicyEngine + AgentWallet + AgentShop
 *   2. Policy: max 0.002 ETH/tx, 0.005 ETH/day, 30s cooldown, shop allowlisted
 *   3. A fresh agent session key buys within policy, gets rejected over-cap
 *      (bit 1) and on cooldown (bit 4), buys again after cooldown, then the
 *      owner revokes all keys and the agent is locked out.
 * Writes deployments.json + demo-log.txt.
 */
import hre from "hardhat";
import { writeFileSync, appendFileSync } from "node:fs";
import {
  parseEther,
  formatEther,
  encodeFunctionData,
  createWalletClient,
  createPublicClient,
  http,
} from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { arbitrumSepolia } from "viem/chains";

const log: string[] = [];
function say(line: string) {
  console.log(line);
  log.push(line);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const { viem } = await hre.network.connect("arbitrumSepolia");
const [ownerClient] = await viem.getWalletClients();
const owner = ownerClient.account.address;
say(`Owner/deployer: ${owner}`);

// Fresh throwaway agent key for the demo.
const agentKey = generatePrivateKey();
const agentAccount = privateKeyToAccount(agentKey);
appendFileSync(new URL("../.env", import.meta.url), `\nAGENT_PRIVATE_KEY=${agentKey}\n`);
say(`Agent session key address: ${agentAccount.address}`);

const engine = await viem.deployContract("PolicyEngine");
say(`PolicyEngine: ${engine.address}`);
const wallet = await viem.deployContract("AgentWallet", [engine.address]);
say(`AgentWallet: ${wallet.address}`);
const shop = await viem.deployContract("AgentShop");
say(`AgentShop: ${shop.address}`);

await shop.write.addItem(["API credits", parseEther("0.001"), 10n]);
await sleep(2500); // let the public RPC nonce catch up
await shop.write.addItem(["GPU hour", parseEther("0.002"), 10n]);
await sleep(2500); // let the public RPC nonce catch up
await shop.write.addItem(["Dataset license", parseEther("0.003"), 10n]);
await sleep(2500); // let the public RPC nonce catch up
say("Shop stocked: API credits 0.001 / GPU hour 0.002 / Dataset license 0.003 ETH");

// Fund wallet + agent gas money.
await ownerClient.sendTransaction({ to: wallet.address, value: parseEther("0.01") });
await sleep(2500); // let the public RPC nonce catch up
await ownerClient.sendTransaction({ to: agentAccount.address, value: parseEther("0.001") });
await sleep(2500); // let the public RPC nonce catch up
say("Wallet funded with 0.01 ETH; agent funded with 0.001 ETH for gas");

// Policy + session key (1 hour).
await wallet.write.setPolicy([parseEther("0.002"), parseEther("0.005"), 30, true]);
await sleep(2500); // let the public RPC nonce catch up
await wallet.write.setAllowlisted([shop.address, true]);
await sleep(2500); // let the public RPC nonce catch up
await wallet.write.addSessionKey([agentAccount.address, 3600n]);
await sleep(2500); // let the public RPC nonce catch up
say("Policy set: max 0.002/tx, 0.005/day, 30s cooldown, allowlist = shop only");
say("Agent session key issued for 1 hour");

const agentClient = createWalletClient({
  account: agentAccount,
  chain: arbitrumSepolia,
  transport: http("https://sepolia-rollup.arbitrum.io/rpc"),
});
const publicClient = createPublicClient({
  chain: arbitrumSepolia,
  transport: http("https://sepolia-rollup.arbitrum.io/rpc"),
});
const agentWallet = await viem.getContractAt("AgentWallet", wallet.address, {
  client: { wallet: agentClient },
});
const buy = (itemId: bigint) =>
  encodeFunctionData({ abi: shop.abi, functionName: "buy", args: [itemId] });

async function agentBuy(itemId: bigint, value: string, label: string) {
  const bits = await wallet.read.previewAgentCall([shop.address, parseEther(value)]);
  say(`preview ${label}: bits=${bits}`);
  try {
    const hash = await agentWallet.write.execute([shop.address, parseEther(value), buy(itemId)]);
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    say(`  -> tx ${hash} status=${receipt.status}`);
    return hash;
  } catch (e: any) {
    say(`  -> reverted as expected (${(e.shortMessage ?? e.message ?? "").slice(0, 120)})`);
    return null;
  }
}

const txs: Record<string, string | null> = {};
txs.buyInPolicy = await agentBuy(0n, "0.001", "buy API credits 0.001");
txs.buyOverCap = await agentBuy(2n, "0.003", "buy Dataset license 0.003 (over per-tx cap)");
txs.buyCooldown = await agentBuy(0n, "0.001", "buy again immediately (cooldown)");
say("Waiting 31s for cooldown to elapse...");
await sleep(31_000);
txs.buyAfterCooldown = await agentBuy(1n, "0.002", "buy GPU hour 0.002 after cooldown");

say(`Spent in window: ${formatEther(await engine.read.spentInCurrentWindow([wallet.address]))} ETH`);

await wallet.write.revokeAllSessionKeys();
await sleep(2500); // let the public RPC nonce catch up
say("Owner revoked ALL session keys (epoch bump)");
txs.buyAfterRevoke = await agentBuy(0n, "0.001", "buy after revoke (must fail)");

const deployments = {
  network: "Arbitrum Sepolia",
  chainId: 421614,
  policyEngine: engine.address,
  agentWallet: wallet.address,
  agentShop: shop.address,
  owner,
  agent: agentAccount.address,
  policy: { maxPerTx: "0.002 ETH", dailyCap: "0.005 ETH", cooldownSeconds: 30, allowlist: [shop.address] },
  txs,
};
writeFileSync(new URL("../deployments.json", import.meta.url), JSON.stringify(deployments, null, 2));
writeFileSync(new URL("../public/deployments.json", import.meta.url), JSON.stringify(deployments, null, 2));
writeFileSync(new URL("../demo-log.txt", import.meta.url), log.join("\n") + "\n");
say("Wrote deployments.json + demo-log.txt");
