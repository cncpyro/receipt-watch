import http from 'node:http';
import { Readable } from 'node:stream';
import { createApp } from '../src/receipt.mjs';
import { loadAssets } from './assets.mjs';

const port = Number(process.env.PORT ?? 4194);
const origin = 'http://127.0.0.1:' + port;
const app = createApp(await loadAssets());

http.createServer(async (req, res) => {
  try {
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
    const input = new Request(origin + req.url, { method: req.method, headers: req.headers, body, duplex: 'half' });
    const result = await app(input, { COINGECKO_DEMO_KEY: process.env.COINGECKO_DEMO_KEY });
    res.writeHead(result.status, Object.fromEntries(result.headers));
    if (result.body) Readable.fromWeb(result.body).pipe(res);
    else res.end();
  } catch {
    res.writeHead(500);
    res.end('Preview request failed.');
  }
}).listen(port, '127.0.0.1', () => console.log('Receipt Watch · ' + origin));
