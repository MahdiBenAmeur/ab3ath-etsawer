"""OLD=1 opens photos as Chromes before 2024 do. fitget.py <out> <set>...: everybody the app finds, with face fingerprint and body box."""
import asyncio, json, os, sys, time
OUT, SETS = sys.argv[1], sys.argv[2:]; sys.argv = ['x', 'chromium']
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flow as F
from playwright.async_api import async_playwright
GET = """() => { const S = window.__ab3ath.S; return S.instances.map(i => ({ p: S.photos.findIndex(x => x.id === i.photoId), face: i.face && { d: [...i.face.desc].map(v => +v.toFixed(5)), q: i.face.q, s: i.face.score, w: i.face.box[2], box: [...i.face.box] }, body: i.body && { box: [...i.body.box], e: [...i.body.emb].map(v => +v.toFixed(5)), cast: i.body.cast } })); }"""
async def main():
    async with async_playwright() as pw:
        b = await pw.chromium.launch()
        for st in SETS:
            t = time.time()
            async with F.Phone(b, service_workers='block') as p:
                if os.environ.get('OLD'):
                    async def old(route):
                        a = await route.fetch(); t = await a.text(); x = "const REDUCES = typeof ImageDecoder"; assert x in t; await route.fulfill(response=a, body=t.replace(x, "const REDUCES = false && typeof ImageDecoder"))
                    await p.ctx.route('**/engine/worker.js*', old)
                await p.open('?mode=cpu&lanes=3'); files = p.files(st); await p.pick(files); await p.done(600000); rows = await p.js(GET)
                json.dump({'files': [str(f) for f in files], 'rows': rows}, open(f'{OUT}/{st}.json', 'w')); print(st, len(files), 'photos', len(rows), 'people', round(time.time() - t), 's', flush=True)
        await b.close()
asyncio.run(main())
