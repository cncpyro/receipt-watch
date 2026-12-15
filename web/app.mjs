import { createTools, runReceiptAgent, reviewExample } from './receipt.mjs';

const element = (id) => document.getElementById(id);
const text = (id, value) => { element(id).textContent = value; };
const show = (id, visible) => { element(id).hidden = !visible; };
const usd = (value) => '$' + Number(value).toFixed(4);
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const displayTime = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
const form = element('review-form');
const providers = createTools();
let example;
let active = 0;
let review = null;
let retry;
let exampleInput = false;

function busy(value) {
  element('run').disabled = value;
  text('run', value ? 'Checking receipt…' : 'Run receipt agent');
  element('notice').setAttribute('aria-busy', String(value));
}

function result(mode, title, next) {
  element('notice').className = 'notice ' + mode;
  text('decision', title);
  text('action', next);
}

function clearEvidence(amount = '') {
  review = null;
  show('download', false);
  show('trace', false);
  show('market', false);
  text('expected', amount ? amount + ' USDC' : '—');
  text('credited', '—');
  text('delta-caption', 'Amount difference');
  text('difference', '—');
}

function trace(steps) {
  const list = element('steps');
  list.replaceChildren(...steps.map(step => {
    const row = document.createElement('li');
    const detail = document.createElement('div');
    detail.className = 'step-left';
    const name = document.createElement('span');
    name.className = 'step-title';
    name.textContent = step.name;
    const source = document.createElement('span');
    source.className = 'step-source';
    source.textContent = step.source;
    detail.append(name, source);
    const state = document.createElement('span');
    state.className = 'step-state';
    state.textContent = step.result;
    row.append(detail, state);
    return row;
  }));
  show('trace', steps.length > 0);
}

function drawMarket(series) {
  const canvas = element('chart');
  const context = canvas.getContext('2d');
  if (!context || !series.length) return;
  const { width, height } = canvas;
  const values = series.map(point => point.usd);
  const low = Math.min(1, ...values) - .0002;
  const high = Math.max(1, ...values) + .0002;
  const x = i => 24 + (width - 54) * i / Math.max(1, values.length - 1);
  const y = value => 12 + (height - 32) * (high - value) / (high - low);
  context.clearRect(0, 0, width, height);
  context.strokeStyle = '#acc8be';
  context.setLineDash([5, 5]);
  context.beginPath();
  context.moveTo(22, y(1));
  context.lineTo(width - 24, y(1));
  context.stroke();
  context.setLineDash([]);
  context.lineWidth = 3;
  context.strokeStyle = '#217761';
  context.beginPath();
  values.forEach((value, i) => i === 0 ? context.moveTo(x(i), y(value)) : context.lineTo(x(i), y(value)));
  context.stroke();
  context.fillStyle = '#217761';
  values.forEach((value, i) => {
    context.beginPath();
    context.arc(x(i), y(value), 4, 0, Math.PI * 2);
    context.fill();
  });
  canvas.setAttribute('aria-label', 'Recent completed USDC pool candle closes. Latest ' + usd(values.at(-1)) + '.');
}

function render(data, attempt, maximum) {
  review = data;
  show('download', true);
  const next = data.status === 'watch' && attempt < maximum && element('watch').checked
    ? data.nextAction + ' Automatic check ' + (attempt + 1) + ' in 15 seconds.'
    : data.nextAction;
  result(data.status, data.title, next);
  text('expected', data.expected + ' USDC');
  text('credited', data.receipt?.credited ? data.receipt.credited + ' USDC' : '—');
  const short = data.code === 'AMOUNT_SHORT';
  text('delta-caption', short ? 'Still due' : data.code === 'AMOUNT_OVER' ? 'Excess credit' : 'Amount difference');
  text('difference', data.difference ? data.difference + ' USDC' : data.receipt?.credited ? '0 USDC' : '—');
  trace(data.steps);
  show('receipt-meta', Boolean(data.receipt));
  if (data.receipt) {
    text('receipt-at', 'Finalized slot ' + data.receipt.slot.toLocaleString('en-US') + ' · ' + displayTime(data.receipt.blockTime));
    element('explorer').href = 'https://explorer.solana.com/tx/' + encodeURIComponent(data.signature);
  }
  show('market', Boolean(data.market));
  if (data.market) {
    text('spot', usd(data.market.spot));
    text('pool-price', usd(data.market.poolPrice));
    text('liquidity', money.format(data.market.liquidity));
    text('market-at', 'Last completed pool candle ' + displayTime(data.market.poolAt));
    element('pool-link').href = 'https://www.geckoterminal.com/solana/pools/' + encodeURIComponent(data.market.pool);
    drawMarket(data.market.series);
  }
}

