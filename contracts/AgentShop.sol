// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @title AgentShop — demo storefront agents can buy from
/// @notice A tiny shop with fixed-price items, used to demonstrate AgentWallet
///         policies end to end: an agent with a session key buys items, the
///         wallet enforces caps/cooldown/allowlist, and every purchase is
///         recorded on chain.
contract AgentShop {
    struct Item {
        string name;
        uint256 price; // wei
        uint256 stock;
    }

    Item[] public items;
    mapping(address buyer => uint256 totalSpent) public spentBy;
    uint256 public totalSales;

    event ItemAdded(uint256 indexed itemId, string name, uint256 price, uint256 stock);
    event Purchased(address indexed buyer, uint256 indexed itemId, uint256 price);

    error ItemSoldOut();
    error WrongPayment(uint256 expected, uint256 sent);

    function addItem(string calldata name, uint256 price, uint256 stock) external returns (uint256 itemId) {
        itemId = items.length;
        items.push(Item(name, price, stock));
        emit ItemAdded(itemId, name, price, stock);
    }

    function buy(uint256 itemId) external payable {
        Item storage item = items[itemId];
        if (item.stock == 0) revert ItemSoldOut();
        if (msg.value != item.price) revert WrongPayment(item.price, msg.value);
        item.stock -= 1;
        spentBy[msg.sender] += msg.value;
        totalSales += msg.value;
        emit Purchased(msg.sender, itemId, msg.value);
    }

    function itemCount() external view returns (uint256) {
        return items.length;
    }
}
