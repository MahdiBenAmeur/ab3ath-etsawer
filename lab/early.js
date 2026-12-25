/* Runs before anything else in the page. Old-browser syntax on purpose: it must work where the app itself may not. */
(function () {
  var q = {};
  location.search.replace(/[?&]([^=&]+)=?([^&]*)/g, function (_, k, v) { q[k] = decodeURIComponent(v); });
  var LAB = window.__lab = { q: q, run: q.lab || '?', t0: Date.now(), errors: [] };
  var n = 0;
  LAB.log = function (kind, data) {
    try {
      var line = JSON.stringify({ run: LAB.run, load: LAB.load, n: n++, t: Date.now() - LAB.t0, ms: Date.now(), kind: kind, data: data });
      (function send(tries) { // a lost line once looked like a page that never finished
        var x = new XMLHttpRequest();
        x.open('POST', '/lab/log', true);
        x.onerror = function () { if (tries < 5) setTimeout(function () { send(tries + 1); }, 1000); };
        x.send(line);
      })(0);
    } catch (e) { /* nothing more to do */ }
  };
  // how many times this page has loaded in this run: 2 or more means the browser killed and reloaded it
  try {
    var key = 'lab:loads:' + LAB.run;
    LAB.load = 1 + (parseInt(localStorage.getItem(key), 10) || 0);
    localStorage.setItem(key, String(LAB.load));
    // a page that is left or opened again says goodbye; one that dies does not
    LAB.left = localStorage.getItem(key + ':left') === '1';
    localStorage.removeItem(key + ':left');
    window.addEventListener('pagehide', function () { try { localStorage.setItem(key + ':left', '1'); } catch (e) { /* no storage */ } });
    window.addEventListener('pageshow', function () { try { localStorage.removeItem(key + ':left'); } catch (e) { /* no storage */ } });
  } catch (e) { LAB.load = -1; }
  window.addEventListener('error', function (e) {
    LAB.log('page-error', (e.message || 'resource failed: ' + (e.target && (e.target.src || e.target.href))) + ' @ ' + (e.filename || '') + ':' + (e.lineno || ''));
  }, true);
  window.addEventListener('unhandledrejection', function (e) { LAB.log('unhandled', String(e.reason && (e.reason.stack || e.reason.message) || e.reason)); });
  var ce = console.error, cw = console.warn;
  console.error = function () { LAB.log('console.error', Array.prototype.slice.call(arguments).map(String).join(' ').slice(0, 600)); ce.apply(console, arguments); };
  console.warn = function () { LAB.log('console.warn', Array.prototype.slice.call(arguments).map(String).join(' ').slice(0, 400)); cw.apply(console, arguments); };

  function has(f) { try { return !!f(); } catch (e) { return false; } }
  function simd() { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); }
  LAB.log('page', {
    ua: navigator.userAgent, left: !!LAB.left, isolated: window.crossOriginIsolated, secure: window.isSecureContext,
    gpu: has(function () { return navigator.gpu; }), sw: has(function () { return navigator.serviceWorker; }),
    controlled: has(function () { return navigator.serviceWorker.controller; }),
    offscreen: typeof OffscreenCanvas, cib: typeof createImageBitmap, sab: typeof SharedArrayBuffer,
    wasm: typeof WebAssembly, simd: has(simd), jspi: has(function () { return WebAssembly.Suspending; }),
    cores: navigator.hardwareConcurrency, ram: navigator.deviceMemory, share: has(function () { return navigator.canShare; }),
    imageDecoder: typeof ImageDecoder, screen: screen.width + 'x' + screen.height + '@' + window.devicePixelRatio
  });
  if (window.fetch) fetch('/lab/rest?run=' + encodeURIComponent(LAB.run), { headers: { Range: 'bytes=5-' }, cache: 'no-store' }).catch(function (e) { LAB.log('rest', String(e)); });
  if (navigator.gpu) {
    navigator.gpu.requestAdapter().then(function (a) {
      if (!a) { LAB.log('gpu', 'no adapter'); return; }
      var i = a.info || {}, f = [];
      a.features.forEach(function (x) { f.push(x); });
      LAB.log('gpu', { vendor: i.vendor, arch: i.architecture, device: i.device, desc: i.description, fallback: a.isFallbackAdapter,
        f16: a.features.has('shader-f16'), features: f.join(','), maxBuffer: a.limits.maxBufferSize, maxBinding: a.limits.maxStorageBufferBindingSize,
        invocations: a.limits.maxComputeInvocationsPerWorkgroup, wgStorage: a.limits.maxComputeWorkgroupStorageSize, buffers: a.limits.maxStorageBuffersPerShaderStage });
    }, function (e) { LAB.log('gpu', 'requestAdapter failed: ' + e); });
  }
})();
