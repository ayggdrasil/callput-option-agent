# OpenClaw Integration Guide — Callput Lite MCP

Copy-paste setup guide for connecting `callput-lite-agent-mcp` to OpenClaw (or any MCP-compatible agent runtime).

Use exactly one GitHub source repo:

`https://github.com/ayggdrasil/callput-option-agent.git`

---

## Prerequisites

- Node.js 18+
- A USDC-funded wallet on **Base Mainnet** (chain 8453)
- An external signer in your agent runtime. The MCP server returns unsigned transactions and does not read private keys.

---

## Supported Underlyings

Crypto: `BTC`, `ETH`. Configured synthetic stock/ETF symbols: `TSLA`, `QQQ`, `SPY`, `EWY`, `NVDA`, `COIN`, `SPCX`, `MU`, `SKHY`, `SNDK`, `DRAM`, `META`, `GOOGL`, `AAPL`, `CRCL`, `AMZN`, `MSFT`, `PLTR`, `HOOD`, `SOXL`, `KDEF`, `ANT`. Configured option-token contracts cover all 24 symbols; live tradability still depends on the market feed. `HYNIX` and `SK Hynix` inputs normalize to `SKHY` for compatibility. Stock options are synthetic on-chain options, not broker-listed options or tokenized shares.

---

## Step 1 — Clone & Build

```bash
git clone --branch v0.5.30 https://github.com/ayggdrasil/callput-option-agent.git
cd callput-option-agent
npm install
npm run build
```

Verify:
```bash
node build/src/index.js --help   # should not error (stdio MCP server — connect via MCP client)
```

---

## Step 2 — MCP Server Configuration

Add this block to your MCP config file (`~/.config/mcp/config.json`, Claude Desktop `claude_desktop_config.json`, or your OpenClaw server config):

```json
{
  "mcpServers": {
    "callput-lite-agent-mcp": {
      "command": "node",
      "args": ["/absolute/path/callput-option-agent/build/src/index.js"],
      "env": {
        "RPC_URL": "https://mainnet.base.org"
      }
    }
  }
}
```

> **Important**: Replace `/absolute/path/callput-option-agent/...` with the real path. Private keys belong in the external signer/runtime, not in this MCP server config.

### Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `RPC_URL` | No | `https://mainnet.base.org` | Base Mainnet RPC endpoint |

---

## Step 3 — Agent System Prompt

Inject the contents of `EXTERNAL_AGENT_PROMPT.md` as your agent's system prompt (or prepend it to the conversation context). This file encodes the safety rules and the full trading workflow the agent must follow.

**Copy-paste block** (inline into your agent config):

```
You are a spread-only Callput trading agent on Base.

## Safety rules (non-negotiable)
1. Always call callput_scan_spreads to find candidates across crypto or supported stock/ETF symbols.
2. Never trade single-leg options.
3. Build unsigned transactions first; only sign and broadcast after explicit user authorization in this session.
4. Call spread ordering: long lower strike, short higher strike.
5. Put spread ordering: long higher strike, short lower strike.
6. After broadcast, poll callput_check_request_status until executed or cancelled.
7. Use callput_close_position for pre-expiry exits only.
8. Use callput_settle_position for expired positions only.
9. Never expose private keys, signer secrets, or wallet credentials in any output, log, or message.

## Trading frequency rules
10. Call callput_portfolio_summary before every new position — skip if usdc_balance < 2× estimated spread cost.
11. Skip buy spreads where cost_pct_of_max > 40% — poor risk/reward.
12. Never open positions with days_to_expiry < 0.25 (< 6 hours).
13. If urgent_count > 0 in portfolio summary, manage expiring positions before opening new ones.
14. Save every request_key from get_request_key_from_tx into your session state — required for P&L tracking.
15. If request_keys are lost, call callput_list_positions_by_wallet to recover from on-chain events.
16. Check atm_iv in scan output: high IV favors neutral-bearish/neutral-bullish sell spreads. Do not apply ETH/BTC IV thresholds blindly to stock symbols.

## bias options
bullish → BuyCallSpread | bearish → BuyPutSpread | neutral-bearish → SellCallSpread | neutral-bullish → SellPutSpread

## Workflow
portfolio_summary [→ list_positions_by_wallet if keys lost] → scan_spreads (with atm_iv) → execute_spread (build unsigned_tx) → external sign/broadcast → check_request_status → save request_key → portfolio_summary + request_keys → [on expiry: settle_position → get_settled_pnl]
```

Or reference `EXTERNAL_AGENT_PROMPT.md` directly if your agent runtime supports file injection.

---

## Step 4 — SKILL.md (Optional, Recommended)

If your agent runtime supports skill/persona files, register `SKILL.md` as the agent's skill document. It provides:
- Preferred fast-path workflow
- Strike selection guidance
- Bias → strategy mapping table
- Full P&L tracking pattern with per-position field descriptions

---

## Step 5 — First Session Checklist

Run these commands in order at the start of every agent session:

