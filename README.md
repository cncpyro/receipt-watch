# Receipt Watch

Receipt Watch reviews direct Solana USDC payments for merchants and billing agents. It checks that the expected token account received the exact amount in a finalized transaction, then uses current CoinGecko market data to decide whether the receipt is ready for accounting review. Each review includes the evidence, decision and next step.

## Run it

Install Node.js 22.19 or newer. Node.js includes everything needed to run the demo. With a CoinGecko demo key, copy [`.env.example`](.env.example) to `.env` and add the key there. Keep it on the server.

```sh
npm run dev
```

Open [the local demo](http://127.0.0.1:4194). It replays a recorded, finalized Orca vault credit from Solana mainnet because some public nodes no longer serve older transactions. Both examples use the original token transfers and balance changes. The market check still uses current data. Edited inputs use live Solana lookups. **Short payment** uses the same transaction and raises the expected amount by 0.25 USDC. Download the review to see the exact values, source times and decision trace. The example uses a public pool transfer and two demonstration invoice amounts.

```sh
npm test
npm run verify:live
npm run build
```

`verify:live` reads Solana and CoinGecko over the network and verifies the credit, price evidence and amount-mismatch path. Results can depend on current quote freshness and provider availability. `build` creates the Worker module under `dist/server/`.

## Run the agent unattended

The browser rechecks pending reviews every 15 seconds, up to four attempts. For unattended runs, use a batch of up to twelve invoices. The sample file supplies a public transaction and one example invoice.

```sh
npm run watch:receipts -- --input docs/payments.example.json --rounds 4 --interval 15
```

The watcher gathers evidence, reports changes as JSON lines and retries only temporary failures. A local ledger reserves each cleared transaction and destination pair for one invoice, blocks a second receipt on the same cleared invoice, and suppresses repeated decision notices. It uses one writer per state file. Use `--state` to choose a separate ledger. Keep `.receipt-watch/` private if you put your own public accounts and business identifiers into it.

An MCP client can invoke the same decision engine. Configure a local stdio server with `node` and arguments `--use-system-ca`, `/absolute/path/to/scripts/mcp.mjs`, then call `review_solana_usdc_receipt` with `signature`, `account` and decimal `amount` as strings. For a local demo key, set `COINGECKO_DEMO_KEY` through your client's private environment settings. The tool returns JSON evidence and makes only read requests.

## How CoinGecko API is used

1. Get the USD quote and its source update time for `usd-coin` using CoinGecko's Simple Price REST endpoint. [CoinGecko Simple Price](https://docs.coingecko.com/reference/simple-price)
2. Get reserve liquidity and recent one-minute USDC candles from CoinGecko's GeckoTerminal API for a pinned Orca SOL/USDC pool. The agent checks the pool's quote-token mint and uses the most recent completed candle with positive volume. [GeckoTerminal API](https://www.geckoterminal.com/dex-api)
3. Require both price observations to be fresh, within $0.995–$1.005 and within $0.004 of one another. Require at least $100,000 of reported pool liquidity. A stale or unavailable quote triggers a recheck. A price or liquidity exception goes to a reviewer. These values are demo policy and describe conditions at review time.

All market figures are powered by CoinGecko and GeckoTerminal.

## How Solana is used

The agent reads `getTransaction` with `finalized` commitment and checks the requested signature, successful execution, destination token account, and native Solana USDC mint. It reconciles parsed SPL Token transfers, including inner instructions, with the account's pre- and post-transaction balances. Amounts are compared as integer millionths of USDC. The JSON report includes the finalized slot and links can be reproduced from the public signature. [Solana RPC](https://solana.com/docs/rpc/http/gettransaction) · [Circle USDC on Solana](https://www.circle.com/multi-chain-usdc/solana)

The demo reviews one transaction at a time. The browser uses public Solana and CoinGecko endpoints and can fall back to the hosted review endpoint if a provider is unreachable. A short cache reuses finalized transaction evidence for repeated comparisons. The CLI ledger tracks duplicates locally. Users provide an invoice amount, token account and transaction signature. Funds stay in their existing accounts.

## Screenshots

| Finalized credit and fresh market evidence | Amount mismatch sent for review |
| --- | --- |
| ![Verified credit with CoinGecko market evidence](docs/receipt-ready.png) | ![Public example with a 0.25 USDC balance due](docs/short-payment.png) |

## Hackathon build

Receipt Watch was built from scratch on December 5, 2026 Pacific time for the Long Tail AI Agents track. The receipt verifier, CoinGecko decision policy, evidence interface, local watcher and MCP tool were built during the event. The public sample is documented in [`example.json`](example.json).
