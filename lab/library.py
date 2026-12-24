"""An iPhone's photo library for the picker robot: 24-megapixel photos of one night, a minute apart, with a camera's grain."""
import sys, os
from PIL import Image
out, src, n = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 24
os.makedirs(out, exist_ok=True)
names = sorted(f for f in os.listdir(src) if f.endswith('.jpg')); W, H = 5712, 4284
grain = Image.effect_noise((W, H), 22).convert('RGB')
for i in range(n):
    im = Image.open(os.path.join(src, names[i % len(names)])).convert('RGB'); k = max(W / im.width, H / im.height)
    im = im.resize((round(im.width * k) + 1, round(im.height * k) + 1), Image.BICUBIC); im = Image.blend(im.crop((0, 0, W, H)), grain, 0.07)
    ex, at = Image.Exif(), f'2026:12:20 22:{i:02d}:10'
    ex[0x10f], ex[0x110], ex[0x112], ex[0x132], ex[0x8769] = 'Apple', 'iPhone 17', 1, at, {0x9003: at, 0x9004: at}
    ex[0x8825] = {1: 'N', 2: (45.0, 0.0, 0.0), 3: 'W', 4: (30.0, 0.0, 0.0)}  # where it was taken: must not end up in the copies
    im.save(f'{out}/{i:02d}.jpg', quality=90, subsampling=2, exif=ex)
print(n, 'photos', sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out)) // n // 1000, 'KB each')
