from __future__ import annotations

import argparse
from pathlib import Path
from statistics import median

from PIL import Image, ImageChops, ImageDraw, ImageFilter


CANVAS_SIZE = 512
ICON_SIZES = (16, 24, 32, 48, 64, 128, 256)


def estimate_background(image: Image.Image) -> Image.Image:
    """Reconstruct the smooth gray backdrop from the unobstructed side edges."""
    width, height = image.size
    pixels = image.load()
    edge_width = max(12, width // 36)
    background = Image.new("L", image.size)
    target = background.load()

    for y in range(height):
        left = median(
            sum(pixels[x, y]) / 3 for x in range(edge_width)
        )
        right = median(
            sum(pixels[x, y]) / 3 for x in range(width - edge_width, width)
        )
        for x in range(width):
            target[x, y] = round(left + (right - left) * x / max(1, width - 1))

    return background.filter(ImageFilter.GaussianBlur(radius=max(4, width // 90)))


def extract_mark(source: Image.Image) -> Image.Image:
    source = source.convert("RGB")
    grayscale = source.convert("L")
    background = estimate_background(source)

    # The supplied mark is neutral black on a smooth gray field. Encoding the
    # luminance difference as alpha preserves its soft shadow and cut-outs while
    # allowing the same asset to work on both light and dark splash screens.
    difference = ImageChops.subtract(background, grayscale)
    alpha = difference.point(lambda value: max(0, min(255, round((value - 1) * 255 / 205))))
    alpha = alpha.filter(ImageFilter.GaussianBlur(radius=0.35))

    mark = Image.new("RGBA", source.size, (14, 14, 14, 0))
    mark.putalpha(alpha)

    width, height = source.size
    region = (width // 12, height // 6, width * 11 // 12, height * 7 // 8)
    region_alpha = alpha.crop(region)
    visible = region_alpha.point(lambda value: 255 if value >= 10 else 0).getbbox()
    if visible is None:
        raise RuntimeError("Could not locate the whale mark in the source image")

    left = region[0] + visible[0]
    top = region[1] + visible[1]
    right = region[0] + visible[2]
    bottom = region[1] + visible[3]
    padding = max(8, round((right - left) * 0.025))
    crop_box = (
        max(0, left - padding),
        max(0, top - padding),
        min(width, right + padding),
        min(height, bottom + padding),
    )
    return mark.crop(crop_box)


def compose_icon(mark: Image.Image) -> Image.Image:
    max_width = round(CANVAS_SIZE * 0.89)
    max_height = round(CANVAS_SIZE * 0.76)
    scale = min(max_width / mark.width, max_height / mark.height)
    size = (round(mark.width * scale), round(mark.height * scale))
    resized = mark.resize(size, Image.Resampling.LANCZOS)

    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    x = (CANVAS_SIZE - resized.width) // 2 - round(CANVAS_SIZE * 0.008)
    y = (CANVAS_SIZE - resized.height) // 2 + round(CANVAS_SIZE * 0.018)
    canvas.alpha_composite(resized, (x, y))
    return canvas


def compose_file_icon(mark: Image.Image) -> Image.Image:
    """Place the approved whale on a neutral tile that stays legible in Explorer."""
    tile = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    gradient = Image.new("RGBA", tile.size)
    pixels = gradient.load()
    for y in range(CANVAS_SIZE):
        value = round(247 - 18 * y / (CANVAS_SIZE - 1))
        for x in range(CANVAS_SIZE):
            pixels[x, y] = (value, value, value, 255)

    mask = Image.new("L", tile.size, 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((12, 12, 500, 500), radius=112, fill=255)
    gradient.putalpha(mask)
    tile.alpha_composite(gradient)

    border = Image.new("RGBA", tile.size, (0, 0, 0, 0))
    border_draw = ImageDraw.Draw(border)
    border_draw.rounded_rectangle(
        (12.5, 12.5, 499.5, 499.5),
        radius=112,
        outline=(0, 0, 0, 24),
        width=2,
    )
    tile.alpha_composite(border)
    tile.alpha_composite(mark)
    return tile


def main() -> None:
    parser = argparse.ArgumentParser(description="Build desktop icon assets from the approved source image")
    parser.add_argument("source", type=Path, nargs="?", default=Path("assets/app-source.jpg"))
    parser.add_argument("--assets-dir", type=Path, default=Path("assets"))
    args = parser.parse_args()

    args.assets_dir.mkdir(parents=True, exist_ok=True)
    source = Image.open(args.source)
    mark = compose_icon(extract_mark(source))
    icon = compose_file_icon(mark)

    png_path = args.assets_dir / "app.png"
    file_icon_path = args.assets_dir / "app-icon.png"
    ico_path = args.assets_dir / "app.ico"
    mark.save(png_path, optimize=True)
    icon.save(file_icon_path, optimize=True)
    icon.save(ico_path, format="ICO", sizes=[(size, size) for size in ICON_SIZES])
    print(f"wrote {png_path} ({mark.width}x{mark.height}, transparent RGBA)")
    print(f"wrote {file_icon_path} ({icon.width}x{icon.height}, tiled RGBA)")
    print(f"wrote {ico_path} ({', '.join(map(str, ICON_SIZES))} px)")


if __name__ == "__main__":
    main()
