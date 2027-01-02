#!/usr/bin/env python3
"""Create responsive photo derivatives without changing the JPEG originals.

Reproduce with Python 3 and Pillow 13.0.0 (libwebp 1.6.0):
    python3 -m pip install Pillow==13.0.0
    python3 scripts/optimise-home-photos.py

The 480px and 640px variants suit the homepage's small photo cards. At 900px, some
already-compressed, detailed JPEGs are smaller than equivalent-quality WebP;
retain those JPEGs as the larger srcset candidate instead of increasing bytes
or lowering quality further. Output JSON records the selected candidates.
"""

import argparse
import hashlib
import io
import json
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageOps, ImageStat, features


ROOT = Path(__file__).resolve().parents[1]
PHOTO_NAMES = (
    "orchid", "fern-gully", "creek", "in-the-grass", "path", "everlasting"
)


def encode(source, width, quality):
    with Image.open(source) as original:
        profile = original.info.get("icc_profile")
        image = ImageOps.exif_transpose(original).convert("RGB")
        if width > image.width:
            raise ValueError(f"Refusing to upscale {source.name} to {width}px")
        height = round(image.height * width / image.width)
        if image.size != (width, height):
            image = image.resize((width, height), Image.Resampling.LANCZOS)
        buffer = io.BytesIO()
        options = {"quality": quality, "method": 6}
        if profile:
            options["icc_profile"] = profile
        image.save(buffer, "WEBP", **options)
        data = buffer.getvalue()
        with Image.open(io.BytesIO(data)) as decoded:
            difference = ImageChops.difference(image, decoded.convert("RGB"))
            mse = sum(ImageStat.Stat(difference).sum2) / (width * height * 3)
        psnr = 10 * math.log10(255 ** 2 / mse) if mse else None
        return data, {
            "width": width,
            "height": height,
            "quality": quality,
            "psnr_db": round(psnr, 2) if psnr is not None else None,
        }


def derivative(source, width, quality, filename):
    data, metrics = encode(source, width, quality)
    original_bytes = source.stat().st_size
    destination = source.with_name(filename)
    # Never replace an efficient original with a larger derivative.
    use_webp = len(data) < original_bytes
    if use_webp:
        destination.write_bytes(data)
    elif destination.exists():
        # Only remove the derivative this script owns, never its source.
        destination.unlink()
    chosen = destination if use_webp else source
    return {
        **metrics,
        "candidate": chosen.relative_to(ROOT).as_posix(),
        "bytes": chosen.stat().st_size,
        "webp_encoded_bytes": len(data),
        "format": "webp" if use_webp else "original-jpeg",
        "saving_percent": round(100 * (1 - chosen.stat().st_size / original_bytes), 1),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quality", type=int, default=76)
    parser.add_argument("--poster-quality", type=int, default=70)
    args = parser.parse_args()
    if not 1 <= args.quality <= 100 or not 1 <= args.poster_quality <= 100:
        parser.error("Quality must be between 1 and 100")

    sources = [ROOT / "media" / f"{name}.jpg" for name in PHOTO_NAMES]
    poster = ROOT / "media" / "hero-orchid-grassland.jpg"
    checksums = {path: hashlib.sha256(path.read_bytes()).hexdigest()
                 for path in sources + [poster]}
    photos = []
    for source in sources:
        photos.append({
            "source": source.relative_to(ROOT).as_posix(),
            "original_bytes": source.stat().st_size,
            "variants": [
                derivative(source, width, args.quality, f"{source.stem}-{width}.webp")
                for width in (480, 640, 900)
            ],
        })
    with Image.open(poster) as image:
        poster_width = image.width
    poster_result = {
        "source": poster.relative_to(ROOT).as_posix(),
        "original_bytes": poster.stat().st_size,
        "variant": derivative(poster, poster_width, args.poster_quality,
                              "hero-orchid-grassland.webp"),
    }
    assert all(hashlib.sha256(path.read_bytes()).hexdigest() == checksum
               for path, checksum in checksums.items()), "An original changed"
    print(json.dumps({
        "pillow": Image.__version__,
        "libwebp": features.version("webp"),
        "photos": photos,
        "poster": poster_result,
        "totals": {
            "original_photo_bytes": sum(p["original_bytes"] for p in photos),
            "photo_480_bytes": sum(p["variants"][0]["bytes"] for p in photos),
            "photo_640_bytes": sum(p["variants"][1]["bytes"] for p in photos),
            "photo_900_bytes": sum(p["variants"][2]["bytes"] for p in photos),
        },
    }, indent=2))


if __name__ == "__main__":
    main()
