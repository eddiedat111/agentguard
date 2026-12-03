import { describe, it } from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import { parseEther, encodeFunctionData } from "viem";

const { viem } = await hre.network.connect();

async function setup() {
  const [ownerClient, agentClient, strangerClient] = await viem.getWalletClients();
  const engine = await viem.deployContract("PolicyEngine");
  const wallet = await viem.deployContract("AgentWallet", [engine.address]);
  const shop = await viem.deployContract("AgentShop");

  // Shop inventory: cheap item 0.04, mid 0.05, pricey 0.06 ETH.
  await shop.write.addItem(["API credits", parseEther("0.04"), 10n]);
  await shop.write.addItem(["GPU hour", parseEther("0.05"), 10n]);
  await shop.write.addItem(["Dataset license", parseEther("0.06"), 10n]);

  // Fund the wallet with 1 ETH.
  await ownerClient.sendTransaction({ to: wallet.address, value: parseEther("1") });

  // Policy: max 0.05/tx, 0.12/day, 60s cooldown, allowlist on (shop only).
  await wallet.write.setPolicy([parseEther("0.05"), parseEther("0.12"), 60, true]);
  await wallet.write.setAllowlisted([shop.address, true]);

  const agent = agentClient.account.address;
  await wallet.write.addSessionKey([agent, 3600n]);

  const agentWallet = await viem.getContractAt("AgentWallet", wallet.address, {
    client: { wallet: agentClient },
  });
  const strangerWallet = await viem.getContractAt("AgentWallet", wallet.address, {
    client: { wallet: strangerClient },
  });

  const buy = (itemId: bigint) =>
    encodeFunctionData({ abi: shop.abi, functionName: "buy", args: [itemId] });

  return { engine, wallet, shop, agentWallet, strangerWallet, buy, agent, ownerClient };
}

describe("AgentGuard (PolicyEngine + AgentWallet)", () => {
  it("lets an agent buy within policy and records the spend", async () => {
    const { engine, wallet, shop, agentWallet, buy } = await setup();
    assert.equal(await wallet.read.previewAgentCall([shop.address, parseEther("0.04")]), 0);
    await agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]);
    assert.equal(await engine.read.spentInCurrentWindow([wallet.address]), parseEther("0.04"));
    const item = await shop.read.items([0n]);
    assert.equal(item[2], 9n);
  });

  it("rejects over the per-transaction cap with bit 1", async () => {
    const { wallet, shop, agentWallet, buy } = await setup();
    assert.equal(await wallet.read.previewAgentCall([shop.address, parseEther("0.06")]), 1);
    await assert.rejects(agentWallet.write.execute([shop.address, parseEther("0.06"), buy(2n)]));
  });

  it("enforces the cooldown with bit 4, then allows after it elapses", async () => {
    const { wallet, shop, agentWallet, buy } = await setup();
    await agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]);
    const bits = await wallet.read.previewAgentCall([shop.address, parseEther("0.04")]);
    assert.equal(bits & 4, 4);
    await assert.rejects(agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]));

    const testClient = await viem.getTestClient();
    await testClient.increaseTime({ seconds: 61 });
    await testClient.mine({ blocks: 1 });
    assert.equal(await wallet.read.previewAgentCall([shop.address, parseEther("0.04")]), 0);
    await agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]);
  });

  it("enforces the daily cap with bit 2", async () => {
    const { wallet, shop, agentWallet, buy } = await setup();
    const testClient = await viem.getTestClient();
    await agentWallet.write.execute([shop.address, parseEther("0.05"), buy(1n)]);
    await testClient.increaseTime({ seconds: 61 });
    await testClient.mine({ blocks: 1 });
    await agentWallet.write.execute([shop.address, parseEther("0.05"), buy(1n)]);
    await testClient.increaseTime({ seconds: 61 });
    await testClient.mine({ blocks: 1 });
    // 0.10 spent; another 0.04 would exceed the 0.12 daily cap.
    assert.equal(await wallet.read.previewAgentCall([shop.address, parseEther("0.04")]), 2);
    await assert.rejects(agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]));
  });

  it("blocks non-allowlisted targets with bit 8", async () => {
    const { wallet, agentWallet } = await setup();
    const [, , stranger] = await viem.getWalletClients();
    const target = stranger.account.address;
    assert.equal(await wallet.read.previewAgentCall([target, parseEther("0.01")]), 8);
    await assert.rejects(agentWallet.write.execute([target, parseEther("0.01"), "0x"]));
  });

  it("expires session keys and rejects after expiry", async () => {
    const { wallet, shop, agentWallet, buy, agent } = await setup();
    await wallet.write.addSessionKey([agent, 10n]);
    const testClient = await viem.getTestClient();
    await testClient.increaseTime({ seconds: 11 });
    await testClient.mine({ blocks: 1 });
    assert.equal(await wallet.read.isSessionKeyValid([agent]), false);
    await assert.rejects(agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]));
  });

  it("revokes one key, then all keys via epoch bump", async () => {
    const { wallet, shop, agentWallet, buy, agent } = await setup();
    await wallet.write.revokeSessionKey([agent]);
    await assert.rejects(agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]));

    await wallet.write.addSessionKey([agent, 3600n]);
    await agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]);

    const testClient = await viem.getTestClient();
    await testClient.increaseTime({ seconds: 61 });
    await testClient.mine({ blocks: 1 });
    await wallet.write.revokeAllSessionKeys();
    assert.equal(await wallet.read.isSessionKeyValid([agent]), false);
    await assert.rejects(agentWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]));
  });

  it("rejects callers without a session key", async () => {
    const { shop, strangerWallet, buy } = await setup();
    await assert.rejects(strangerWallet.write.execute([shop.address, parseEther("0.04"), buy(0n)]));
  });

  it("lets the owner bypass policy", async () => {
    const { wallet, shop, buy } = await setup();
    // 0.06 exceeds the agent per-tx cap; the owner is not constrained.
    await wallet.write.execute([shop.address, parseEther("0.06"), buy(2n)]);
    const item = await shop.read.items([2n]);
    assert.equal(item[2], 9n);
  });

  it("rolls the daily window over after 24 hours", async () => {
    const { engine, wallet, shop, agentWallet, buy } = await setup();
    await agentWallet.write.execute([shop.address, parseEther("0.05"), buy(1n)]);
    const testClient = await viem.getTestClient();
    await testClient.increaseTime({ seconds: 24 * 3600 + 1 });
    await testClient.mine({ blocks: 1 });
    assert.equal(await engine.read.spentInCurrentWindow([wallet.address]), 0n);
    assert.equal(await wallet.read.previewAgentCall([shop.address, parseEther("0.05")]), 0);
  });
});
