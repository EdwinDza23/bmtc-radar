# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy", "pillow"]
# ///
"""Bakes public/textures/facades.webp: 16 wall modules, each one window bay wide and one floor high.

Run with `uv run scripts/build_facade_atlas.py`. The modules follow common Bengaluru construction but
are representative: no source photographs the walls of the real buildings.

Left half: sRGB colour. Right half: normal x, normal y, and what the surface is (0 painted wall that
takes the building's own colour, 0.5 a fixed colour, 1 glass). Modules run left to right, top to bottom.
"""

from pathlib import Path

import numpy as np
from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "public/textures/facades.webp"
SIZE = 512  # drawn at twice the stored size
STORED = 256
PAINT, FIXED, GLASS = 0.0, 0.5, 1.0
rng = np.random.default_rng(77)
YY, XX = np.mgrid[0:SIZE, 0:SIZE] / SIZE


def noise(cells_x, cells_y=None, octaves=4):
    """Tileable value noise in 0..1."""
    total, weight, amplitude = np.zeros((SIZE, SIZE)), 0, 1.0
    cells_y = cells_y or cells_x
    for octave in range(octaves):
        nx, ny = cells_x << octave, cells_y << octave
        if max(nx, ny) > SIZE:
            break
        grid = rng.random((ny, nx))
        x, y = XX * nx, YY * ny
        x0, y0 = x.astype(int), y.astype(int)
        fx, fy = x - x0, y - y0
        fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
        g = lambda i, j: grid[(y0 + j) % ny, (x0 + i) % nx]
        total += amplitude * (
            (g(0, 0) * (1 - fx) + g(1, 0) * fx) * (1 - fy) + (g(0, 1) * (1 - fx) + g(1, 1) * fx) * fy
        )
        weight += amplitude
        amplitude *= 0.55
    return total / weight


def blur(values, radius):
    """Gaussian blur that wraps around, like the noise."""
    frequency = np.hypot(np.fft.fftfreq(SIZE)[:, None], np.fft.fftfreq(SIZE)[None])
    kernel = np.exp(-2 * (np.pi * radius * frequency) ** 2)
    return np.fft.ifft2(np.fft.fft2(values) * kernel).real


class Module:
    """Colour, depth in metres (up is out of the wall) and surface kind of one 3.2 m bay. y runs down."""

    def __init__(self):
        plaster = 0.86 + 0.1 * noise(4) + 0.05 * (noise(64, octaves=2) - 0.5)
        self.color = np.repeat(plaster[..., None], 3, 2)
        self.depth = 0.004 * noise(48, octaves=3)
        self.kind = np.full((SIZE, SIZE), PAINT)

    def rect(self, x0, y0, x1, y1, color=None, depth=None, kind=FIXED, grain=0.06):
        box = (slice(round(y0 * SIZE), round(y1 * SIZE)), slice(round(x0 * SIZE), round(x1 * SIZE)))
        if color is not None:
            shade = 1 + grain * (noise(32, octaves=3)[box][..., None] - 0.5) * 2
            self.color[box] = np.asarray(color) * shade
        if depth is not None:
            self.depth[box] = depth
        self.kind[box] = kind
        return box

    def glass(self, x0, y0, x1, y1, depth=-0.12, tint=(0.10, 0.13, 0.15), curtain=0.0):
        box = self.rect(x0, y0, x1, y1, tint, depth, GLASS, grain=0.25)
        if curtain:  # drawn curtains behind the pane
            folds = 0.5 + 0.5 * np.sin(XX[box] * 260 + 3 * noise(8)[box])
            cloth = np.asarray([0.42, 0.38, 0.32]) * (0.7 + 0.3 * folds[..., None])
            self.color[box] = self.color[box] * (1 - curtain) + cloth * curtain
        return box

    def window(self, x0, y0, x1, y1, panes=2, frame=(0.62, 0.62, 0.6), grille=True, curtain=0.0):
        self.rect(x0 - 0.012, y0 - 0.012, x1 + 0.012, y1 + 0.012, frame, -0.06)
        width = (x1 - x0) / panes
        for i in range(panes):
            self.glass(x0 + i * width + 0.008, y0 + 0.01, x0 + (i + 1) * width - 0.008, y1 - 0.01, curtain=curtain if i % 2 == 0 else curtain * 0.4)
        if grille:
            for k in range(1, 9):
                y = y0 + (y1 - y0) * k / 9
                self.rect(x0, y - 0.003, x1, y + 0.003, (0.16, 0.15, 0.14), -0.03)
            for k in range(1, 5):
                x = x0 + (x1 - x0) * k / 5
                self.rect(x - 0.003, y0, x + 0.003, y1, (0.16, 0.15, 0.14), -0.03)
        self.rect(x0 - 0.03, y1 + 0.012, x1 + 0.03, y1 + 0.034, (0.56, 0.54, 0.5), 0.05)  # sill

    def sunshade(self, x0, x1, y, out=0.45):
        self.rect(x0, y, x1, y + 0.03, (0.6, 0.58, 0.54), out, grain=0.2)

    def streaks(self, amount=0.1):
        """Monsoon staining: dark runs that start at ledges and fade downwards."""
        runs = np.clip((noise(24, 1, 5) - 0.52) * 3.2, 0, 1) * (0.35 + 0.65 * noise(6, 2))
        dirt = np.clip((noise(3) - 0.45) * 1.6, 0, 1) * 0.5
        self.color *= (1 - amount * np.clip(runs + dirt, 0, 1) * (self.kind < 0.9))[..., None]

    def finish(self):
        shade = np.ones((SIZE, SIZE))
        # Skylight comes from above: anything under an overhang and inside a recess gets darker
        for step in range(1, 26):
            above = np.roll(self.depth, step * 4, 0)
            above[: step * 4] = self.depth[: step * 4]
            reach = step * 4 / SIZE * 3.2
            shade -= 0.036 * np.clip((above - self.depth) / max(reach, 0.05), 0, 1.2)
        shade -= 0.9 * np.clip(blur(self.depth, 7) - self.depth, 0, 0.35)
        color = self.color * np.clip(shade, 0.22, 1.05)[..., None]
        relief = np.clip(self.depth, -0.3, 0.12)
        relief = blur(relief, 0.8) * SIZE / 3.2
        nx = -(np.roll(relief, -1, 1) - np.roll(relief, 1, 1)) * 0.5
        ny = (np.roll(relief, -1, 0) - np.roll(relief, 1, 0)) * 0.5
        length = np.sqrt(nx**2 + ny**2 + 1)
        data = np.stack([nx / length * 0.5 + 0.5, ny / length * 0.5 + 0.5, self.kind], 2)
        return color, data


