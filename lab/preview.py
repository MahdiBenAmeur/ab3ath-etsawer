"""lab/preview.py <photo.jpg> ...: puts a small picture into photos, the way cameras do (the test photos come from websites, which
take it out). add(photo, turned=1): the same from Python; turned is the EXIF orientation, 6: the camera was held upright."""
import io, struct, sys
from PIL import Image, ImageOps


def add(data, turned=1, mark=None):
    im = Image.open(io.BytesIO(data)).convert('RGB'); im.thumbnail((512, 512))
    if mark: im = Image.new('RGB', im.size, mark)
    small = io.BytesIO(); im.save(small, 'JPEG', quality=70); small = small.getvalue()
    first = struct.pack('>HHHIHHI', 1, 0x112, 3, 1, turned, 0, 26)              # list 1 at 8, 18 bytes: how the photo is turned
    second = struct.pack('>HHHIIHHIII', 2, 0x201, 4, 1, 56, 0x202, 4, 1, len(small), 0) # list 2 at 26, 30 bytes: where the picture is
    body = b'Exif\0\0' + b'MM\0*' + struct.pack('>I', 8) + first + second + small
    assert len(body) < 65000 and data[:2] == b'\xff\xd8'
    return data[:2] + b'\xff\xe1' + struct.pack('>H', len(body) + 2) + body + data[2:]


if __name__ == '__main__':
    for f in sys.argv[1:]:
        data = open(f, 'rb').read(); open(f, 'wb').write(add(data))
