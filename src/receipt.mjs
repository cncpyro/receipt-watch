export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDC_POOL = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const POLICY = Object.freeze({
  pegLow: 0.995, pegHigh: 1.005, maxPriceGap: 0.004,
  minLiquidity: 100_000, maxQuoteAge: 180, maxCandleAge: 180,
});

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAX_U64 = (1n << 64n) - 1n;
const MICRO = 1_000_000n;

function hasByteLength(value, expected) {
  if (typeof value !== 'string' || value.length < expected || value.length > Math.ceil(expected * 1.38)) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return false;
  let number = 0n;
  for (const character of value) number = number * 58n + BigInt(BASE58.indexOf(character));
  const significant = number === 0n ? 0 : Math.ceil(number.toString(16).length / 2);
  return (value.match(/^1+/)?.[0].length ?? 0) + significant === expected;
}

export function parseAmount(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const amount = BigInt(whole) * MICRO + BigInt(fraction.padEnd(6, '0'));
  return amount > 0n && amount <= MAX_U64 ? amount : null;
}

export function formatAmount(amount) {
  const fraction = String(amount % MICRO).padStart(6, '0').replace(/0+$/, '');
  return String(amount / MICRO) + (fraction ? '.' + fraction : '');
}

function units(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,20}$/.test(value)) return null;
  const n = BigInt(value);
  return n <= MAX_U64 ? n : null;
}

export function validateReceiptInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Enter payment details.' };
  const signature = typeof input.signature === 'string' ? input.signature.trim() : '';
  const account = typeof input.account === 'string' ? input.account.trim() : '';
  const amount = typeof input.amount === 'string' ? input.amount.trim() : '';
  if (!hasByteLength(signature, 64)) return { error: 'Enter a valid Solana transaction signature.', field: 'signature' };
  if (!hasByteLength(account, 32)) return { error: 'Enter the Solana USDC receiving token account.', field: 'account' };
  const expected = parseAmount(amount);
  if (expected === null) return { error: 'Enter a positive USDC amount with up to six decimal places.', field: 'amount' };
  return { signature, account, amount: formatAmount(expected), expected };
}

function balanceAt(rows, index) {
  const found = rows.filter(row => row?.accountIndex === index);
  return found.length > 1 ? undefined : found[0] ?? null;
}

function tokenBalance(row) {
  return row?.mint === USDC_MINT && row.uiTokenAmount?.decimals === 6 &&
    (!row.programId || row.programId === TOKEN_PROGRAM) ? units(row.uiTokenAmount.amount) : null;
}

function tokenTransfers(message, meta, receivingAccount) {
  if (!Array.isArray(message.instructions) || !Array.isArray(meta.innerInstructions)) return null;
  if (!meta.innerInstructions.every(group => Array.isArray(group.instructions))) return null;
  const all = [...message.instructions, ...meta.innerInstructions.flatMap(group => group.instructions)];
  let incoming = 0n;
  let outgoing = 0n;
  let inboundCount = 0;
  for (const ix of all) {
    if (ix?.programId !== TOKEN_PROGRAM) continue;
    const info = ix.parsed?.info;
    // Authority changes can make a balance delta insufficient evidence of a payment.
    if (ix.parsed?.type === 'setAuthority' && info?.account === receivingAccount) return null;
    if (!info || !['transfer', 'transferChecked'].includes(ix.parsed.type)) continue;
    if (info.source === info.destination) continue;
    const isInbound = info.destination === receivingAccount;
    const isOutbound = info.source === receivingAccount;
    if (!isInbound && !isOutbound) continue;
    const amount = ix.parsed.type === 'transferChecked'
      ? (info.mint === USDC_MINT && info.tokenAmount?.decimals === 6 ? units(info.tokenAmount.amount) : null)
      : units(info.amount);
    if (amount === null) return null;
    if (isInbound) {
      incoming += amount;
      if (amount > 0n) inboundCount++;
    }
    if (isOutbound) outgoing += amount;
  }
  return { net: incoming - outgoing, inboundCount };
}