async function reviewPayment(input) {
  const recorded = exampleInput ? await reviewExample(input, example, providers.market) : null;
  const direct = recorded ?? await runReceiptAgent(input, providers);
  if (!['RECEIPT_UNAVAILABLE', 'MARKET_UNAVAILABLE'].includes(direct.code)) return direct;
  try {
    const response = await fetch('/api/review', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(recorded ? { ...input, example: true } : input),
      signal: AbortSignal.timeout(16000),
    });
    if (response.ok) {
      const hosted = await response.json();
      if (hosted.status !== 'watch' || (direct.receipt === null && hosted.receipt)) return hosted;
    }
  } catch { /* Preserve the direct check and its evidence when the fallback is unavailable. */ }
  return direct;
}

async function check(input, token, attempt, maximum) {
  if (token !== active) return;
  retry = undefined;
  busy(true);
  if (attempt === 1) clearEvidence(input.amount);
  show('form-error', false);
  result('loading', 'Checking the finalized transaction', 'The agent checks the receiving account and amount first.');
  try {
    const data = await reviewPayment(input);
    if (token !== active) return;
    if (data.error) {
      text('form-error', data.error ?? 'Review failed. Try again.');
      show('form-error', true);
      result('neutral', 'Payment details need review', 'Check the details and run the agent again.');
      if (data.field) element(data.field)?.focus();
      return;
    }
    render(data, attempt, maximum);
    if (data.status === 'watch' && attempt < maximum && element('watch').checked) {
      retry = setTimeout(() => check(input, token, attempt + 1, maximum), 15000);
    }
  } catch {
    if (token !== active) return;
    result('watch', 'Review service unavailable', 'Your payment details are still here. Run the check again.');
  } finally {
    if (token === active) busy(false);
  }
}

function run() {
  clearTimeout(retry);
  const data = Object.fromEntries(new FormData(form));
  check(data, ++active, 1, element('watch').checked ? 4 : 1);
}

function loadExample(short) {
  if (!example) return;
  element('signature').value = example.signature;
  element('account').value = example.account;
  element('amount').value = short ? example.shortAmount : example.amount;
  exampleInput = true;
  show('example-note', true);
  run();
}

form.addEventListener('submit', event => { event.preventDefault(); run(); });
form.addEventListener('input', event => {
  if (event.target.id === 'watch') {
    if (!event.target.checked) {
      clearTimeout(retry);
      if (retry !== undefined && review?.status === 'watch') result('watch', review.title, review.nextAction);
      retry = undefined;
    }
    return;
  }
  clearTimeout(retry);
  retry = undefined;
  active++;
  busy(false);
  clearEvidence(element('amount').value.trim());
  show('form-error', false);
  result('neutral', 'Ready to check a receipt', 'Run the agent to review these payment details.');
  if (exampleInput) { exampleInput = false; show('example-note', false); }
});
element('load-paid').addEventListener('click', () => loadExample(false));
element('load-short').addEventListener('click', () => loadExample(true));
element('download').addEventListener('click', () => {
  if (!review) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(review, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'receipt-watch-review.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
});

try {
  const response = await fetch('/example.json');
  if (!response.ok) throw Error('Example unavailable');
  example = await response.json();
  if (!element('signature').value && !element('account').value) loadExample(false);
} catch {
  element('load-paid').disabled = true;
  element('load-short').disabled = true;
}
