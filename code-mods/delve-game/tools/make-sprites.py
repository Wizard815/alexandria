#!/usr/bin/env python3
"""Makes the game's 30 hero looks (looks.png, 10 x 3) and 20 foe looks (foes.png, 10 x 2) from Kenney's Tiny Dungeon
(CC0) by recolouring its 12 heroes and 9 monsters, so every look matches the tiles. Run after changing the lists below;
the PNGs are committed. Needs Pillow. The look numbers are what Alexandria stores, so only add to the end of a list."""
import colorsys
import os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SHEET = os.path.join(HERE, '..', 'game', 'assets', 'tiny-dungeon', 'tilemap_packed.png')
OUT = os.path.join(HERE, '..', 'game', 'assets', 'sprites')

# the Tiny Dungeon colour ramps a hero is drawn with
CLOTH = [(189, 108, 74), (118, 59, 54)]                 # brown cloth, leather and hair
SKIN = [(247, 194, 130), (225, 154, 101), (234, 165, 108)]
STEEL = [(192, 203, 220), (139, 155, 180), (82, 96, 124)]
ROBE = [(155, 76, 163), (209, 118, 208)]                # the wizard's and the bard's purple
HOOD = [(37, 149, 106), (67, 225, 179)]                 # the ranger's green

RAMPS = {
    'red': [(196, 60, 52), (122, 36, 42)], 'blue': [(72, 112, 200), (40, 60, 128)], 'green': [(58, 148, 88), (30, 88, 60)],
    'black': [(78, 78, 96), (44, 44, 60)], 'gold': [(222, 172, 70), (150, 100, 40)], 'white': [(222, 222, 232), (150, 150, 172)],
    'teal': [(48, 160, 170), (28, 92, 110)], 'plum': [(140, 60, 110), (86, 36, 70)],
}
SKINS = {
    'tan': [(208, 144, 92), (172, 108, 66), (188, 124, 78)], 'brown': [(146, 94, 62), (108, 66, 46), (124, 80, 54)],
    'pale': [(250, 222, 196), (226, 182, 160), (238, 200, 176)], 'green': [(150, 196, 100), (104, 150, 72), (126, 172, 86)],
    'grey': [(170, 176, 190), (124, 130, 148), (146, 152, 168)],
}
METALS = {'gold': [(240, 204, 96), (200, 150, 60), (140, 96, 40)], 'dark': [(120, 122, 138), (84, 86, 102), (54, 54, 70)],
          'bronze': [(214, 150, 96), (168, 104, 62), (112, 66, 44)]}
ROBES = {'blue': [(72, 112, 200), (124, 170, 240)], 'red': [(188, 50, 50), (240, 112, 100)], 'green': [(37, 149, 106), (67, 225, 179)],
         'black': [(60, 60, 80), (110, 110, 140)], 'gold': [(200, 150, 50), (244, 210, 110)]}
HOODS = {'red': [(188, 50, 50), (240, 112, 100)], 'blue': [(72, 112, 200), (124, 170, 240)], 'brown': [(150, 96, 60), (200, 140, 90)],
         'purple': [(155, 76, 163), (209, 118, 208)]}

# 30 hero looks: (Tiny Dungeon tile, cloth, skin, metal, robe, hood); None keeps the tile's own colours
LOOKS = [
    (84, None, None, None, None, None), (85, None, None, None, None, None), (86, None, None, None, None, None),
    (87, None, None, None, None, None), (88, None, None, None, None, None), (96, None, None, None, None, None),
    (97, None, None, None, None, None), (98, None, None, None, None, None), (99, None, None, None, None, None),
    (100, None, None, None, None, None), (111, None, None, None, None, None), (112, None, None, None, None, None),
    (84, None, 'brown', None, 'blue', None), (84, None, 'pale', None, 'red', None), (85, 'red', 'tan', None, None, None),
    (85, 'blue', 'brown', None, None, None), (86, 'teal', 'tan', None, None, None), (87, 'black', 'pale', 'gold', None, None),
    (88, 'green', 'brown', None, None, None), (88, 'plum', 'pale', None, None, None), (96, None, None, 'gold', None, None),
    (97, 'red', 'brown', 'dark', None, None), (98, 'blue', 'tan', None, None, None), (99, 'gold', 'brown', None, 'green', None),
    (99, 'black', 'pale', None, 'red', None), (100, 'green', 'tan', 'bronze', None, None), (111, 'blue', 'brown', None, None, None),
    (112, 'black', 'tan', None, None, 'red'), (112, None, 'brown', None, None, 'purple'), (98, 'red', 'green', 'bronze', None, None),
]

