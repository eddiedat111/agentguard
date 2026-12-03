// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title PolicyEngine — on-chain spending policies for agent wallets
/// @notice Stores per-wallet spending rules and evaluates them before a
///         wallet executes a call. Rules live on chain, so anyone can read
///         exactly what an agent is allowed to do, and every rejection
///         returns diagnostic bits naming the rule that fired:
///           bit 0 (1) — per-transaction cap exceeded
///           bit 1 (2) — daily cap exceeded
///           bit 2 (4) — cooldown between transactions not elapsed
///           bit 3 (8) — target contract not on the allowlist
contract PolicyEngine {
    struct Policy {
        uint256 maxPerTx; // wei; 0 = unlimited
        uint256 dailyCap; // wei per rolling 24h window; 0 = unlimited
        uint32 cooldownSeconds; // min seconds between agent transactions
        bool allowlistEnabled; // if true, only allowlisted targets
    }

    struct Accounting {
        uint256 spentInWindow;
        uint64 windowStart;
        uint64 lastTxAt;
    }

    uint8 public constant BIT_PER_TX = 1;
    uint8 public constant BIT_DAILY_CAP = 2;
    uint8 public constant BIT_COOLDOWN = 4;
    uint8 public constant BIT_NOT_ALLOWLISTED = 8;

    uint64 public constant WINDOW = 24 hours;

    mapping(address wallet => Policy) public policies;
    mapping(address wallet => Accounting) public accounting;
    mapping(address wallet => mapping(address target => bool)) public allowlist;

    event PolicySet(
        address indexed wallet,
        uint256 maxPerTx,
        uint256 dailyCap,
        uint32 cooldownSeconds,
        bool allowlistEnabled
    );
    event AllowlistSet(address indexed wallet, address indexed target, bool allowed);
    event SpendRecorded(address indexed wallet, uint256 value, uint256 spentInWindow);

    /// @notice Set the policy for the calling wallet. Only the wallet itself
    ///         (acting on its owner's instruction) can change its rules.
    function setPolicy(
        uint256 maxPerTx,
        uint256 dailyCap,
        uint32 cooldownSeconds,
        bool allowlistEnabled
    ) external {
        policies[msg.sender] = Policy(maxPerTx, dailyCap, cooldownSeconds, allowlistEnabled);
        emit PolicySet(msg.sender, maxPerTx, dailyCap, cooldownSeconds, allowlistEnabled);
    }

    function setAllowlisted(address target, bool allowed) external {
        allowlist[msg.sender][target] = allowed;
        emit AllowlistSet(msg.sender, target, allowed);
    }

    /// @notice Evaluate a prospective agent transaction.
    /// @return bits 0 if allowed, otherwise a bitmask of violated rules.
    function check(address wallet, address target, uint256 value) public view returns (uint8 bits) {
        Policy memory p = policies[wallet];
        Accounting memory a = accounting[wallet];

        if (p.maxPerTx != 0 && value > p.maxPerTx) bits |= BIT_PER_TX;

        uint256 spent = _currentWindowSpend(a);
        if (p.dailyCap != 0 && spent + value > p.dailyCap) bits |= BIT_DAILY_CAP;

        if (p.cooldownSeconds != 0 && a.lastTxAt != 0) {
            if (block.timestamp < uint256(a.lastTxAt) + p.cooldownSeconds) bits |= BIT_COOLDOWN;
        }

        if (p.allowlistEnabled && !allowlist[wallet][target]) bits |= BIT_NOT_ALLOWLISTED;
    }

    /// @notice Record a successful agent spend. Only the wallet may record
    ///         its own spends, and only after its call succeeded.
    function recordSpend(uint256 value) external {
        Accounting storage a = accounting[msg.sender];
        if (a.windowStart == 0 || block.timestamp >= uint256(a.windowStart) + WINDOW) {
            a.windowStart = uint64(block.timestamp);
            a.spentInWindow = 0;
        }
        a.spentInWindow += value;
        a.lastTxAt = uint64(block.timestamp);
        emit SpendRecorded(msg.sender, value, a.spentInWindow);
    }

    /// @notice Current spend inside the active window (0 once it rolls over).
    function spentInCurrentWindow(address wallet) external view returns (uint256) {
        return _currentWindowSpend(accounting[wallet]);
    }

    function _currentWindowSpend(Accounting memory a) internal view returns (uint256) {
        if (a.windowStart == 0 || block.timestamp >= uint256(a.windowStart) + WINDOW) return 0;
        return a.spentInWindow;
    }
}
