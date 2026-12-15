import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  USDC_MINT, USDC_POOL, TOKEN_PROGRAM, parseAmount, validateReceiptInput, inspectReceipt,
  marketEvidence, assessMarket, runReceiptAgent, createTools, createApp,
} from '../src/receipt.mjs';

const example = JSON.parse(await readFile(new URL('../example.json', import.meta.url), 'utf8'));
const base = { signature: example.signature, account: example.account, amount: '8.000001' };
const source = 'So11111111111111111111111111111111111111112';
const now = 1_800_000_000;
const clock = () => now * 1000;

function transaction({ credit = 8_000_001n, initial = 9_007_199_254_740_993_000n, amount = credit } = {}) {
  const balance = count => ({
    accountIndex: 1, mint: USDC_MINT, owner: USDC_POOL, programId: TOKEN_PROGRAM,
    uiTokenAmount: { amount: String(count), decimals: 6 },
  });
  const instruction = { programId: TOKEN_PROGRAM, parsed: { type: 'transferChecked', info: {
    source, destination: base.account, mint: USDC_MINT, tokenAmount: { amount: String(amount), decimals: 6 },
  } } };
  return { slot: 500, blockTime: now - 20, transaction: {
    signatures: [base.signature], message: { accountKeys: [{ pubkey: source }, { pubkey: base.account }], instructions: [] },
  }, meta: { err: null, preBalances: [2, 3], preTokenBalances: [balance(initial)], postTokenBalances: [balance(initial + credit)],
    innerInstructions: [{ index: 0, instructions: [instruction] }] } };
}

function sources() {
  return {
    spot: { 'usd-coin': { usd: 1.0003, last_updated_at: now - 20 } },
    pool: { data: { attributes: { address: USDC_POOL, name: 'SOL / USDC', reserve_in_usd: '2000000' },
      relationships: { quote_token: { data: { id: 'solana_' + USDC_MINT } } } } },
    candles: { data: { attributes: { ohlcv_list: [
      [now, 1, 1.01, .99, .98, 50], [now - 60, 1, 1.01, .99, 1.0001, 2000],
      [now - 120, 1, 1.01, .99, 1.0005, 1000],
    ] } } },
  };
}
const verifiedMarket = () => {
  const { spot, pool, candles } = sources();
  return marketEvidence(spot, pool, candles, now);
};

test('exact decimal validation rejects floats, exponents, excess precision and malformed public identifiers', () => {
  assert.equal(parseAmount('8.000001'), 8_000_001n);
  assert.equal(parseAmount('0.000001'), 1n);
  for (const bad of ['-1', '0', '1e2', '1.0000001', '0001', '99999999999999', 4]) assert.equal(parseAmount(bad), null);
  assert.equal(validateReceiptInput({ ...base, signature: '1'.repeat(95) }).field, 'signature');
  assert.equal(validateReceiptInput({ ...base, account: '0'.repeat(32) }).field, 'account');
  assert.equal(validateReceiptInput({ ...base, amount: '5.2000' }).amount, '5.2');
});

test('a net CPI credit is exact above the safe integer range', () => {
  const evidence = inspectReceipt(transaction(), validateReceiptInput(base));
  assert.equal(evidence.code, 'FINALIZED_MATCH');
  assert.equal(evidence.receipt.credited, '8.000001');
  assert.equal(evidence.receipt.inboundTransfers, 1);
});

test('a receiving account created in the transaction can be verified from zero', () => {
  const tx = transaction({ initial: 0n });
  tx.meta.preBalances[1] = 0;
  tx.meta.preTokenBalances = [];
  assert.equal(inspectReceipt(tx, validateReceiptInput(base)).code, 'FINALIZED_MATCH');
  tx.meta.preBalances[1] = 3;
  assert.equal(inspectReceipt(tx, validateReceiptInput(base)).code, 'RECEIPT_UNVERIFIED');
});