# 20 foe looks: (tile, hue shift in degrees, cloth, skin, metal, robe) - the numbers rules.mjs's default foes use
FOES = [
    (123, 0, None, None, None, None), (123, 0, 'black', None, None, None), (120, 0, None, None, None, None), (120, 250, None, None, None, None),
    (122, 0, None, None, None, None), (122, 330, None, None, None, None), (108, 0, None, None, None, None), (108, 200, None, None, None, None),
    (121, 0, None, None, None, None), (110, 0, None, None, None, None),
    (85, 0, 'black', 'green', None, None), (87, 0, 'black', 'green', 'dark', None), (88, 0, 'black', 'tan', None, None),
    (111, 0, 'red', 'pale', None, None), (124, 0, None, None, None, None), (109, 0, None, None, None, None), (110, 260, None, None, None, None),
    (92, 0, None, None, None, None), (84, 0, None, 'grey', None, 'black'), (96, 0, 'red', None, 'dark', None),
]


def tile(sheet, i):
    x, y = (i % 12) * 16, (i // 12) * 16
    return sheet.crop((x, y, x + 16, y + 16))


def swap(img, frm, to):
    if not to:
        return
    px = img.load()
    for y in range(img.height):
        for x in range(img.width):
            p = px[x, y]
            if p[3] and p[:3] in frm:
                c = to[frm.index(p[:3])] if frm.index(p[:3]) < len(to) else to[-1]
                px[x, y] = (*c, p[3])


def hue(img, deg):
    if not deg:
        return
    px = img.load()
    for y in range(img.height):
        for x in range(img.width):
            r, g, b, a = px[x, y]
            if not a:
                continue
            h, l, s = colorsys.rgb_to_hls(r / 255, g / 255, b / 255)
            if s < 0.25 or (r, g, b) == (63, 38, 49):
                continue
            r2, g2, b2 = colorsys.hls_to_rgb((h + deg / 360) % 1, l, s)
            px[x, y] = (round(r2 * 255), round(g2 * 255), round(b2 * 255), a)


def look(sheet, t, cloth, skin, metal, robe, hood, shift=0):
    img = tile(sheet, t).copy()
    hue(img, shift)
    swap(img, CLOTH, RAMPS.get(cloth))
    swap(img, SKIN, SKINS.get(skin))
    swap(img, STEEL, METALS.get(metal))
    swap(img, ROBE, ROBES.get(robe))
    swap(img, HOOD, HOODS.get(hood))
    return img


def main():
    sheet = Image.open(SHEET).convert('RGBA')
    os.makedirs(OUT, exist_ok=True)
    out = Image.new('RGBA', (160, 48), (0, 0, 0, 0))
    for i, (t, cloth, skin, metal, robe, hood) in enumerate(LOOKS):
        out.paste(look(sheet, t, cloth, skin, metal, robe, hood), ((i % 10) * 16, (i // 10) * 16))
    out.save(os.path.join(OUT, 'looks.png'))
    foes = Image.new('RGBA', (160, 32), (0, 0, 0, 0))
    for i, (t, shift, cloth, skin, metal, robe) in enumerate(FOES):
        foes.paste(look(sheet, t, cloth, skin, metal, robe, None, shift), ((i % 10) * 16, (i // 10) * 16))
    foes.save(os.path.join(OUT, 'foes.png'))
    print(f'{len(LOOKS)} looks, {len(FOES)} foes -> {OUT}')


if __name__ == '__main__':
    main()
