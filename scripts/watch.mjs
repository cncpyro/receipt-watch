import { parseArgs } from 'node:util';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createTools, runReceiptAgent, validateReceiptInput } from '../src/receipt.mjs';

const args = parseArgs({
  options: {
    input: { type: 'string' },
    state: { type: 'string', default: '.receipt-watch/state.json' },
    interval: { type: 'string', default: '30' },
    rounds: { type: 'string', default: '1' },
  },
}).values;

if (!args.input) throw Error('Usage: npm run watch:receipts -- --input payments.json [--rounds 4] [--interval 30]');
const interval = Number(args.interval);
const rounds = Number(args.rounds);
if (!Number.isSafeInteger(interval) || interval < 15 || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 20) {
  throw Error('Use an interval of at least 15 seconds and between 1 and 20 rounds.');
}

const payments = JSON.parse(await readFile(args.input, 'utf8'));
if (!Array.isArray(payments) || payments.length < 1 || payments.length > 12) throw Error('Provide 1–12 payment entries.');
const uniqueIds = new Set();
for (const payment of payments) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(payment?.id ?? '') || uniqueIds.has(payment.id)) {
    throw Error('Each payment needs a unique ID.');
  }
  uniqueIds.add(payment.id);
  const checked = validateReceiptInput(payment);
  if (checked.error) throw Error(payment.id + ': ' + checked.error);
  payment.signature = checked.signature;
  payment.account = checked.account;
  payment.amount = checked.amount;
}

const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());
const statePath = path.resolve(args.state);
const lockPath = statePath + '.lock';
await mkdir(path.dirname(statePath), { recursive: true });
let lock;
try { lock = await open(lockPath, 'wx', 0o600); }
catch (error) {
  if (error.code === 'EEXIST') throw Error('This receipt ledger is locked: ' + lockPath);
  throw error;
}

try {
  await lock.writeFile(process.pid + '\n');
  await watch(statePath);
} finally {
  await lock.close();
  await unlink(lockPath);
}

async function watch(statePath) {
  let prior = { schema: 1, claims: [], reported: [] };
  try { prior = JSON.parse(await readFile(statePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (prior?.schema !== 1 || !Array.isArray(prior.claims) || !Array.isArray(prior.reported)) {
    throw Error('Unrecognized watch state.');
  }
  const claims = new Map(prior.claims);
  const invoices = new Set([...claims.values()].map(claim => claim.id));
  const reported = new Map(prior.reported);
  const tools = createTools({ demoKey: process.env.COINGECKO_DEMO_KEY });
  const tmp = statePath + '.' + process.pid + '.tmp';
  let pending = payments;
  for (let round = 0; round < rounds && !stop.signal.aborted && pending.length; round++) {
    const retry = [];
    for (const payment of pending) {
      if (stop.signal.aborted) break;
      const claimKey = payment.signature + ':' + payment.account;
      const priorClaim = claims.get(claimKey);
      if (priorClaim?.id === payment.id && priorClaim.amount === payment.amount) continue;
      let result;
      if (priorClaim) {
        result = { status: 'hold', code: 'DUPLICATE_RECEIPT', title: 'Receipt already recorded in this ledger', linkedPayment: priorClaim.id };
      } else if (invoices.has(payment.id)) {
        result = { status: 'hold', code: 'INVOICE_ALREADY_CLEARED', title: 'Invoice already cleared in this ledger', linkedPayment: payment.id };
      } else {
        result = await runReceiptAgent(payment, tools);
      }
      if (result.status === 'watch') retry.push(payment);
      if (result.status === 'ready') {
        claims.set(claimKey, { id: payment.id, amount: payment.amount });
        invoices.add(payment.id);
      }
      const mark = [claimKey, payment.amount, result.code, result.receipt?.credited].join('|');
      if (reported.get(payment.id) === mark) continue;
      reported.set(payment.id, mark);
      await writeFile(tmp, JSON.stringify({ schema: 1, claims: [...claims], reported: [...reported] }), { mode: 0o600 });
      await rename(tmp, statePath);
      console.log(JSON.stringify({ id: payment.id, ...result }));
    }
    pending = retry;
    if (pending.length && round + 1 < rounds && !stop.signal.aborted) {
      try { await delay(interval * 1000, null, { signal: stop.signal }); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
    }
  }
}
