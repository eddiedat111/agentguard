// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {PolicyEngine} from "./PolicyEngine.sol";

/// @title AgentWallet — a wallet an AI agent can use, but cannot abuse
/// @notice The owner holds the root key. Agents get session keys that expire
///         and can be revoked instantly (one by one, or all at once via an
///         epoch bump). Every agent-initiated call is checked against the
///         on-chain policy in PolicyEngine before it executes; a violation
///         reverts with the diagnostic bits from the engine, so the agent
///         (and any auditor) can see exactly which rule stopped it.
///         The owner bypasses policy checks — the policy constrains agents,
///         not the human who set it.
contract AgentWallet {
    struct SessionKey {
        uint64 expiresAt;
        uint32 epoch;
        bool active;
    }

    PolicyEngine public immutable policyEngine;
    address public owner;
    uint32 public currentEpoch;

    mapping(address key => SessionKey) public sessionKeys;

    event SessionKeyAdded(address indexed key, uint64 expiresAt);
    event SessionKeyRevoked(address indexed key);
    event AllSessionKeysRevoked(uint32 newEpoch);
    event Executed(address indexed caller, address indexed target, uint256 value, bool byOwner);
    event OwnerChanged(address indexed oldOwner, address indexed newOwner);

    error NotOwner();
    error NotAuthorized();
    error SessionKeyExpired();
    error PolicyRejected(uint8 bits);
    error CallFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address _policyEngine) {
        policyEngine = PolicyEngine(_policyEngine);
        owner = msg.sender;
    }

    receive() external payable {}

    // --- session key management (owner only) ---

    function addSessionKey(address key, uint64 durationSeconds) external onlyOwner {
        uint64 expiresAt = uint64(block.timestamp) + durationSeconds;
        sessionKeys[key] = SessionKey({expiresAt: expiresAt, epoch: currentEpoch, active: true});
        emit SessionKeyAdded(key, expiresAt);
    }

    function revokeSessionKey(address key) external onlyOwner {
        sessionKeys[key].active = false;
        emit SessionKeyRevoked(key);
    }

    /// @notice Kill every outstanding session key in one transaction.
    function revokeAllSessionKeys() external onlyOwner {
        currentEpoch += 1;
        emit AllSessionKeysRevoked(currentEpoch);
    }

    function isSessionKeyValid(address key) public view returns (bool) {
        SessionKey memory sk = sessionKeys[key];
        return sk.active && sk.epoch == currentEpoch && block.timestamp < sk.expiresAt;
    }

    // --- policy management (owner only, forwarded to the engine) ---

    function setPolicy(
        uint256 maxPerTx,
        uint256 dailyCap,
        uint32 cooldownSeconds,
        bool allowlistEnabled
    ) external onlyOwner {
        policyEngine.setPolicy(maxPerTx, dailyCap, cooldownSeconds, allowlistEnabled);
    }

    function setAllowlisted(address target, bool allowed) external onlyOwner {
        policyEngine.setAllowlisted(target, allowed);
    }

    /// @notice Preview whether an agent call would pass right now.
    function previewAgentCall(address target, uint256 value) external view returns (uint8 bits) {
        return policyEngine.check(address(this), target, value);
    }

    // --- execution ---

    function execute(address target, uint256 value, bytes calldata data) external returns (bytes memory) {
        bool byOwner = msg.sender == owner;
        if (!byOwner) {
            SessionKey memory sk = sessionKeys[msg.sender];
            if (!sk.active || sk.epoch != currentEpoch) revert NotAuthorized();
            if (block.timestamp >= sk.expiresAt) revert SessionKeyExpired();

            uint8 bits = policyEngine.check(address(this), target, value);
            if (bits != 0) revert PolicyRejected(bits);
        }

        (bool ok, bytes memory result) = target.call{value: value}(data);
        if (!ok) revert CallFailed();

        if (!byOwner) policyEngine.recordSpend(value);
        emit Executed(msg.sender, target, value, byOwner);
        return result;
    }

    // --- owner housekeeping ---

    function withdraw(address to, uint256 amount) external onlyOwner {
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert CallFailed();
    }

    function changeOwner(address newOwner) external onlyOwner {
        emit OwnerChanged(owner, newOwner);
        owner = newOwner;
    }
}