def slab_line(m):
    m.rect(0, 0.965, 1, 1, (0.7, 0.68, 0.64), 0.03, grain=0.25)


def plain():
    m = Module()
    slab_line(m)
    m.streaks(0.14)
    return m


def sliding_window():
    m = Module()
    m.window(0.2, 0.3, 0.8, 0.68, 3, curtain=0.5)
    m.sunshade(0.13, 0.87, 0.24)
    slab_line(m)
    m.streaks()
    return m


def wooden_window():
    m = Module()
    m.window(0.3, 0.28, 0.7, 0.7, 2, frame=(0.3, 0.19, 0.12), curtain=0.7)
    m.sunshade(0.22, 0.78, 0.21, 0.5)
    slab_line(m)
    m.streaks(0.13)
    return m


def ventilator():
    m = Module()
    m.window(0.56, 0.25, 0.76, 0.42, 1, grille=False)
    for k in range(5):
        m.rect(0.56, 0.262 + k * 0.03, 0.76, 0.274 + k * 0.03, (0.5, 0.52, 0.52), -0.02)
    for x, c in ((0.2, (0.72, 0.71, 0.68)), (0.27, (0.42, 0.41, 0.39))):
        m.rect(x, 0, x + 0.03, 1, c, 0.1)
        m.rect(x - 0.008, 0.48, x + 0.038, 0.51, c, 0.13)
    slab_line(m)
    m.streaks(0.18)
    return m


def balcony(solid):
    m = Module()
    m.rect(0.05, 0.06, 0.95, 0.95, (0.42, 0.4, 0.37), -0.9)
    m.rect(0.16, 0.22, 0.42, 0.95, (0.27, 0.17, 0.11), -0.86)  # door
    m.window(0.52, 0.3, 0.84, 0.66, 2, grille=True, curtain=0.4)
    if solid:
        m.rect(0.0, 0.66, 1.0, 0.95, None, 0.1, PAINT)
        m.color[round(0.66 * SIZE) : round(0.95 * SIZE)] = 0.9
        m.rect(0.0, 0.64, 1.0, 0.665, (0.62, 0.6, 0.56), 0.14)
    else:
        for k in range(26):
            x = 0.01 + k * 0.0388
            m.rect(x, 0.65, x + 0.008, 0.95, (0.24, 0.25, 0.26), 0.08)
        m.rect(0.0, 0.64, 1.0, 0.655, (0.5, 0.5, 0.5), 0.1)
        m.rect(0.6, 0.69, 0.74, 0.86, (0.55, 0.3, 0.28), 0.1, grain=0.3)  # washing over the rail
        m.rect(0.76, 0.69, 0.86, 0.82, (0.33, 0.42, 0.55), 0.1, grain=0.3)
    m.rect(0, 0.95, 1, 1, (0.64, 0.62, 0.58), 0.12, grain=0.25)
    m.streaks(0.12)
    return m