export function inspectReceipt(tx, input) {
  if (tx === null) return { code: 'PENDING_FINALITY' };
  const message = tx?.transaction?.message;
  const meta = tx?.meta;
  if (tx?.transaction?.signatures?.[0] !== input.signature || !Number.isSafeInteger(tx?.slot) || tx.slot <= 0 ||
    !Number.isSafeInteger(tx.blockTime) || tx.blockTime < 0 || !meta || !Object.hasOwn(meta, 'err')) {
    return { code: 'RECEIPT_UNVERIFIED' };
  }
  const base = { signature: input.signature, slot: tx.slot, blockTime: tx.blockTime, account: input.account };
  if (meta.err !== null) return { code: 'TRANSACTION_FAILED', receipt: base };
  if (!Array.isArray(message?.accountKeys) || !Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances)) {
    return { code: 'RECEIPT_UNVERIFIED', receipt: base };
  }
  const index = message.accountKeys.findIndex(key => key?.pubkey === input.account);
  if (index < 0) return { code: 'WRONG_RECEIVER', receipt: base };
  const before = balanceAt(meta.preTokenBalances, index);
  const after = balanceAt(meta.postTokenBalances, index);
  if (before === undefined || after === undefined) return { code: 'RECEIPT_UNVERIFIED', receipt: base };
  if (after === null) return { code: 'NO_CREDIT', receipt: base };
  if (after.mint !== USDC_MINT) return { code: 'WRONG_MINT', receipt: { ...base, mint: after.mint } };

  // A newly created receiving account can have a zero pre-balance by construction.
  const oldAmount = before === null && meta.preBalances?.[index] === 0 ? 0n : tokenBalance(before);
  const newAmount = tokenBalance(after);
  if (oldAmount === null || newAmount === null || !after.owner || (before && before.owner !== after.owner)) {
    return { code: 'RECEIPT_UNVERIFIED', receipt: base };
  }
  const credit = newAmount - oldAmount;
  if (credit <= 0n) return { code: 'NO_CREDIT', receipt: { ...base, mint: USDC_MINT } };
  const transfers = tokenTransfers(message, meta, input.account);
  if (!transfers || transfers.inboundCount === 0 || transfers.net !== credit) {
    return { code: 'TRANSFER_UNPROVEN', receipt: { ...base, mint: USDC_MINT } };
  }
  const receipt = { ...base, mint: USDC_MINT, credited: formatAmount(credit), inboundTransfers: transfers.inboundCount };
  if (credit < input.expected) return { code: 'AMOUNT_SHORT', receipt, difference: formatAmount(input.expected - credit) };
  if (credit > input.expected) return { code: 'AMOUNT_OVER', receipt, difference: formatAmount(credit - input.expected) };
  return { code: 'FINALIZED_MATCH', receipt };
}

