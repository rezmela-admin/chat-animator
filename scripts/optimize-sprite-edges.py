"""Build display-sized avatar sheets with clean premultiplied-alpha edges."""

from __future__ import annotations

import hashlib
import json
import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter


ROOT = Path(__file__).resolve().parents[1]
AVATAR_DIR = ROOT / "avatar"
MANIFEST_PATH = AVATAR_DIR / "avatar.json"
SOURCE_MANIFEST_PATH = AVATAR_DIR / "avatar-source.json"
BROWSER_MANIFEST_PATH = AVATAR_DIR / "avatar-data.js"
ASSET_DIR = AVATAR_DIR / "assets"
KINDS = ("eyes", "brows", "mouth")

# The clean-mode avatar is about 1,100 CSS pixels wide. Rasterize for a 2x
# display so Chromium only performs a small final resize instead of a 10x one.
TARGET_AVATAR_PIXEL_WIDTH = 2200
SHEET_PADDING = 12
MIN_FRAME_WIDTH = 96
LOW_ALPHA_CUTOFF = 0.025
TRUSTED_ALPHA = 0.72
COLOR_BLEED_PASSES = 12
MATTE_CONTRACT_BLEND = 0.38
MATTE_FEATHER_RADIUS = 0.28
GREEN_SPILL_TOLERANCE = 0.04


def definition(manifest: dict) -> dict:
    avatar = manifest["avatar"]
    published = avatar.get("published")
    if isinstance(published, dict):
        return published.get("definition") or published
    return avatar


def asset_pack(manifest: dict) -> dict:
    return definition(manifest).get("assetPack") or manifest["avatar"]["assetPack"]


def srgb_to_linear(values: np.ndarray) -> np.ndarray:
    return np.where(
        values <= 0.04045,
        values / 12.92,
        ((values + 0.055) / 1.055) ** 2.4,
    )


def linear_to_srgb(values: np.ndarray) -> np.ndarray:
    return np.where(
        values <= 0.0031308,
        values * 12.92,
        1.055 * np.power(values, 1 / 2.4) - 0.055,
    )


