"""Draws packaging/icon.ico (a person standing in front of a landscape) for BackgroundStudio.exe."""
from pathlib import Path

from PIL import Image, ImageDraw

S = 256
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle((8, 8, S - 8, S - 8), radius=56, fill=255)

# sky to sunset gradient
bg = Image.new("RGBA", (S, S))
px = bg.load()
for y in range(S):
    t = y / (S - 1)
    r = int(109 + (255 - 109) * t * 0.8)
    g = int(139 + (178 - 139) * t)
    b = int(255 - (255 - 120) * t)
    for x in range(S):
        px[x, y] = (r, g, b, 255)
d = ImageDraw.Draw(bg)
d.polygon([(8, 200), (80, 120), (130, 170), (190, 100), (248, 170), (248, 248), (8, 248)], fill=(46, 125, 79, 255))
# person
d.ellipse((104, 70, 152, 118), fill=(255, 255, 255, 255))
d.rounded_rectangle((92, 122, 164, 232), radius=30, fill=(255, 255, 255, 255))
img.paste(bg, (0, 0), mask)

out = Path(__file__).resolve().parent / "icon.ico"
img.save(out, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("icon:", out)
