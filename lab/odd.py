"""Photos stored in every way a phone may store them: eight orientations, wide colours, long notes in front, progressive, tiny, broken."""
import sys, os, struct, io
from PIL import Image
out, src = sys.argv[1], Image.open(sys.argv[2]).convert('RGB'); os.makedirs(out, exist_ok=True)
def s15(v): return struct.pack('>i', round(v * 65536))
def p3():
    def mluc(t): b = t.encode('utf-16-be'); return b'mluc' + bytes(4) + struct.pack('>II', 1, 12) + b'enUS' + struct.pack('>II', len(b), 28) + b
    xyz = lambda *v: b'XYZ ' + bytes(4) + b''.join(s15(x) for x in v)
    para = b'para' + bytes(4) + struct.pack('>HH', 3, 0) + b''.join(s15(x) for x in (2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045))
    tags = [(b'desc', mluc('Display P3')), (b'cprt', mluc('test')), (b'wtpt', xyz(0.9642, 1, 0.82491)), (b'rXYZ', xyz(0.51512, 0.2412, -0.00105)), (b'gXYZ', xyz(0.29198, 0.69225, 0.04189)), (b'bXYZ', xyz(0.1571, 0.06657, 0.78407)), (b'rTRC', para), (b'gTRC', para), (b'bTRC', para)]
    body, table, at = b'', struct.pack('>I', len(tags)), 128 + 4 + 12 * len(tags)
    for k, d in tags: d += bytes(-len(d) % 4); table += k + struct.pack('>II', at + len(body), len(d)); body += d
    size = at + len(body)
    head = struct.pack('>I', size) + bytes(4) + struct.pack('>I', 0x04000000) + b'mntrRGB XYZ ' + struct.pack('>6H', 2026, 1, 1, 0, 0, 0) + b'acsp' + bytes(4 + 4 + 4 + 4 + 8 + 4) + s15(0.9642) + s15(1) + s15(0.8249) + bytes(4 + 16 + 28)
    assert len(head) == 128, len(head)
    return head + table + body
W, H = 4032, 3024
k = max(W / src.width, H / src.height); im = src.resize((round(src.width * k) + 1, round(src.height * k) + 1), Image.BICUBIC).crop((0, 0, W, H))
turn = {1: None, 2: Image.FLIP_LEFT_RIGHT, 3: Image.ROTATE_180, 4: Image.FLIP_TOP_BOTTOM, 5: Image.TRANSPOSE, 6: Image.ROTATE_90, 7: Image.TRANSVERSE, 8: Image.ROTATE_270}
for o, t in turn.items():
    ex = Image.Exif(); ex[0x112] = o; ex[0x10f] = 'Apple'
    (im.transpose(t) if t is not None else im).save(f'{out}/o{o}.jpg', quality=88, subsampling=2, exif=ex)
im.save(f'{out}/p3.jpg', quality=88, subsampling=2, icc_profile=p3())
ex = Image.Exif(); ex[0x112] = 6; b = io.BytesIO(); im.transpose(Image.ROTATE_90).save(b, 'JPEG', quality=88, subsampling=2, exif=ex); b = b.getvalue()
p = 2 + 2 + struct.unpack('>H', b[4:6])[0] if b[2:4] != b'\xff\xe0' else None
if p is None: # JFIF first, then EXIF
    p = 4 + struct.unpack('>H', b[4:6])[0]; p += 2 + struct.unpack('>H', b[p + 2:p + 4])[0]
note = b'\xff\xe1' + struct.pack('>H', 65002) + b'http://ns.adobe.com/xmp/extension/\0' + b'x' * (65000 - 35)
open(f'{out}/notes.jpg', 'wb').write(b[:p] + note * 40 + b[p:]) # 2.6 MB of notes before the picture
im.save(f'{out}/progressive.jpg', quality=88, subsampling=2, progressive=True)
im.convert('L').save(f'{out}/grey.jpg', quality=88)
im.convert('CMYK').save(f'{out}/cmyk.jpg', quality=88)
im.resize((900, 675)).save(f'{out}/small.jpg', quality=88)
im.resize((2560, 1920)).save(f'{out}/five.jpg', quality=88)
im.resize((9000, 2250)).save(f'{out}/panorama.jpg', quality=88)
im.resize((1800, 4000)).save(f'{out}/tall.jpg', quality=88)
im.save(f'{out}/really-a.png.jpg', 'PNG')
for name, size in (('24mp', (5712, 4284)), ('48mp', (8064, 6048))): # iPhone 15 and later, and iPhone Pro in full size
    big = im.resize(size, Image.BICUBIC); big.save(f'{out}/{name}.jpg', quality=88, subsampling=2)
    ex = Image.Exif(); ex[0x112] = 6; big.transpose(Image.ROTATE_90).save(f'{out}/{name}-turned.jpg', quality=88, subsampling=2, exif=ex)
full = open(f'{out}/o1.jpg', 'rb').read(); open(f'{out}/cut-short.jpg', 'wb').write(full[:len(full) // 2]); open(f'{out}/header-only.jpg', 'wb').write(full[:1000]); open(f'{out}/empty.jpg', 'wb').write(b''); open(f'{out}/text.jpg', 'wb').write(b'not a photo at all')
print(len(os.listdir(out)), 'files')
