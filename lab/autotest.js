/* Drives the app like a person would, minus the photo picker: waits for "Ready", hands it photos, waits for the
 * results, then keeps the page open for a while (the iOS 26 crash comes seconds AFTER the work). Old syntax on purpose.
 * Options in the address: n = how many photos, ext = jpg|heic, hold = seconds to stay open at the end, wait = max seconds,
 * early = 1: hands over the photos while the models are still coming. More photos than there are: the same ones again.
 * all = 1: wait until every scanner is ready (for timing). The app's own test switches (mode, lanes, runtime) work too.
 * hand = 1: a robot uses the app from outside (lab/hand.py, lab/robot); this only writes down what the page sees. */
(function () {
  var LAB = window.__lab, q = LAB.q, log = LAB.log;
  var N = parseInt(q.n || '8', 10), HOLD = parseInt(q.hold || '45', 10), WAIT = parseInt(q.wait || '240', 10);
  var crew = 0, last = '', started = Date.now(), phase = 'start', tScan = 0;

  function app() { return window.__ab3ath; }
  function every(ms, fn) { var id = setInterval(function () { if (fn() === false) clearInterval(id); }, ms); }
  /** Who was found: everybody's face, small, with the photos they are in. */
  function who() {
    var S = app().S, seen = [];
    S.instances.forEach(function (i) { var g = S.byInstance.get(i.id); if (g && seen.indexOf(g) < 0) seen.push(g); });
    seen.sort(function (a, b) { return b.photos.size - a.photos.size; }).slice(0, 12).forEach(function (g, k) {
      g.members.slice(0, 1).concat(g.members.filter(function (m) { return m.avatarUrl; }).slice(-2)).forEach(function (m, n) {
        if (!m.avatarUrl) return;
        var img = new Image(); img.src = m.avatarUrl;
        img.onload = function () { var c = document.createElement('canvas'); c.width = c.height = 96; c.getContext('2d').drawImage(img, 0, 0, 96, 96); log('who', { k: k, n: n, photos: g.photos.size, sightings: g.members.length, faces: g.faces.length, pic: c.toDataURL('image/jpeg', 0.8) }); };
      });
    });
  }
  /** When the photos can be seen in their tiles. */
  function eyes(n) {
    var from = Date.now(), want = n > 60 ? [1, 12, 24, n / 2, n - 4] : [1, Math.ceil(n / 2), n > 20 ? n - 4 : n], eye = setInterval(function () {
      var i = document.querySelectorAll('#scan-grid .t img, #scan-grid .t canvas'), k = 0, wide = 0; for (var j = 0; j < i.length; j++) if (i[j].naturalWidth || i[j].width) { k++; wide = i[j].naturalWidth || i[j].width; }
      while (want.length && k >= want[0]) log('visible', { n: want.shift(), of: n, after: Date.now() - from, wide: wide, turned: (i[0].naturalHeight || i[0].height) > (i[0].naturalWidth || i[0].width), scanned: window.__ab3ath ? window.__ab3ath.S.scan.done : null });
      if (q.look && k >= 24) { clearInterval(eye); log('done', { ok: true, why: 'seen', loads: LAB.load }); } // look = 1: only until 24 are on the screen
      if (!want.length) clearInterval(eye);
    }, 100);
  }
  function text(id) { var e = document.getElementById(id); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; }

  // heartbeat: proves the page is alive, and shows the last thing it did before dying
  every(2000, function () { log('alive', phase + ' | ' + text('engine-text') + ' | ' + text('scan-title') + ' ' + text('scan-done') + '/' + text('scan-total')); });

  /** Every photo read six times in a row, the next three by two readers at once, the rest once and then again and again over a minute. */
  function reads(files) {
    var t0 = Date.now(), out = files.map(function () { return ''; });
    function one(i) { return files[i].arrayBuffer().then(function (b) { out[i] += b.byteLength === files[i].size ? '.' : 's'; }, function (err) { out[i] += err.name === 'NotReadableError' ? 'X' : '?' + err.name; }); }
    function later(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
    function row(i, n) { return n ? one(i).then(function () { return row(i, n - 1); }) : Promise.resolve(); }
    var line = Promise.resolve();
    files.forEach(function (f, i) { line = line.then(function () { return i < 3 ? row(i, 6) : i < 6 ? Promise.all([one(i), one(i)]) : one(i); }); });
    line = line.then(function () { log('reads', { after: Date.now() - t0, out: out.slice() }); });
    [2000, 10000, 20000, 30000].forEach(function (ms) {
      line = line.then(function () { return later(ms); }).then(function () { return files.reduce(function (p, f, i) { return p.then(function () { return one(i); }); }, Promise.resolve()); })
        .then(function () { log('reads', { after: Date.now() - t0, out: out.slice() }); });
    });
    line.then(function () { log('done', { ok: true, why: 'reads', loads: LAB.load }); });
  }

  if (q.hand) {
    var asked = 0, came = 0, seen = {}, once = function (kind, data) { if (!seen[kind]) { seen[kind] = 1; log(kind, data()); } };
    phase = 'by hand';
    window.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('button');
      if (b && b.id === 'pick') asked = Date.now();
      if (b) log('tapped', (b.getAttribute('aria-label') || b.textContent).replace(/\s+/g, ' ').trim().slice(0, 80));
    }, true);
    window.addEventListener('change', function (e) { // before the app hears it, and empties the list
      if (e.target.id !== 'picker') return;
      var f = Array.prototype.slice.call(e.target.files || []); came = Date.now(); seen.scanned = seen.copies = 0;
      eyes(f.length);
      log('picked', { n: f.length, asked: asked, at: came, files: f.map(function (x) { return [x.name, x.type, x.size, x.lastModified]; }) });
      if (q.reads) { e.stopImmediatePropagation(); reads(f); } // reads = 1: not the app, only: when does a chosen photo stop being readable
    }, true);
    if (navigator.share) {
      var share = navigator.share;
      navigator.share = function (d) {
        var t = Date.now(), p = share.call(navigator, d);
        log('share', { files: (d.files || []).map(function (x) { return [x.name, x.type, x.size]; }) });
        p.then(function () { log('shared', { ms: Date.now() - t }); }, function (err) { log('share-ended', { ms: Date.now() - t, why: String(err) }); });
        return p;
      };
    }
    // where a button is, for a browser that does not name what is in the page: its middle, and the size of the page on screen
    var told = 0, last = {}, place = function (what, e) {
      var b = e && e.getBoundingClientRect(), at = b && b.width ? [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2), window.innerWidth, window.innerHeight, window.devicePixelRatio] : null;
      if (at && String(at) !== last[what]) { last[what] = String(at); log('place', { what: what, at: at }); }
    };
    var note = function (kind, data) { if (data && String(data) !== last[kind]) { last[kind] = String(data); log(kind, data); } };
    every(250, function () {
      var a = app(), S = a && a.S;
      if (!S) return;
      for (; S.log && told < S.log.length; told++) log('note', S.log[told]); // the app's own report
      if (S.engine.state === 'ready') { place('pick', document.getElementById('pick')); once('ready', function () { return S.engine.stats; }); }
      if (S.screen !== 'results' || S.scan.running || !S.photos.length) return;
      place('send', document.querySelector('.pill:not(.done)'));
      var r = document.querySelector('#people-list .row'), toast = document.getElementById('toast');
      note('row', r && [r.querySelector('.meta').textContent, r.querySelector('.pill').textContent, toast.classList.contains('show') ? toast.textContent : '']);
      once('scanned', function () { if (q.who) try { who(); } catch (e) { log('who', String(e)); } var r = report(true, ''); r.sinceCame = Date.now() - came; return r; });
      if (S.photos.every(function (p) { return p.shareFile; })) once('copies', function () { return { ms: Date.now() - came, sends: report(true, '').sends }; });
    });
    return;
  }

  // a second load means the page was killed: say so, do not start the work again and again
  if (LAB.load > 2) { log('gave-up', 'page loaded ' + LAB.load + ' times'); log('done', { ok: false, why: 'reload loop', loads: LAB.load }); phase = 'stopped'; return; }
  if (LAB.load === 2) log(LAB.left ? 'opened-again' : 'RELOADED', LAB.left ? 'the page was opened a second time' : 'the page died and the browser reloaded it');

  function getPhotos(cb) {
    var x = new XMLHttpRequest();
    x.open('GET', '/lab/photos.json' + (q.ext ? '?ext=' + q.ext : ''), true);
    x.onload = function () {
      var names = JSON.parse(x.responseText).slice(0, N), files = [], left = names.length;
      if (!left) { cb([]); return; }
      names.forEach(function (nm, i) {
        var y = new XMLHttpRequest();
        y.open('GET', '/lab/photos/' + nm, true); y.responseType = 'blob';
        y.onload = function () {
          var type = /heic$/.test(nm) ? 'image/heic' : /png$/.test(nm) ? 'image/png' : 'image/jpeg';
          files[i] = new File([y.response], nm, { type: type });
          if (--left === 0) cb(files);
        };
        y.onerror = function () { log('photo-failed', nm); if (--left === 0) cb(files.filter(Boolean)); };
        y.send();
      });
    };
    x.send();
  }

  function report(ok, why) {
    var a = app(), S = a && a.S, r = { ok: ok, why: why, loads: LAB.load, seconds: Math.round((Date.now() - started) / 1000) };
    if (S) {
      var main = (S.groups || []).filter(function (g) { return g.photos.size > 1 && !g.faceless; });
      r.way = S.engine.way || S.engine.mode; r.engine = S.engine.stats; r.photos = S.photos.length; r.badPhotos = S.photos.filter(function (p) { return p.error; }).length;
      r.faces = S.instances.filter(function (i) { return i.face; }).length; r.bodies = S.instances.filter(function (i) { return i.body; }).length;
      r.groups = S.groups.length; r.main = main.map(function (g) { return g.photos.size; }).sort(function (x, y) { return y - x; });
      r.scanMs = S.scan.lastMs && Math.round(S.scan.lastMs); r.perPhoto = S.scan.lastMs && Math.round(S.scan.lastMs / S.scan.lastN);
      r.firstError = (S.photos.filter(function (p) { return p.error; })[0] || {}).error;
      try { r.title = text('results-title'); } catch (e) { /* no title */ }
      var kinds = {}; S.photos.forEach(function (p) { var k = p.file.type + ' > ' + (p.shareFile ? p.shareFile.type : 'not yet'); kinds[k] = (kinds[k] || 0) + 1; }); r.sends = kinds; // originals from an iPhone become JPEG copies
    }
    return r;
  }

  // the app's own notes (Settings > report), as they come: they say why a scanner stopped
  var told = [];
  every(500, function () {
    var a = app(), list = a && a.S && a.S.log;
    if (!list) return;
    for (var i = 0; i < list.length; i++) if (told.indexOf(list[i]) < 0) { told.push(list[i]); log('note', list[i]); }
  });

  var tries = 0;
  every(250, function () {
    var a = app();
    if (!a) {
      if (++tries === 80) log('app-missing', 'app.js has not started after 20 s');
      if (Date.now() - started > WAIT * 1000) { log('done', report(false, 'app never started')); return false; }
      return;
    }
    var S = a.S, e = S.engine, now = e.state + ' ' + e.pct + '% | ' + text('engine-text');
    if (now !== last && (e.state !== 'loading' || e.pct % 20 === 0)) { last = now; log('engine', now + (e.error ? ' | ' + e.error : '')); }
    var up = e.crew ? e.crew.filter(function (l) { return l.ready; }).length : 1;
    if (up !== crew) { crew = up; if (e.crew) log('scanners', up + ' of ' + e.lanes + ' ready'); }
    if (phase === 'start' && (e.state === 'ready' || (q.early && e.on && e.on.photo)) && (!q.all || !e.crew || e.mode !== 'cpu' || up >= e.lanes)) {
      phase = 'photos';
      log('ready', e.stats);
      if (e.on && e.on.photo) { // how long each photo took, not only the average
        var tell = e.on.photo;
        e.on.photo = function (p, m) { log('photo', { id: p.id, kb: Math.round(p.file.size / 1000), error: m.error, t: m.result && m.result.timing }); return tell(p, m); };
      }
      getPhotos(function (files) {
        for (var k = 0, have = files.length; have && files.length < N; k++) files.push(new File([files[k % have]], files.length + '-' + files[k % have].name, { type: files[k % have].type, lastModified: 1e12 + files.length * 1000 }));
        log('photos', files.length + ' photos, ' + Math.round(files.reduce(function (s, f) { return s + f.size; }, 0) / 1e5) / 10 + ' MB');
        phase = 'scan'; tScan = Date.now();
        eyes(files.length); a.scanFiles(files);
      });
    }
    if (phase === 'scan' && S.screen === 'results' && !S.scan.running) {
      phase = 'hold';
      log('scanned', report(true, ''));
      if (q.who) try { who(); } catch (e3) { log('who', String(e3)); }
      try { log('report', a.reportText()); } catch (e2) { log('report', String(e2)); }
      var t0 = Date.now(), all = function () { return S.photos.every(function (p) { return p.shareFile; }); };
      every(200, function () { if (!all()) return; var r = report(true, ''); log('copies', { ms: Date.now() - t0, sends: r.sends }); return false; });
      setTimeout(function () { phase = 'finished'; log('done', report(all(), all() ? 'stayed open ' + HOLD + ' s after the scan' : 'photos not ready to send')); }, HOLD * 1000);
    }
    if (phase === 'scan' && Date.now() - tScan > 3000 && !S.scan.running && S.screen !== 'results' && S.screen !== 'scan') {
      phase = 'finished';
      setTimeout(function () { log('done', report(false, 'the app gave up and went back to the start')); }, 1200);
      return false;
    }
    if (phase !== 'hold' && phase !== 'finished' && Date.now() - started > WAIT * 1000) {
      phase = 'finished';
      log('done', report(false, 'timed out in phase ' + phase + ', engine ' + e.state + ' ' + (e.error || '')));
      return false;
    }
    if (phase === 'finished') return false;
  });
})();