def resize_float(channel: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    image = Image.fromarray(channel.astype(np.float32))
    resized = image.resize(size, Image.Resampling.LANCZOS)
    return np.asarray(resized, dtype=np.float32)


def decontaminate_edge_colors(rgba: np.ndarray) -> np.ndarray:
    """Extend trustworthy interior colors through the translucent edge matte."""

    colors = rgba[..., :3].copy()
    alpha = rgba[..., 3]
    valid = alpha >= TRUSTED_ALPHA
    edge = (alpha > 0) & ~valid

    for _ in range(COLOR_BLEED_PASSES):
        if not edge.any():
            break
        padded_colors = np.pad(colors, ((1, 1), (1, 1), (0, 0)), mode="edge")
        padded_valid = np.pad(valid, 1, mode="constant", constant_values=False)
        totals = np.zeros_like(colors)
        counts = np.zeros(alpha.shape, dtype=np.float32)
        for dy in range(3):
            for dx in range(3):
                if dx == 1 and dy == 1:
                    continue
                neighbor_valid = padded_valid[dy : dy + alpha.shape[0], dx : dx + alpha.shape[1]]
                neighbor_colors = padded_colors[dy : dy + alpha.shape[0], dx : dx + alpha.shape[1]]
                totals += neighbor_colors * neighbor_valid[..., None]
                counts += neighbor_valid
        fill = edge & (counts > 0)
        colors[fill] = totals[fill] / counts[fill][:, None]
        valid[fill] = True
        edge = (alpha > 0) & ~valid

    # A few low-alpha pixels can still retain the green matte after the
    # resize, especially around fine hair. Preserve their red/blue color but
    # stop the matte green channel from becoming a visible halo on dark bases.
    green_excess = colors[..., 1] - np.maximum(colors[..., 0], colors[..., 2])
    spill = (alpha > 0) & (alpha < TRUSTED_ALPHA) & (green_excess > GREEN_SPILL_TOLERANCE)
    colors[spill, 1] = np.minimum(
        colors[spill, 1],
        np.maximum(colors[spill, 0], colors[spill, 2]) + GREEN_SPILL_TOLERANCE,
    )

    output = rgba.copy()
    output[..., :3] = colors
    return output


def resize_premultiplied(frame: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Resize in linear light while RGB is premultiplied by alpha."""

    rgba = np.asarray(frame.convert("RGBA"), dtype=np.float32) / 255.0
    rgba = decontaminate_edge_colors(rgba)
    alpha = rgba[..., 3]
    linear = srgb_to_linear(rgba[..., :3])
    premultiplied = linear * alpha[..., None]

    raw_resized_alpha = np.clip(resize_float(alpha, size), 0.0, 1.0)
    resized_premultiplied = np.stack(
        [resize_float(premultiplied[..., channel], size) for channel in range(3)],
        axis=-1,
    )
    resized_premultiplied = np.clip(resized_premultiplied, 0.0, 1.0)

    alpha_image = Image.fromarray(np.rint(raw_resized_alpha * 255).astype(np.uint8))
    eroded_alpha = np.asarray(alpha_image.filter(ImageFilter.MinFilter(3)), dtype=np.float32) / 255.0
    contracted_alpha = (
        raw_resized_alpha * (1.0 - MATTE_CONTRACT_BLEND)
        + eroded_alpha * MATTE_CONTRACT_BLEND
    )
    contracted_image = Image.fromarray(np.rint(contracted_alpha * 255).astype(np.uint8))
    feathered_alpha = np.asarray(
        contracted_image.filter(ImageFilter.GaussianBlur(MATTE_FEATHER_RADIUS)),
        dtype=np.float32,
    ) / 255.0

    # Remove faint outer matte residue while retaining a full antialiased ramp.
    resized_alpha = np.clip(
        (feathered_alpha - LOW_ALPHA_CUTOFF) / (1.0 - LOW_ALPHA_CUTOFF),
        0.0,
        1.0,
    )

    # Unpremultiply with the alpha used during filtering. The contracted alpha
    # is only the output matte; using it here would brighten fringe colors.
    safe_alpha = np.maximum(raw_resized_alpha[..., None], 1 / 255)
    resized_linear = np.clip(resized_premultiplied / safe_alpha, 0.0, 1.0)
    resized_rgb = np.clip(linear_to_srgb(resized_linear), 0.0, 1.0)
    resized_green_excess = resized_rgb[..., 1] - np.maximum(resized_rgb[..., 0], resized_rgb[..., 2])
    resized_spill = (
        (resized_alpha > 0)
        & (resized_alpha < TRUSTED_ALPHA)
        & (resized_green_excess > GREEN_SPILL_TOLERANCE)
    )
    resized_rgb[resized_spill, 1] = np.minimum(
        resized_rgb[resized_spill, 1],
        np.maximum(resized_rgb[resized_spill, 0], resized_rgb[resized_spill, 2])
        + GREEN_SPILL_TOLERANCE,
    )
    resized_rgb[resized_alpha < 1 / 255] = 0

    output = np.dstack((resized_rgb, resized_alpha))
    return Image.fromarray(np.rint(output * 255).astype(np.uint8))


def state_crops(source_definition: dict, kind: str, source_asset: dict) -> dict:
    tuned = (
        source_definition.get("tuning", {})
        .get("sprites", {})
        .get(kind, {})
        .get("states", {})
    )
    return tuned or source_asset["sprites"]


def state_layout(source_definition: dict, kind: str, state: str) -> dict:
    tuning = source_definition.get("tuning", {}).get("layout", {}).get(kind, {})
    return tuning.get("states", {}).get(state) or tuning.get("default") or source_definition["layout"][kind]


def build_sheet(
    source_manifest: dict,
    kind: str,
    target_avatar_pixel_width: int,
) -> tuple[Image.Image, dict]:
    source_definition = definition(source_manifest)
    source_asset = asset_pack(source_manifest)[kind]
    source_image = Image.open(AVATAR_DIR / source_asset["src"]).convert("RGBA")
    crops = state_crops(source_definition, kind, source_asset)

    frames: list[tuple[str, Image.Image]] = []
    for state, crop in crops.items():
        box = (
            int(crop["x"]),
            int(crop["y"]),
            int(crop["x"] + crop["width"]),
            int(crop["y"] + crop["height"]),
        )
        frame = source_image.crop(box)
        layout = state_layout(source_definition, kind, state)
        width = max(MIN_FRAME_WIDTH, round(float(layout["width"]) * target_avatar_pixel_width))
        height = max(1, round(frame.height * width / frame.width))
        frames.append((state, resize_premultiplied(frame, (width, height))))

    sheet_width = max(frame.width for _, frame in frames) + SHEET_PADDING * 2
    sheet_height = sum(frame.height for _, frame in frames) + SHEET_PADDING * (len(frames) + 1)
    sheet = Image.new("RGBA", (sheet_width, sheet_height), (0, 0, 0, 0))
    optimized_crops: dict[str, dict[str, int]] = {}
    y = SHEET_PADDING
    for state, frame in frames:
        x = (sheet_width - frame.width) // 2
        sheet.alpha_composite(frame, (x, y))
        optimized_crops[state] = {
            "x": x,
            "y": y,
            "width": frame.width,
            "height": frame.height,
        }
        y += frame.height + SHEET_PADDING

    return sheet, optimized_crops


def manifest_definitions(manifest: dict) -> list[dict]:
    avatar = manifest["avatar"]
    results = [avatar]
    published = avatar.get("published")
    if isinstance(published, dict):
        results.append(published.get("definition") or published)
    return results


def update_asset_metadata(
    manifest: dict,
    kind: str,
    filename: str,
    sheet: Image.Image,
    crops: dict,
) -> None:
    for destination in manifest_definitions(manifest):
        destination_pack = destination.get("assetPack")
        if destination_pack and kind in destination_pack:
            destination_asset = destination_pack[kind]
            destination_asset["src"] = f"assets/{filename}"
            destination_asset["width"] = sheet.width
            destination_asset["height"] = sheet.height
            destination_asset["sprites"] = crops

        tuning = destination.get("tuning")
        if tuning and kind in tuning.get("sprites", {}):
            tuning["sprites"][kind]["states"] = crops


def avatar_id(manifest: dict) -> str | None:
    source_definition = definition(manifest)
    source_pack = asset_pack(manifest)
    value = source_definition.get("id") or source_pack.get("id")
    return value if isinstance(value, str) else None


def prepare_source_manifest(manifest: dict, force_refresh: bool) -> bytes:
    optimization = manifest.get("avatar", {}).get("edgeOptimization")
    manifest_is_optimized = isinstance(optimization, dict)

    if force_refresh and manifest_is_optimized:
        raise SystemExit(
            "Cannot refresh from an already optimized manifest. Install the new raw "
            "avatar/avatar.json first, then run this command again."
        )

    # A raw manifest means a new avatar package was just installed. Capture it
    # every time so an older avatar-source.json can never be reused by accident.
    if not manifest_is_optimized:
        source_bytes = MANIFEST_PATH.read_bytes()
        SOURCE_MANIFEST_PATH.write_bytes(source_bytes)
        return source_bytes

    if not SOURCE_MANIFEST_PATH.exists():
        raise SystemExit(
            "avatar-source.json is missing and avatar.json is already optimized. "
            "Restore the raw manifest before rebuilding."
        )

    source_bytes = SOURCE_MANIFEST_PATH.read_bytes()
    source_manifest = json.loads(source_bytes.decode("utf-8"))
    expected_id = optimization.get("sourceAvatarId")
    if expected_id and avatar_id(source_manifest) != expected_id:
        raise SystemExit(
            "avatar-source.json does not match this optimized avatar. Restore the "
            "raw package and rerun with --refresh-source."
        )
    return source_bytes


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Build display-sized avatar sprites with clean antialiased edges."
    )
    parser.add_argument(
        "--refresh-source",
        action="store_true",
        help="Capture the currently installed raw avatar manifest as the source.",
    )
    parser.add_argument(
        "--target-width",
        type=int,
        default=TARGET_AVATAR_PIXEL_WIDTH,
        help="Target avatar width in physical pixels (default: 2200).",
    )
    args = parser.parse_args()
    if not 800 <= args.target_width <= 8000:
        parser.error("--target-width must be between 800 and 8000 pixels")
    return args


def write_browser_manifest(manifest: dict) -> None:
    contents = (
        "'use strict';\n"
        "window.ChatAnimatorAvatarManifest = "
        + json.dumps(manifest, separators=(",", ":"))
        + ";\n"
    )
    temporary_path = BROWSER_MANIFEST_PATH.with_suffix(".js.tmp")
    temporary_path.write_text(contents, encoding="utf-8")
    temporary_path.replace(BROWSER_MANIFEST_PATH)


def main() -> None:
    args = parse_args()
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    source_bytes = prepare_source_manifest(manifest, args.refresh_source)
    source_manifest = json.loads(source_bytes.decode("utf-8"))
    output_hash = hashlib.sha256()
    output_hash.update(source_bytes)

    base_asset = asset_pack(source_manifest)["basePortrait"]
    output_hash.update((AVATAR_DIR / base_asset["src"]).read_bytes())

    for kind in KINDS:
        sheet, crops = build_sheet(source_manifest, kind, args.target_width)
        filename = f"{kind}-antialiased.png"
        output_path = ASSET_DIR / filename
        sheet.save(output_path, format="PNG", optimize=True, compress_level=9)
        output_hash.update(output_path.read_bytes())
        update_asset_metadata(manifest, kind, filename, sheet, crops)
        print(f"{kind}: {sheet.width}x{sheet.height} -> {output_path.relative_to(ROOT)}")

    manifest["localAssetRevision"] = output_hash.hexdigest()[:16]
    manifest["avatar"]["edgeOptimization"] = {
        "version": 3,
        "sourceManifest": "avatar-source.json",
        "sourceAvatarId": avatar_id(source_manifest),
        "sourceManifestSha256": hashlib.sha256(source_bytes).hexdigest(),
        "targetAvatarPixelWidth": args.target_width,
        "method": "linear-light premultiplied-alpha Lanczos with color decontamination and matte contraction",
    }
    temporary_manifest_path = MANIFEST_PATH.with_suffix(".json.tmp")
    temporary_manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    temporary_manifest_path.replace(MANIFEST_PATH)
    write_browser_manifest(manifest)
    print(f"manifest revision: {manifest['localAssetRevision']}")


if __name__ == "__main__":
    main()
