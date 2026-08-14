from pathlib import Path

from PIL import Image, ImageChops, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "uninstall-icon.png"
PNG = ROOT / "assets" / "uninstall.png"
ICO = ROOT / "assets" / "uninstall.ico"
SIZES = (16, 24, 32, 48, 64, 128, 256)


def main() -> None:
    source = Image.open(SOURCE).convert("RGB")
    luminance = source.convert("L")
    content = luminance.point(lambda value: 255 if value > 10 else 0)
    bounds = content.getbbox()
    if bounds is None:
        raise RuntimeError("Generated uninstall icon contains no visible tile")

    cropped = source.crop(bounds).resize((1024, 1024), Image.Resampling.LANCZOS)
    alpha = Image.new("L", cropped.size, 0)
    ImageDraw.Draw(alpha).rounded_rectangle((1, 1, 1022, 1022), radius=205, fill=255)
    # Preserve the generated soft outer edge while removing its black canvas.
    edge_luminance = cropped.convert("L").point(lambda value: min(255, value * 12))
    alpha = ImageChops.multiply(alpha, edge_luminance)
    icon = cropped.convert("RGBA")
    icon.putalpha(alpha)
    icon.save(PNG, optimize=True)
    icon.save(ICO, format="ICO", sizes=[(size, size) for size in SIZES])
    print(f"wrote {PNG}")
    print(f"wrote {ICO} ({', '.join(map(str, SIZES))} px)")


if __name__ == "__main__":
    main()
