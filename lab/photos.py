"""Fetches the lab's test photos: 17 public-domain NASA photos of one event (same people, same clothes, up to 45 megapixels)
from Wikimedia Commons. jpg/ gets 10-megapixel copies, big/ gets a few originals. Slow on purpose, and cached between runs."""
import json, os, sys, time, urllib.parse, urllib.request
out = sys.argv[1]
UA = {'User-Agent': 'device-lab/1.0 (automated test; generic client)'}
os.makedirs(out + '/jpg', exist_ok=True); os.makedirs(out + '/big', exist_ok=True)
def get(u):
    for k in range(6):
        try: return urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=90).read()
        except Exception as e:
            print('retry', k, e, file=sys.stderr); time.sleep(8 * (k + 1))
    raise SystemExit('could not fetch ' + u)
def listing(width):
    q = dict(action='query', format='json', formatversion=2, generator='categorymembers', gcmtitle='Category:SpaceX Crew-2', gcmtype='file',
             gcmlimit=200, prop='imageinfo', iiprop='url|size|extmetadata', iiextmetadatafilter='LicenseShortName', iiurlwidth=width)
    pages = json.loads(get('https://commons.wikimedia.org/w/api.php?' + urllib.parse.urlencode(q)))['query']['pages']
    keep = [p for p in pages if 'nhq20220606' in p['title'].lower() and p['title'].startswith('File:Nasa-leadership')]
    for p in keep:
        lic = p['imageinfo'][0]['extmetadata']['LicenseShortName']['value']
        assert 'public domain' in lic.lower(), (p['title'], lic)
    return sorted(keep, key=lambda p: p['title'][p['title'].lower().index('nhq'):][:15])
pages = listing(3840)
print(len(pages), 'photos')
for i, p in enumerate(pages):
    f = f'{out}/jpg/{i:02d}.jpg'
    if not os.path.exists(f):
        ii = p['imageinfo'][0]
        open(f, 'wb').write(get(ii.get('thumburl') or ii['url'])); time.sleep(3)
    print(f, os.path.getsize(f))
for i in (10, 12, 15):
    f = f'{out}/big/{i:02d}.jpg'
    if i < len(pages) and not os.path.exists(f):
        open(f, 'wb').write(get(pages[i]['imageinfo'][0]['url'])); time.sleep(3)
    print(f, os.path.getsize(f))