test('only a successful finalized transaction matching the provided signature can qualify', () => {
  const input = validateReceiptInput(base);
  assert.equal(inspectReceipt(null, input).code, 'PENDING_FINALITY');
  const tx = transaction();
  tx.meta.err = { InstructionError: [0, 'InsufficientFunds'] };
  assert.equal(inspectReceipt(tx, input).code, 'TRANSACTION_FAILED');
  tx.transaction.signatures[0] = 'other';
  assert.equal(inspectReceipt(tx, input).code, 'RECEIPT_UNVERIFIED');
});

test('wrong receiver, wrong mint, missing transfer, changed owner and unproven net flows hold', () => {
  const input = validateReceiptInput(base);
  assert.equal(inspectReceipt(transaction(), { ...input, account: USDC_POOL }).code, 'WRONG_RECEIVER');
  const wrong = transaction();
  wrong.meta.postTokenBalances[0].mint = USDC_POOL;
  assert.equal(inspectReceipt(wrong, input).code, 'WRONG_MINT');
  const missing = transaction();
  missing.meta.innerInstructions = null;
  assert.equal(inspectReceipt(missing, input).code, 'TRANSFER_UNPROVEN');
  const moved = transaction();
  moved.meta.postTokenBalances[0].owner = source;
  assert.equal(inspectReceipt(moved, input).code, 'RECEIPT_UNVERIFIED');
  assert.equal(inspectReceipt(transaction({ amount: 9_000_000n }), input).code, 'TRANSFER_UNPROVEN');
  assert.equal(inspectReceipt(transaction({ credit: 0n }), input).code, 'NO_CREDIT');
});

test('incomplete or duplicate token balance rows never authorize a credit', () => {
  const tx = transaction();
  tx.meta.preTokenBalances.push(tx.meta.preTokenBalances[0]);
  assert.equal(inspectReceipt(tx, validateReceiptInput(base)).code, 'RECEIPT_UNVERIFIED');
});

test('market policy uses a completed active USDC candle from the pinned pool', () => {
  const { spot, pool, candles } = sources();
  const market = marketEvidence(spot, pool, candles, now);
  assert.equal(market.poolAt, now);
  assert.equal(market.poolPrice, 1.0001);
  assert.equal(market.series.length, 2);
  assert.equal(assessMarket(market, now), 'MARKET_CLEAR');
  assert.equal(assessMarket(market, now + 181), 'MARKET_STALE');
  pool.data.relationships.quote_token.data.id = 'solana_' + source;
  assert.equal(marketEvidence(spot, pool, candles, now), null);
});

test('market exceptions remain actionable when the finalized receipt matches', async () => {
  const cases = [
    [null, 'MARKET_UNAVAILABLE', 'watch'], [{ spotAt: now - 181 }, 'MARKET_STALE', 'watch'],
    [{ liquidity: 900 }, 'LOW_LIQUIDITY', 'hold'], [{ spot: .981 }, 'PEG_OUTSIDE_BAND', 'hold'],
    [{ spot: 1.004, poolPrice: .998 }, 'QUOTE_DISAGREEMENT', 'hold'],
    [{}, 'READY', 'ready'],
  ];
  for (const [change, code, state] of cases) {
    const result = await runReceiptAgent(base, { transaction: async () => transaction(),
      market: async () => change && { ...verifiedMarket(), ...change } }, clock);
    assert.equal(result.code, code);
    assert.equal(result.status, state);
    assert.equal(result.steps.length, 2);
    assert.equal(result.receipt.credited, '8.000001');
  }
});

test('short receipts hold without querying market data', async () => {
  const result = await runReceiptAgent({ ...base, amount: '8.250001' }, {
    transaction: async () => transaction(),
    market: async () => assert.fail('unnecessary market call'),
  }, clock);
  assert.equal(result.code, 'AMOUNT_SHORT');
  assert.equal(result.difference, '0.25');
  assert.equal(result.steps.length, 1);
  const amountOver = inspectReceipt(transaction(), validateReceiptInput({ ...base, amount: '8' }));
  assert.equal(amountOver.code, 'AMOUNT_OVER');
  assert.equal(amountOver.difference, '0.000001');
});