def window_with_ac():
    m = Module()
    m.window(0.12, 0.3, 0.56, 0.68, 2, curtain=0.5)
    m.sunshade(0.06, 0.62, 0.24)
    m.rect(0.68, 0.5, 0.92, 0.68, (0.78, 0.77, 0.74), 0.3)
    fan = (XX - 0.77) ** 2 + (YY - 0.59) ** 2 < 0.07**2
    m.color[fan] = np.asarray([0.2, 0.2, 0.2]) * (0.8 + 0.4 * (np.sin(YY[fan] * 700) > 0))[..., None]
    m.rect(0.71, 0.68, 0.73, 1, (0.74, 0.73, 0.7), 0.04)
    slab_line(m)
    m.streaks(0.14)
    return m


def ribbon_window():
    m = Module()
    m.rect(0, 0.28, 1, 0.74, (0.35, 0.36, 0.37), -0.04)
    for k in range(3):
        m.glass(k / 3 + 0.008, 0.295, (k + 1) / 3 - 0.008, 0.725, -0.1, (0.09, 0.13, 0.16), curtain=0.25 if k == 1 else 0)
    m.rect(0, 0.96, 1, 1, (0.6, 0.6, 0.6), 0.02)
    m.streaks(0.07)
    return m


def panel_office():
    m = Module()
    m.rect(0, 0, 1, 1, (0.66, 0.68, 0.7), 0.0, grain=0.05)
    for x in (0.0, 0.5):
        m.glass(x + 0.03, 0.2, x + 0.47, 0.84, -0.08, (0.08, 0.13, 0.17))
        m.rect(x + 0.245, 0.2, x + 0.255, 0.84, (0.3, 0.31, 0.32), -0.03)
    for y in (0.0, 0.1, 0.92):
        m.rect(0, y, 1, y + 0.006, (0.36, 0.37, 0.38), -0.015)
    for x in (0.0, 0.496):
        m.rect(x, 0, x + 0.007, 1, (0.36, 0.37, 0.38), -0.015)
    m.streaks(0.05)
    return m


def curtain_wall():
    m = Module()
    m.rect(0, 0, 1, 1, (0.24, 0.26, 0.28), 0.03)
    for i in range(3):
        for y0, y1 in ((0.0, 0.26), (0.26, 1.0)):
            tint = np.asarray([0.07, 0.13, 0.17]) * rng.uniform(0.8, 1.35)
            m.glass(i / 3 + 0.01, y0 + 0.01, (i + 1) / 3 - 0.01, y1 - 0.01, 0.0, tint)
    return m


def shop(open_front):
    m = Module()
    m.rect(0.0, 0.0, 1.0, 0.07, (0.62, 0.6, 0.56), 0.35, grain=0.2)
    sign = (0.62, 0.14, 0.1) if open_front else (0.12, 0.28, 0.5)
    m.rect(0.04, 0.09, 0.96, 0.28, sign, 0.16, grain=0.12)
    for k in range(9):  # lettering reads as text only from a distance
        w = rng.uniform(0.03, 0.07)
        m.rect(0.13 + k * 0.083, 0.14, 0.13 + k * 0.083 + w, 0.225, (0.9, 0.87, 0.74), 0.165)
    if open_front:
        m.rect(0.08, 0.32, 0.92, 1, (0.13, 0.11, 0.1), -0.8, grain=0.5)
        for row in range(4):
            for k in range(14):
                c = rng.uniform(0.2, 0.75, 3)
                m.rect(0.1 + k * 0.058, 0.42 + row * 0.12, 0.146 + k * 0.058, 0.49 + row * 0.12, c * 0.75, -0.7)
        m.rect(0.08, 0.86, 0.92, 1, (0.34, 0.26, 0.2), -0.3, grain=0.3)
    else:
        box = m.rect(0.08, 0.32, 0.92, 0.985, (0.44, 0.49, 0.53), -0.1, grain=0.2)
        ribs = np.sin(YY[box] * SIZE * 0.42)
        m.depth[box] += ribs * 0.012
        m.color[box] *= (0.93 + 0.08 * ribs)[..., None]
    m.streaks(0.09)
    return m