function positive(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

export function marketEvidence(spot, pool, candles, nowSeconds) {
  const coin = spot?.['usd-coin'];
  const poolData = pool?.data;
  const candleData = candles?.data?.attributes?.ohlcv_list;
  if (poolData?.attributes?.address !== USDC_POOL ||
      poolData.relationships?.quote_token?.data?.id !== 'solana_' + USDC_MINT || !Array.isArray(candleData)) return null;

  const rows = candleData.filter(row => Array.isArray(row) && Number.isSafeInteger(row[0]) && row[0] + 60 <= nowSeconds &&
    positive(row[4]) !== null && positive(row[5]) !== null).sort((a, b) => a[0] - b[0]).slice(-8);
  const last = rows.at(-1);
  const spotPrice = positive(coin?.usd);
  const liquidity = positive(poolData.attributes.reserve_in_usd);
  if (!last || spotPrice === null || liquidity === null || !Number.isSafeInteger(coin.last_updated_at)) return null;
  return {
    spot: spotPrice, spotAt: coin.last_updated_at,
    pool: USDC_POOL, poolName: poolData.attributes.name,
    poolPrice: positive(last[4]), poolAt: last[0] + 60, liquidity,
    series: rows.map(row => ({ at: row[0] + 60, usd: positive(row[4]) })), checkedAt: nowSeconds,
  };
}

export function assessMarket(market, nowSeconds) {
  if (!market) return 'MARKET_UNAVAILABLE';
  if (![market.spot, market.poolPrice, market.liquidity].every(value => Number.isFinite(value) && value > 0) ||
    !Number.isSafeInteger(market.spotAt) || !Number.isSafeInteger(market.poolAt)) return 'MARKET_UNAVAILABLE';
  const spotAge = nowSeconds - market.spotAt;
  const poolAge = nowSeconds - market.poolAt;
  if (spotAge < -15 || poolAge < 0 || spotAge > POLICY.maxQuoteAge || poolAge > POLICY.maxCandleAge) return 'MARKET_STALE';
  if (market.liquidity < POLICY.minLiquidity) return 'LOW_LIQUIDITY';
  if ([market.spot, market.poolPrice].some(price => price < POLICY.pegLow || price > POLICY.pegHigh)) return 'PEG_OUTSIDE_BAND';
  if (Math.abs(market.spot - market.poolPrice) > POLICY.maxPriceGap) return 'QUOTE_DISAGREEMENT';
  return 'MARKET_CLEAR';
}

const findings = Object.freeze({
  PENDING_FINALITY: ['watch', 'Awaiting finality', 'Check the same signature again.'],
  RECEIPT_UNAVAILABLE: ['watch', 'Solana data unavailable', 'Retry the finalized transaction lookup.'],
  RECEIPT_UNVERIFIED: ['hold', 'Receipt could not be verified', 'Inspect the transaction and receiving token account.'],
  TRANSACTION_FAILED: ['hold', 'Transaction failed', 'Request a new payment receipt.'],
  WRONG_RECEIVER: ['hold', 'Receiving account does not match', 'Compare the payment with the expected USDC token account.'],
  WRONG_MINT: ['hold', 'Received a different token', 'Compare the credited mint with native Solana USDC.'],
  NO_CREDIT: ['hold', 'No net credit to the account', 'Check the destination and the token balance change.'],
  TRANSFER_UNPROVEN: ['hold', 'Transfer evidence incomplete', 'Reconcile the parsed transfers with the account balance change.'],
  AMOUNT_SHORT: ['hold', 'Payment below expected amount', 'Review the remaining balance before recording the payment.'],
  AMOUNT_OVER: ['hold', 'Payment exceeds expected amount', 'Review the excess credit before recording the payment.'],
  MARKET_UNAVAILABLE: ['watch', 'Market data unavailable', 'Keep the receipt on watch until the quotes are available.'],
  MARKET_STALE: ['watch', 'Market data too old', 'Check again for current CoinGecko and pool data.'],
  LOW_LIQUIDITY: ['hold', 'Pool liquidity below policy', 'Review the liquidity evidence before recording the receipt.'],
  PEG_OUTSIDE_BAND: ['hold', 'USDC price outside policy', 'Review the quoted USD value before recording the receipt.'],
  QUOTE_DISAGREEMENT: ['hold', 'Market sources disagree', 'Compare the CoinGecko price with the latest pool candle.'],
  READY: ['ready', 'Ready for accounting review', 'Record the verified receipt against the expected amount.'],
});

export async function runReceiptAgent(request, tools, clock = Date.now) {
  const input = validateReceiptInput(request);
  if (input.error) return input;
  const steps = [];
  const finish = (code, evidence = {}) => {
    const [status, title, nextAction] = findings[code];
    return { status, code, title, nextAction, expected: input.amount, signature: input.signature, account: input.account,
      checkedAt: new Date(clock()).toISOString(), steps, ...evidence };
  };
  let checked;
  try {
    checked = inspectReceipt(await tools.transaction(input.signature), input);
  } catch {
    checked = { code: 'RECEIPT_UNAVAILABLE' };
  }
  const matched = checked.code === 'FINALIZED_MATCH';
  steps.push({ name: 'Finalized payment', source: 'Solana mainnet', result: matched ? 'Verified' : findings[checked.code][1] });
  const evidence = { receipt: checked.receipt ?? null, difference: checked.difference ?? null };
  if (!matched) return finish(checked.code, evidence);
  let market = null;
  try { market = await tools.market(); } catch { /* A provider failure keeps the receipt on watch. */ }
  const marketCode = assessMarket(market, Math.floor(clock() / 1000));
  steps.push({ name: 'Price and liquidity', source: 'CoinGecko and GeckoTerminal',
    result: marketCode === 'MARKET_CLEAR' ? 'Within policy' : findings[marketCode][1] });
  return finish(marketCode === 'MARKET_CLEAR' ? 'READY' : marketCode, { ...evidence, market });
}

export function createTools({ fetcher = fetch, clock = Date.now, demoKey } = {}) {
  const rpcUrls = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
  const spotUrl = 'https://api.coingecko.com/api/v3/simple/price?ids=usd-coin&vs_currencies=usd&include_last_updated_at=true';
  const poolUrl = 'https://api.geckoterminal.com/api/v2/networks/solana/pools/' + USDC_POOL;
  const finalizedCache = new Map();
  const inFlight = new Map();
  let lastMarket = null;
  let marketInProgress = null;

  async function json(url, options = {}) {
    const response = await fetcher(url, { ...options, signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error('UPSTREAM_HTTP_' + response.status);
    return response.json();
  }

  async function fetchTransaction(signature) {
    let sawNull = false;
    for (const url of rpcUrls) {
      try {
        const data = await json(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature,
            { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }],
        }) });
        if (data?.jsonrpc !== '2.0' || data.id !== 1 || data.error || !Object.hasOwn(data, 'result')) continue;
        if (data.result !== null) return data.result;
        sawNull = true;
      } catch { /* Check the second public endpoint after a transport failure. */ }
    }
    if (sawNull) return null;
    throw Error('SOLANA_UNAVAILABLE');
  }

  function transaction(signature) {
    const cached = finalizedCache.get(signature);
    const age = cached ? clock() - cached.at : Infinity;
    if (age >= 0 && age < 90_000) return Promise.resolve(cached.data);
    if (inFlight.has(signature)) return inFlight.get(signature);
    const request = fetchTransaction(signature).then(data => {
      if (data?.transaction?.signatures?.[0] === signature) {
        finalizedCache.delete(signature);
        if (finalizedCache.size >= 16) finalizedCache.delete(finalizedCache.keys().next().value);
        finalizedCache.set(signature, { data, at: clock() });
      }
      return data;
    }).finally(() => inFlight.delete(signature));
    inFlight.set(signature, request);
    return request;
  }

  async function market() {
    if (lastMarket && clock() >= lastMarket.at && clock() - lastMarket.at < 25_000) return lastMarket.data;
    if (marketInProgress) return marketInProgress;
    const headers = demoKey ? { 'x-cg-demo-api-key': demoKey } : undefined;
    marketInProgress = Promise.all([
      json(spotUrl, { headers }), json(poolUrl),
      json(poolUrl + '/ohlcv/minute?aggregate=1&limit=12&currency=usd&token=quote&include_empty_intervals=false'),
    ]).then(([spot, pool, candles]) => {
      const at = clock();
      const data = marketEvidence(spot, pool, candles, Math.floor(at / 1000));
      if (data) lastMarket = { data, at };
      return data;
    }).finally(() => { marketInProgress = null; });
    return marketInProgress;
  }

  return { transaction, market };
}

