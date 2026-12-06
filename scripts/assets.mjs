import { readFile } from 'node:fs/promises';

const publicFiles = {
  '/index.html': ['../web/index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['../web/styles.css', 'text/css; charset=utf-8'],
  '/app.mjs': ['../web/app.mjs', 'text/javascript; charset=utf-8'],
  '/receipt.mjs': ['../src/receipt.mjs', 'text/javascript; charset=utf-8'],
  '/example.json': ['../example.json', 'application/json; charset=utf-8'],
};

export async function loadAssets() {
  return Object.fromEntries(await Promise.all(Object.entries(publicFiles).map(async ([route, [file, type]]) =>
    [route, { type, content: await readFile(new URL(file, import.meta.url), 'utf8') }]
  )));
}
