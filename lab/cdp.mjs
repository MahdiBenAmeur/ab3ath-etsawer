// node lab/cdp.mjs <devtools port> <address> [seconds] : opens the address in a browser that listens on that port and writes down
// everything it does on the network and with its workers, second by second. For "why does this old Chrome wait for a minute?"
const [port, url, seconds = '100'] = process.argv.slice(2);
const PAUSE = process.env.PAUSE !== '0'; // stop new workers for a moment, so that nothing they do is missed
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's';
const say = (...a) => console.log(at(), ...a);
if (typeof WebSocket === 'undefined') { const { createRequire } = await import('module'); globalThis.WebSocket = createRequire(process.env.WS_FROM + '/x.js')('ws'); }
let info; // a new Chrome takes a while until it listens
for (let k = 0; !info; k++) try { info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch (e) { if (k >= 40) throw e; await new Promise((ok) => setTimeout(ok, 1000)); }
say(info.Browser, info['User-Agent'] || '');
const ws = new WebSocket(info.webSocketDebuggerUrl.replace(/ws:\/\/[^/]*/, `ws://127.0.0.1:${port}`));
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('no connection')); });
let id = 0; const waiting = new Map(), names = new Map(), reqs = new Map(); const seen = new Map(); let page = null;
const send = (method, params = {}, sessionId) => new Promise((ok) => { const n = ++id; waiting.set(n, ok); ws.send(JSON.stringify({ id: n, method, params, sessionId })); });
const short = (u) => u.replace(/^https?:\/\/[^/]+/, (h) => (h.includes('jsdelivr') ? 'cdn' : '')).slice(-90);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data), s = names.get(m.sessionId) || '-', p = m.params || {};
  if (m.id) { const ok = waiting.get(m.id); waiting.delete(m.id); if (ok) ok(m.result || { error: m.error }); return; }
  const key = m.sessionId + p.requestId, r = reqs.get(key);
  switch (m.method) {
    case 'Target.attachedToTarget': {
      const t = p.targetInfo;
      if (seen.has(t.targetId) && seen.get(t.targetId) !== p.sessionId) { send('Runtime.runIfWaitingForDebugger', {}, p.sessionId).then(() => send('Target.detachFromTarget', { sessionId: p.sessionId })); break; } // the page and the browser both tell
      seen.set(t.targetId, p.sessionId); if (/^chrome/.test(t.url)) { send('Runtime.runIfWaitingForDebugger', {}, p.sessionId); break; }
      names.set(p.sessionId, `${t.type}${[...names.values()].filter((n) => n.startsWith(t.type)).length || ''}`);
      say('+', names.get(p.sessionId), short(t.url), p.waitingForDebugger ? '(waiting)' : '');
      for (const x of ['Network.enable', 'Runtime.enable', 'Log.enable']) send(x, {}, p.sessionId);
      send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: PAUSE, flatten: true }, p.sessionId);
      if (t.type === 'service_worker') send('ServiceWorker.enable', {}, p.sessionId);
      send('Runtime.runIfWaitingForDebugger', {}, p.sessionId); break;
    }
    case 'Target.detachedFromTarget': if (names.has(p.sessionId)) say('-', names.get(p.sessionId)); break;
    case 'Network.requestWillBeSent': reqs.set(key, { u: short(p.request.url), t: Date.now(), n: 0 }); say(s, '>', short(p.request.url)); break;
    case 'Network.responseReceived': if (r) say(s, '<', p.response.status, r.u, `${Date.now() - r.t} ms`, p.response.fromServiceWorker ? 'BY SERVICE WORKER' : '', p.response.protocol || ''); break;
    case 'Network.dataReceived': if (r) { r.n += p.dataLength; if (Date.now() - (r.last || r.t) > 3000) say(s, '…', r.u, `silent for ${Date.now() - (r.last || r.t)} ms, now ${r.n} bytes`); r.last = Date.now(); } break;
    case 'Network.loadingFinished': if (r) { say(s, 'done', r.u, r.n, 'bytes', `${Date.now() - r.t} ms`); reqs.delete(key); } break;
    case 'Network.loadingFailed': if (r) { say(s, 'FAILED', r.u, p.errorText, p.canceled ? 'cancelled' : '', `after ${Date.now() - r.t} ms, ${r.n} bytes`); reqs.delete(key); } break;
    case 'Runtime.consoleAPICalled': say(s, 'console', p.type, p.args.map((a) => a.value || a.description || '').join(' ').slice(0, 200)); break;
    case 'Runtime.exceptionThrown': say(s, 'ERROR', JSON.stringify(p.exceptionDetails).slice(0, 300)); break;
    case 'Log.entryAdded': say(s, 'log', p.entry.level, (p.entry.text || '').slice(0, 200)); break;
    case 'ServiceWorker.workerVersionUpdated': for (const v of p.versions) say('SERVICE WORKER', v.versionId, 'is', v.runningStatus, v.status, v.controlledClients ? v.controlledClients.length + ' pages' : ''); break;
    case 'ServiceWorker.workerErrorReported': say('SERVICE WORKER ERROR', JSON.stringify(p.errorMessage).slice(0, 300)); break;
    default:
  }
};
const { targetInfos } = await send('Target.getTargets');
let t = targetInfos.find((x) => x.type === 'page');
if (!t) t = { targetId: (await send('Target.createTarget', { url: 'about:blank' })).targetId };
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: PAUSE, flatten: true }); // service workers belong to the browser, not to the page
page = seen.get(t.targetId) || (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId; seen.set(t.targetId, page); names.set(page, 'page');
for (const x of ['Page.enable', 'Network.enable', 'Runtime.enable', 'Log.enable', 'ServiceWorker.enable']) await send(x, {}, page);
await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: PAUSE, flatten: true }, page);
if (process.env.NO_SW) await send('Page.addScriptToEvaluateOnNewDocument', { source: "delete Navigator.prototype.serviceWorker" }, page);
say('opening', url); send('Page.navigate', { url }, page);
let was = '', ready = 0;
for (let i = 0; i < +seconds * 2; i++) {
  await new Promise((r) => setTimeout(r, 500));
  const r = await Promise.race([send('Runtime.evaluate', { expression: "(document.getElementById('engine-text')||{}).textContent + (navigator.serviceWorker ? (navigator.serviceWorker.controller ? ' [controlled]' : ' [free]') : ' [no sw]')" }, page), new Promise((x) => setTimeout(x, 4000, null))]);
  const text = r ? r.result && r.result.value : 'the page does not answer';
  if (text !== was) { say('SCREEN', text); was = text; }
  if (/Ready/.test(text) && !ready) { ready = Date.now(); say('READY'); } if (ready && Date.now() - ready > 8000) break;
}
for (const r of reqs.values()) say('STILL OPEN', r.u, r.n, 'bytes after', Date.now() - r.t, 'ms');
process.exit(0);