test('receipt provider requests finalized reads and falls back after a gateway error', async () => {
  let calls = 0;
  const tools = createTools({ clock, fetcher: async (_, request) => {
    calls++;
    const body = JSON.parse(request.body);
    assert.equal(body.method, 'getTransaction');
    assert.equal(body.params[1].encoding, 'jsonParsed');
    assert.equal(body.params[1].commitment, 'finalized');
    if (calls === 1) return new Response('upstream failed', { status: 503 });
    return Response.json({ result: transaction(), jsonrpc: '2.0', id: 1 });
  } });
  assert.equal((await tools.transaction(base.signature)).slot, 500);
  assert.equal(calls, 2);
});

test('concurrent comparisons share finalized evidence while an unseen receipt is read again', async () => {
  let calls = 0;
  let time = now * 1000;
  const tools = createTools({ clock: () => time, fetcher: async (_, options) => {
    calls++;
    const [signature] = JSON.parse(options.body).params;
    return Response.json({ result: signature === base.signature ? transaction() : null, jsonrpc: '2.0', id: 1 });
  } });
  await Promise.all([tools.transaction(base.signature), tools.transaction(base.signature)]);
  await tools.transaction(base.signature);
  assert.equal(calls, 1);
  const otherSignature = '1'.repeat(64);
  assert.equal(await tools.transaction(otherSignature), null);
  assert.equal(await tools.transaction(otherSignature), null);
  assert.equal(calls, 5);
  time += 91_000;
  await tools.transaction(base.signature);
  assert.equal(calls, 6);
});

test('market requests coalesce and cached timestamps are retained', async () => {
  let calls = 0;
  const data = sources();
  const tools = createTools({ clock, fetcher: async url => {
    calls++;
    const response = url.includes('simple/price') ? data.spot : url.includes('/ohlcv/') ? data.candles : data.pool;
    return Response.json(response);
  } });
  const [a, b] = await Promise.all([tools.market(), tools.market()]);
  assert.equal(a.poolAt, now);
  assert.deepEqual(a, b);
  assert.deepEqual(await tools.market(), a);
  assert.equal(calls, 3);
});

test('edge handler validates origin, media type and body length before upstream reads', async () => {
  const app = createApp({});
  const target = 'https://site.test/api/review';
  const wrongOrigin = await app(new Request(target, { method: 'POST', headers: { origin: 'https://other.test' } }));
  assert.equal(wrongOrigin.status, 403);
  const wrongType = await app(new Request(target, { method: 'POST', body: 'hi' }));
  assert.equal(wrongType.status, 415);
  const invalid = await app(new Request(target, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).field, 'signature');
  const large = await app(new Request(target, { method: 'POST', body: 'x'.repeat(2049), headers: { 'content-type': 'application/json' } }));
  assert.equal(large.status, 413);
});

import { reviewExample } from '../src/receipt.mjs';
test('recorded Orca example stays separate from user inputs and live market data', async () => {
  let calls = 0;
  const market = async () => { calls++; return null; };
  const paid = await reviewExample(example, example, market);
  assert.equal(paid.code, 'MARKET_UNAVAILABLE');
  assert.equal(paid.receipt.credited, example.amount);
  assert.match(paid.steps[0].source, /recorded/);
  const short = await reviewExample({ ...example, amount: example.shortAmount }, example, market);
  assert.equal(short.code, 'AMOUNT_SHORT');
  assert.equal(short.difference, '0.25');
  for (const patch of [{signature:'other'}, {account:'other'}, {amount:'5'}]) {
    assert.equal(await reviewExample({ ...example, ...patch }, example, market), null);
  }
  assert.equal(calls, 1);
});
