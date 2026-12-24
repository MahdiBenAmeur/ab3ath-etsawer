// node lab/pw.mjs <folder with playwright> <address> : opens the page in Playwright's own WebKit and stays until it is stopped.
// Its versions are the engines of older Safaris: the way to see iOS 26's graphics engine on a Mac that already has Safari 27.
import { createRequire } from 'module';
const [where, url] = process.argv.slice(2);
const { webkit } = createRequire(where + '/x.js')('playwright');
const b = await webkit.launch({ headless: false });
const p = await (await b.newContext({ viewport: { width: 390, height: 780 } })).newPage();
p.on('crash', () => console.log('THE PAGE CRASHED'));
p.on('pageerror', (e) => console.log('page error', String(e).slice(0, 300)));
console.log('webkit', b.version());
await p.goto(url);
console.log(await p.evaluate(async () => { const a = navigator.gpu && await navigator.gpu.requestAdapter(); return JSON.stringify({ gpu: !!navigator.gpu, adapter: a && [a.info && a.info.vendor, a.info && a.info.architecture, [...a.features].join(' ')] }); }).catch(String));
setInterval(() => {}, 1000);