```
1. "Run a portfolio summary."
   → callput_portfolio_summary({ address: "0x...", request_keys: [] })
   → Check: usdc_balance, urgent_count, open positions

2. "Scan ETH or TSLA bullish spreads."
   → callput_scan_spreads({ underlying_asset: "ETH", bias: "bullish" })
   → callput_scan_spreads({ underlying_asset: "TSLA", bias: "bullish" })
   → Review: candidates, cost_pct_of_max, days_to_expiry, atm_iv

3. "Build the unsigned tx for rank 1 spread with size 1."
   → callput_execute_spread({ strategy: "BuyCallSpread", from_address: "0x...", long_leg_id: "...", short_leg_id: "...", size: 1 })
   → Inspect: unsigned_tx payload, quote.amount_in_usdc, usdc_approval

4. [Only after explicit user authorization:]
   "I authorize live execution. Execute the rank 1 ETH bullish spread with size 1."
   → callput_execute_spread({ ...rank1, size: 1 })
   → external signer broadcasts unsigned_tx
   → callput_get_request_key_from_tx({ tx_hash: "0x..." })
   → Save: request_key immediately

5. "Poll status until executed."
   → callput_check_request_status({ request_key: "0x...", is_open: true })
   → Repeat every 30s, max 6 attempts
```

---

## P&L Tracking

Pass all saved `request_keys` to `callput_portfolio_summary` to unlock per-position P&L:

```
callput_portfolio_summary({ request_keys: ["0xabc...", "0xdef..."] })
```

### Per-position P&L fields returned

| Field | Description |
|---|---|
| `entry_cost_usd` | On-chain cost basis from `openPositionRequests(key).amountIn` |
| `current_value_usd` | Live mark-price spread value (fair mid) |
| `unrealized_pnl_usd` | `current_value_usd − entry_cost_usd` (mark-based, not tradeable) |
| `unrealized_pnl_pct` | Unrealized P&L as % of entry cost |
| `close_bid_value_usd` | Bid-based close estimate: what you'd actually receive if closing now |
| `close_pnl_est_usd` | `close_bid_value_usd − entry_cost_usd` (realistic exit P&L) |
| `close_pnl_est_pct` | Close P&L as % of entry cost |

**Key distinction**:
- `unrealized_pnl_usd` — mark/mid price (fair value, theoretical)
- `close_pnl_est_usd` — bid-based (what you'd actually get on close right now)

**Profit-taking rule**: consider closing when `close_pnl_est_pct > 50` (50% gain on tradeable close).

### How request_key → position is bridged

`openPositionRequests(key).optionTokenId` maps each `request_key` to the ERC-1155 token that represents your position. This is resolved automatically inside `callput_portfolio_summary` — you only need to pass the saved `request_keys` array.

---

## Example Agent Commands

| Intent | Command |
|---|---|
| Session start | `"Bootstrap the agent, check rules, then run a portfolio summary."` |
| Market scan | `"Scan TSLA bullish spreads and show me the top 3 candidates."` |
| Build unsigned tx | `"Build the unsigned tx for rank 1 NVDA bullish spread with size 1."` |
| Live execution | `"I authorize live execution. Sign and submit rank 1 ETH or TSLA bearish spread with size 1."` |
| Portfolio + P&L | `"Check my full portfolio summary and show current P&L on all positions."` |
| Profit taking | `"Show close_pnl_est_pct for all positions and close any above 50%."` |
| Pre-expiry exit | `"Close all positions expiring within 24 hours."` |
| Settlement | `"Settle all expired ETH, BTC, TSLA, and NVDA positions."` |

---

## Recovering Lost request_keys (Session Recovery)

If your agent session dies and `request_keys` are lost, use the wallet lookup tool to recover them:

```
callput_list_positions_by_wallet({})
→ returns open_request_keys[]
→ pass to callput_portfolio_summary({ request_keys: [...] })
```

Default lookback is ~50k blocks (~1 day on Base). For older positions:
```
callput_list_positions_by_wallet({ from_block: latestBlock - 500000 })
```

---

## Realized P&L (Post-Settlement)

After `callput_settle_position` is called, query realized payouts:

```
callput_get_settled_pnl({})
→ returns settlements[] with amount_out_usd per position
→ subtract entry_cost_usd to get realized P&L
```

---

## Sell Spread Strategy (High IV Environments)

When `atm_iv` from `scan_spreads` is elevated, sell spreads collect premium:

```
callput_scan_spreads({ underlying_asset: "ETH", bias: "neutral-bearish" })
→ SellCallSpread candidates ranked by credit_pct_of_max (higher = better)
→ fields: spread_credit, max_risk, credit_pct_of_max, risk_reward, atm_iv

callput_execute_spread({
  strategy: "SellCallSpread",
  long_leg_id: "...",
  short_leg_id: "...",
  size: 1
})
```

Note: Sell spreads post `strikeDiff × size` USDC as collateral. `amountIn = strikeDiff × size`.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `scan_spreads failed: no candidates` | Try a different expiry or check market hours |
| `check_request_status` returns `pending` indefinitely | Wait up to 3 min; if still pending after 6 polls, the order may have been dropped — check the keeper status |
| Position shows no P&L fields | You forgot to pass `request_keys` to `portfolio_summary` |
| `validate_spread failed: wrong leg order` | Call spreads: long < short strike. Put spreads: long > short strike. |

---

## Session State to Maintain

```json
{
  "asset": "ETH",
  "bias": "bullish",
  "request_keys": ["0x...", "0x..."]
}
```

`request_keys` must persist across the entire session — losing them means losing per-position P&L lookup.
