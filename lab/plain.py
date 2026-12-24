"""lab/plain.py <folder> <how many>: photos with nobody in them (soft colours). Everyone gets those, so everyone has more photos."""
import os, sys
from PIL import Image
os.makedirs(sys.argv[1], exist_ok=True)
for i in range(int(sys.argv[2])):
    a = Image.linear_gradient('L').resize((4032, 3024)).rotate(180 * (i % 2)); b = Image.linear_gradient('L').rotate(90).resize((4032, 3024))
    Image.merge('RGB', [(a, b, a), (b, a, a), (a, a, b), (b, b, a), (a, b, b), (b, a, b)][i % 6]).save(f'{sys.argv[1]}/plain{i}.jpg', quality=90)