def stilt_parking():
    m = Module()
    m.rect(0.0, 0.1, 1.0, 1.0, (0.12, 0.115, 0.11), -1.6, grain=0.5)
    m.rect(0.0, 0.0, 0.12, 1.0, None, 0.0, PAINT)
    m.color[:, : round(0.12 * SIZE)] = 0.88
    m.rect(0.24, 0.62, 0.86, 0.9, (0.4, 0.42, 0.45), -1.2, grain=0.2)  # parked car
    m.rect(0.36, 0.5, 0.74, 0.64, (0.1, 0.12, 0.14), -1.2)
    m.rect(0.0, 0.94, 1.0, 1.0, (0.45, 0.43, 0.4), -0.2, grain=0.3)
    m.streaks(0.11)
    return m


def brick_window():
    m = Module()
    row = np.floor(YY * 32)
    col = np.floor(XX * 12 + (row % 2) * 0.5)
    mortar = (np.mod(YY * 32, 1) < 0.14) | (np.mod(XX * 12 + (row % 2) * 0.5, 1) < 0.07)
    tone = np.mod(np.sin(row * 91.7 + np.mod(col, 12) * 47.3) * 4375.5, 1)
    brick = np.stack([0.5 + 0.13 * tone, 0.25 + 0.07 * tone, 0.17 + 0.05 * tone], 2)
    m.color = np.where(mortar[..., None], 0.56, brick) * (0.85 + 0.25 * noise(16))[..., None]
    m.depth = np.where(mortar, -0.012, 0.0) + 0.004 * noise(64, octaves=2)
    m.kind[:] = FIXED
    m.window(0.28, 0.28, 0.72, 0.7, 2, frame=(0.86, 0.85, 0.82), curtain=0.5)
    m.sunshade(0.2, 0.8, 0.21, 0.4)
    slab_line(m)
    m.streaks(0.07)
    return m


def metal_sheet():
    m = Module()
    ribs = np.sin(XX * np.pi * 2 * 18)
    m.color[:] = np.asarray([0.6, 0.64, 0.67]) * (0.9 + 0.08 * ribs + 0.12 * (noise(5) - 0.5))[..., None]
    rust = np.clip((noise(10, 3, 5) - 0.62) * 5, 0, 1)[..., None]
    m.color = m.color * (1 - rust) + np.asarray([0.42, 0.25, 0.15]) * rust
    m.depth = ribs * 0.018
    m.kind[:] = FIXED
    m.rect(0, 0.0, 1, 0.01, (0.4, 0.42, 0.44), 0.03)
    m.streaks(0.14)
    return m


def stone_window():
    m = Module()
    row = np.floor(YY * 8)
    joint = (np.mod(YY * 8, 1) < 0.05) | (np.mod(XX * 4 + (row % 2) * 0.5, 1) < 0.025)
    m.color = np.where(joint[..., None], [0.45, 0.43, 0.4], [0.68, 0.65, 0.6]) * (0.8 + 0.35 * noise(12, octaves=5))[..., None]
    m.depth = np.where(joint, -0.02, 0.0) + 0.01 * noise(32, octaves=3)
    m.kind[:] = FIXED
    m.window(0.3, 0.2, 0.7, 0.78, 2, frame=(0.8, 0.78, 0.74), grille=False, curtain=0.3)
    m.streaks(0.09)
    return m


def main():
    modules = [
        plain(), sliding_window(), wooden_window(), ventilator(),
        balcony(False), balcony(True), window_with_ac(), ribbon_window(),
        panel_office(), curtain_wall(), shop(False), shop(True),
        stilt_parking(), brick_window(), metal_sheet(), stone_window(),
    ]
    sheet = Image.new("RGB", (STORED * 8, STORED * 4))
    for index, module in enumerate(modules):
        x, y = index % 4 * STORED, index // 4 * STORED
        for offset, values in zip((0, STORED * 4), module.finish()):
            image = Image.fromarray((np.clip(values, 0, 1) * 255).round().astype(np.uint8))
            sheet.paste(image.resize((STORED, STORED), Image.Resampling.BOX), (x + offset, y))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(OUT, quality=88, method=6)
    print(OUT.name, OUT.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