// Re-run only the two documented demonstrations from finalized Orca evidence.
// Customer lookups, the CLI and automated reviews always use their own live reads.
export async function reviewExample(input, sample, market) {
  if (!sample?.capture || input.signature !== sample.signature || input.account !== sample.account ||
      ![sample.amount, sample.shortAmount].includes(input.amount) || sample.capture.slot !== sample.slot ||
      sample.capture.transaction?.signatures?.[0] !== sample.signature) return null;
  const result = await runReceiptAgent(input, { transaction: async () => sample.capture, market });
  if (!result.steps) return null;
  result.example = { source: 'Recorded finalized Solana transaction', capturedAt: sample.capturedAt };
  result.steps[0].source = 'Solana mainnet (recorded example)';
  return result;
}

export function createApp(assets) {
  let secret;
  let provider;
  const headers = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' https://solana-rpc.publicnode.com https://api.mainnet-beta.solana.com https://api.coingecko.com https://api.geckoterminal.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" };
  const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { ...headers, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
  return async function fetchRequest(request, env = {}) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/api/review') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return json({ error: 'Use this site to run the receipt agent.' }, 403);
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: 'Send JSON.' }, 415);
      let input;
      try {
        const stream = request.body?.getReader();
        if (!stream) return json({ error: 'Enter payment details.' }, 400);
        const decoder = new TextDecoder();
        let length = 0;
        let body = '';
        for (;;) {
          const { value, done } = await stream.read();
          if (done) break;
          length += value.byteLength;
          if (length > 2048) {
            await stream.cancel();
            return json({ error: 'Request is too large.' }, 413);
          }
          body += decoder.decode(value, { stream: true });
        }
        input = JSON.parse(body + decoder.decode());
      } catch { return json({ error: 'The payment details could not be read.' }, 400); }
      if (!provider || env.COINGECKO_DEMO_KEY !== secret) {
        secret = env.COINGECKO_DEMO_KEY;
        provider = createTools({ demoKey: secret });
      }
      if (input?.example === true && assets['/example.json']) {
        const sample = JSON.parse(assets['/example.json'].content);
        const demo = await reviewExample(input, sample, provider.market);
        if (demo) return json(demo);
      }
      const result = await runReceiptAgent(input, provider);
      return json(result, result.error ? 400 : 200);
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      const asset = assets[url.pathname === '/' ? '/index.html' : url.pathname];
      if (asset) return new Response(request.method === 'HEAD' ? null : asset.content, {
        headers: { ...headers, 'content-type': asset.type, 'cache-control': 'public, max-age=60' },
      });
    }
    return json({ error: 'Page not found.' }, 404);
  };
}
