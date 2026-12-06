import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { runReceiptAgent, createTools } from '../src/receipt.mjs';

const sample = JSON.parse(await readFile(new URL('../example.json', import.meta.url), 'utf8'));
const tools = createTools({ demoKey: process.env.COINGECKO_DEMO_KEY });
let markets = 0;
const api = { transaction: tools.transaction, market: () => { markets++; return tools.market(); } };
const receipt = await runReceiptAgent(sample, api);
const short = await runReceiptAgent({ ...sample, amount: sample.shortAmount }, api);
assert.equal(receipt.receipt?.slot, sample.slot, 'The public transfer must match its finalized slot.');
assert.equal(short.code, 'AMOUNT_SHORT', 'The higher expected amount must hold.');
assert.equal(short.difference, '0.25');
assert.equal(markets, 1, 'The agent skips the market call for the short payment.');
assert(receipt.market, 'The market provider must supply live, timestamped data.');
console.log(JSON.stringify({
  sampleSlot: sample.slot, credited: receipt.receipt.credited, liveDecision: receipt.code, shortDecision: short.code,
  shortage: short.difference, marketLookups: markets, marketAt: new Date(receipt.market.checkedAt * 1000).toISOString(),
}, null, 2));
