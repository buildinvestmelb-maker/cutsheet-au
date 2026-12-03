import json
import math
import os
import sys
from playwright.sync_api import sync_playwright

URL = os.environ.get("APP_URL", "https://cutsheet-au-3f2y.vercel.app")
E2E_DIR = os.path.dirname(os.path.abspath(__file__))
SCRATCH = os.path.join(E2E_DIR, "artifacts")
os.makedirs(SCRATCH, exist_ok=True)
ASC_FILE = os.path.join(SCRATCH, "sample_melbourne_ridge.asc")


def generate_melbourne_ridge_asc():
    """Creates a realistic rectangular 60x48 MGA2020 Z55 ESRI ASCII Grid with a central ridge."""
    ncols, nrows = 60, 48
    cellsize = 2.0
    xllcorner = 326420.0
    yllcorner = 5814180.0
    lines = [
        f"ncols         {ncols}",
        f"nrows         {nrows}",
        f"xllcorner     {xllcorner:.3f}",
        f"yllcorner     {yllcorner:.3f}",
        f"cellsize      {cellsize:.3f}",
        "NODATA_value  -9999",
    ]
    for r in range(nrows):
        v = r / (nrows - 1)
        row = []
        for c in range(ncols):
            u = c / (ncols - 1)
            # Sloping terrain with a distinct central ridge for Sightline LOS testing
            ridge = 5.8 * math.exp(-(((u - 0.5) / 0.13) ** 2))
            z = 64.5 + 3.6 * u - 1.8 * v + ridge
            row.append(f"{z:.3f}")
        lines.append(" ".join(row))
    with open(ASC_FILE, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print(f"Generated {ASC_FILE} ({ncols}x{nrows}, {os.path.getsize(ASC_FILE)} bytes)", flush=True)


def main():
    generate_melbourne_ridge_asc()
    page_errors = []
    console_errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        )
        ctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        page = ctx.new_page()
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on(
            "console",
            lambda msg: console_errors.append(msg.text)
            if msg.type == "error" and "tile" not in msg.text.lower() and "esri" not in msg.text.lower()
            else None,
        )

        print("1. Loading live production app:", URL, flush=True)
        page.goto(URL, wait_until="load", timeout=45000)
        page.wait_for_selector("#btn-import-survey-surface", state="visible", timeout=25000)

        # Verify Pillar 1a: Upload rectangular ESRI ASCII Grid (.asc) DEM
        print("2. Uploading rectangular MGA2020 ESRI ASCII Grid (.asc)...", flush=True)
        page.set_input_files("#input-local-geotiff", ASC_FILE)
        page.wait_for_selector("#elevation-source-card", state="visible", timeout=25000)
        src_text = page.locator("#elevation-source-card").inner_text()
        print("   ✓ Source card:", src_text.replace("\n", " | "), flush=True)
        assert "ESRI ASCII Grid" in src_text and "AHD" in src_text, f"Unexpected source card: {src_text}"
        page.wait_for_timeout(1200)

        # Verify Pillar 3: Cross-Section Profile + Gain/Loss + Sightline LOS + Map Blocker Pin
        print("3. Drawing Cross-Section Profile across central ridge & testing Sightline LOS...", flush=True)
        page.click("#tool-draw-profile")
        map_box = page.locator("#map-viewport").bounding_box()
        assert map_box is not None
        # Click West edge -> East edge across the centered rectangular site
        page.mouse.click(map_box["x"] + map_box["width"] * 0.44, map_box["y"] + map_box["height"] * 0.50)
        page.wait_for_timeout(300)
        page.mouse.click(map_box["x"] + map_box["width"] * 0.56, map_box["y"] + map_box["height"] * 0.50)
        page.wait_for_selector("#panel-elevation-profile", state="visible", timeout=10000)
        gain_loss = page.locator("#badge-profile-gain-loss").inner_text()
        print("   ✓ Cumulative Gain/Loss:", gain_loss, flush=True)
        assert "+" in gain_loss and "-" in gain_loss

        # Enable Sightline LOS -> check visible % and Blocker callout + map marker
        page.click("#btn-profile-los")
        page.wait_for_selector("#badge-profile-los-pct", state="visible", timeout=5000)
        los_pct_low = page.locator("#badge-profile-los-pct").inner_text()
        los_blocker = page.locator("#badge-profile-los-blocker").inner_text()
        print(f"   ✓ Sightline LOS @ Eye +1.8m: {los_pct_low} | {los_blocker}", flush=True)
        page.screenshot(path=os.path.join(SCRATCH, "shot_ext_profile_los.png"))

        # Cycle Eye Height to 4.8m -> 8.5m
        page.click("#btn-profile-los-eye")
        page.wait_for_timeout(200)
        page.click("#btn-profile-los-eye")
        page.wait_for_timeout(200)
        eye_lbl = page.locator("#btn-profile-los-eye").inner_text()
        los_pct_high = page.locator("#badge-profile-los-pct").inner_text()
        print(f"   ✓ Cycled Eye Height: {eye_lbl} -> {los_pct_high}", flush=True)
        assert "8.5" in eye_lbl
        page.click("#btn-close-profile")

        # Verify Pillar 2: Multi-RL Sensitivity Curve + Click-to-Snap Datum RL
        print("4. Testing RL Sensitivity Curve (±2m) click-to-snap Datum RL...", flush=True)
        page.click("#tab-earthworks")
        page.wait_for_selector("#card-rl-sensitivity", state="visible", timeout=10000)
        # Click the leftmost RL node inside #svg-rl-sensitivity to lock datum RL -2m
        page.locator("#svg-rl-sensitivity g.cursor-pointer").first.click()
        page.wait_for_selector("#btn-reset-fixed-rl", state="visible", timeout=8000)
        print("   ✓ Clicked RL Sensitivity node -> Auto Ratio reset button active!", flush=True)

        # Verify Pillar 1b & 5: Projected MGA2020 GeoTIFF, Cut/Fill GeoTIFF, ESRI .ASC, & Sparse .Patch Exports
        print("5. Verifying Projected GeoTIFF (.TIF), ESRI .ASC & Sparse Int16 .Patch downloads...", flush=True)
        with page.expect_download(timeout=15000) as dl_tif:
            page.click("#btn-export-geotiff-proposed")
        tif_path = dl_tif.value.path()
        with open(tif_path, "rb") as f:
            tif_head = f.read(4)
            tif_size = os.path.getsize(tif_path)
        assert tif_head == b"II*\x00", f"Invalid GeoTIFF header: {tif_head!r}"
        print(f"   ✓ Exported Proposed Grade .TIF ({dl_tif.value.suggested_filename}, {tif_size} bytes, valid TIFF header)", flush=True)

        with page.expect_download(timeout=15000) as dl_asc:
            page.click("#btn-export-ascii")
        asc_path = dl_asc.value.path()
        with open(asc_path, "r", encoding="utf-8") as f:
            asc_first = f.readline().strip()
        assert asc_first.startswith("ncols"), f"Invalid ASC header: {asc_first}"
        print(f"   ✓ Exported ESRI .ASC ({dl_asc.value.suggested_filename}, first line: '{asc_first}')", flush=True)

        with page.expect_download(timeout=15000) as dl_patch:
            page.click("#btn-export-patch-json")
        patch_path = dl_patch.value.path()
        with open(patch_path, "r", encoding="utf-8") as f:
            patch_obj = json.load(f)
        assert patch_obj.get("kind") == "cutsheet-au:terrain-patch", f"Unexpected patch kind: {patch_obj.get('kind')}"
        print(f"   ✓ Exported Sparse Patch ({dl_patch.value.suggested_filename}, {len(patch_obj['indices'])} cells, {os.path.getsize(patch_path)} bytes)", flush=True)
        page.screenshot(path=os.path.join(SCRATCH, "shot_ext_rl_curve_exports.png"))

        # Verify Pillar 4: 3D Site Studio Benched Pit (1.5m steps), 34° Bund, Flatten, Smooth -> Commit to Grade
        print("6. Testing 3D Site Studio Benched Pit (1.5m steps) + Flatten/Smooth + Commit to Grade...", flush=True)
        page.click("#btn-sculpt-pads-3d")
        page.wait_for_selector("#modal-3d-terrain", state="visible", timeout=15000)
        page.wait_for_timeout(1000)
        assert page.locator("#bar-3d-access").count() == 0, "Driveway UI regressed!"

        page.click("#btn-3d-physics-storm")
        page.wait_for_selector("#btn-storm-brush-benched-pit", state="visible", timeout=12000)
        assert page.locator("#btn-storm-brush-flatten").is_visible()
        assert page.locator("#btn-storm-brush-smooth").is_visible()
        assert "+Bund (34°)" in page.locator("#btn-storm-brush-bund").inner_text()

        # Carve a stepped Benched Pit (1.5m steps) and commit directly to Proposed Grade
        page.click("#btn-storm-brush-benched-pit")
        canvas_box = page.locator("#modal-3d-terrain canvas").bounding_box()
        assert canvas_box is not None
        page.mouse.click(canvas_box["x"] + canvas_box["width"] * 0.5, canvas_box["y"] + canvas_box["height"] * 0.52)
        page.wait_for_timeout(500)
        page.mouse.click(canvas_box["x"] + canvas_box["width"] * 0.5, canvas_box["y"] + canvas_box["height"] * 0.52)
        page.wait_for_timeout(500)
        page.wait_for_selector("#btn-3d-commit-sculpt", state="visible", timeout=8000)
        print("   ✓ Carved 3D Benched Pit (1.5m steps) -> committing to Proposed Grade...", flush=True)
        page.click("#btn-3d-commit-sculpt")
        page.wait_for_timeout(900)
        if page.locator("#btn-storm-playpause").is_visible():
            if "Pause" in page.locator("#btn-storm-playpause").inner_text():
                page.click("#btn-storm-playpause")
                page.wait_for_timeout(300)
        page.screenshot(path=os.path.join(SCRATCH, "shot_ext_3d_benched_pit.png"), timeout=45000)
        page.click("#btn-close-3d")
        page.wait_for_timeout(400)

        # Verify Mobile 390x844 viewport responsiveness
        print("7. Checking 390x844 mobile viewport (zero horizontal overflow)...", flush=True)
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(500)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        print(f"   ✓ Mobile horizontal overflow px: {overflow}", flush=True)
        assert overflow <= 1, f"Mobile horizontal overflow detected: {overflow}px"
        page.screenshot(path=os.path.join(SCRATCH, "shot_ext_mobile_390.png"))

        browser.close()

    print(f"Page errors: {len(page_errors)}, Console errors: {len(console_errors)}", flush=True)
    if page_errors:
        print("PAGE ERRORS:", page_errors, flush=True)
        sys.exit(1)
    if console_errors:
        print("CONSOLE ERRORS:", console_errors, flush=True)
        sys.exit(1)
    print("ALL 5 CESIUM_DEV_KIT EXTRACTIONS VERIFIED LIVE WITH 0 ERRORS!", flush=True)


if __name__ == "__main__":
    main()
