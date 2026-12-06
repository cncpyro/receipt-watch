import { createInterface } from 'node:readline';
import { createTools, runReceiptAgent } from '../src/receipt.mjs';

const inputSchema = {
  type: 'object',
  properties: {
    signature: { type: 'string', description: 'Solana transaction signature' },
    account: { type: 'string', description: 'Expected native-USDC receiving token account' },
    amount: { type: 'string', description: 'Expected decimal USDC amount (up to six decimal places)' },
  },
  required: ['signature', 'account', 'amount'],
  additionalProperties: false,
};
const tool = {
  name: 'review_solana_usdc_receipt',
  description: 'Read-only receipt review using finalized Solana data and current CoinGecko market evidence. Returns a decision, next action, and supporting timestamps.',
  inputSchema,
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
};
const tools = createTools({ demoKey: process.env.COINGECKO_DEMO_KEY });
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const write = (id, fields) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...fields }) + '\n');
const supported = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

for await (const line of lines) {
  let packet;
  try { packet = JSON.parse(line); } catch {
    write(null, { error: { code: -32700, message: 'Invalid JSON' } });
    continue;
  }
  if (packet?.jsonrpc !== '2.0') {
    write(packet?.id ?? null, { error: { code: -32600, message: 'Invalid request' } });
    continue;
  }
  if (!Object.hasOwn(packet, 'id')) continue;
  const params = packet.params ?? {};
  if (packet.method === 'initialize') {
    write(packet.id, { result: {
      protocolVersion: supported.includes(params.protocolVersion) ? params.protocolVersion : supported[0],
      capabilities: { tools: {} }, serverInfo: { name: 'Receipt Watch', version: '1.0.0' },
    } });
  } else if (packet.method === 'ping') {
    write(packet.id, { result: {} });
  } else if (packet.method === 'tools/list') {
    write(packet.id, { result: { tools: [tool] } });
  } else if (packet.method === 'tools/call' && params.name === tool.name) {
    try {
      const reviewed = await runReceiptAgent(params.arguments, tools);
      write(packet.id, { result: { content: [{ type: 'text', text: JSON.stringify(reviewed, null, 2) }], isError: Boolean(reviewed.error) } });
    } catch {
      write(packet.id, { result: { content: [{ type: 'text', text: 'Receipt review unavailable.' }], isError: true } });
    }
  } else {
    write(packet.id, { error: { code: -32601, message: 'Method or tool not found' } });
  }
}
