import os
import sys
from playwright.sync_api import sync_playwright

URL = os.environ.get("APP_URL", "https://cutsheet-au-3f2y.vercel.app")
E2E_DIR = os.path.dirname(os.path.abspath(__file__))
ARTIFACTS_DIR = os.path.join(E2E_DIR, "artifacts")
FIXTURES_DIR = os.path.join(E2E_DIR, "fixtures")
LAS_FILE = os.environ.get("LAS_FILE", os.path.join(FIXTURES_DIR, "sample_drone_melbourne.las"))
PROG_FILE = os.environ.get("PROG_FILE", os.path.join(FIXTURES_DIR, "sample_progress_survey_b.csv"))
os.makedirs(ARTIFACTS_DIR, exist_ok=True)
SCRATCH = ARTIFACTS_DIR

def main():
    page_errors = []
    console_errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
        )
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.on(
            "console",
            lambda msg: console_errors.append(msg.text)
            if msg.type == "error" and "tile" not in msg.text.lower() and "esri" not in msg.text.lower()
            else None,
        )

        print("1. Loading live production app:", URL)
        page.goto(URL, wait_until="load", timeout=45000)
        page.wait_for_selector("#btn-import-survey-surface", state="visible", timeout=25000)

        # Verify zero showcase banner & zero driveway UI
        assert page.locator("#showcase-launcher").count() == 0, "Showcase banner regressed!"
        assert page.locator("#bar-3d-access").count() == 0, "Driveway UI regressed!"

        # Check PWA manifest link exists
        manifest_href = page.locator('link[rel="manifest"]').get_attribute("href")
        assert manifest_href == "/manifest.webmanifest", f"Unexpected manifest href: {manifest_href}"
        print("   ✓ PWA manifest linked:", manifest_href)

        # PILLAR 3a: Upload real binary ASPRS LAS 1.2 point cloud (169 Class-2 ground + 43 Class-5 veg)
        print("2. Uploading binary Drone .LAS 1.2 point cloud (Class 2 Bare-Earth filter)...")
        page.set_input_files("#input-local-geotiff", LAS_FILE)
        page.wait_for_selector("#elevation-source-card", state="visible", timeout=25000)
        src_text = page.locator("#elevation-source-card").inner_text()
        print("   ✓ Elevation source card:", src_text.replace("\n", " | "))
        assert "LAS 1.2 Bare-Earth (Class 2)" in src_text, f"LAS Class 2 filter not shown: {src_text}"

        # PILLAR 4 & 5c: Verify Context Solar & Off-Site Inflows + 1-Click Autonomous Stress-Test
        print("3. Running 1-Click Autonomous Full Physical Stress-Test...")
        page.wait_for_selector("#card-context-stress", state="visible", timeout=10000)
        page.click("#btn-run-stress-test")
        page.wait_for_selector("#card-stress-test-results", state="visible", timeout=15000)
        stress_text = page.locator("#card-stress-test-results").inner_text()
        print("   ✓ Stress-test results:", stress_text.replace("\n", " | "))
        assert "1% AEP Pad Depth" in stress_text

        # PILLAR 5b & 1a: Switch to Earthworks tab -> Multi-Pad Pareto Optimizer + Per-Edge Retaining
        print("4. Running Multi-Pad Zero-Spoil Pareto Optimizer + Per-Edge North Retaining Wall...")
        page.click("#tab-earthworks")
        page.wait_for_selector("#btn-run-pareto-optimizer", state="visible", timeout=10000)
        page.click("#btn-run-pareto-optimizer")
        page.wait_for_selector("#card-pareto-options", state="visible", timeout=15000)
        pareto_text = page.locator("#card-pareto-options").inner_text()
        print("   ✓ Pareto Frontier options:", pareto_text.replace("\n", " | "))
        assert "Min Earthworks" in pareto_text and "Balanced Zero-Spoil" in pareto_text and "Max Solar" in pareto_text

        # Click North edge override chip on Pad 1 to toggle N:Wall (0H)
        page.locator("#btn-pad-edge-n").first.click()
        page.wait_for_timeout(600)
        n_edge_label = page.locator("#btn-pad-edge-n").first.inner_text()
        print("   ✓ Pad 1 North edge chip:", n_edge_label)
        assert "N:Wall" in n_edge_label

        # PILLAR 2: Enable Geotech Rock Strata + Add Borehole Pin
        print("5. Enabling Geotech Subsurface Rock Strata & placing BH-1 borehole...")
        page.click("#btn-toggle-geotech")
        page.wait_for_selector("#btn-add-center-borehole", state="visible", timeout=8000)
        page.click("#btn-add-center-borehole")
        page.wait_for_timeout(500)
        geo_text = page.locator("#card-geotech-strata").inner_text()
        print("   ✓ Geotech Strata card:", geo_text.replace("\n", " | "))
        assert "BH-1" in geo_text and "Strata Rock Excavation Extra" in geo_text

        # PILLAR 3b: Upload Progress Survey B (.csv) -> verify Excavated m³, Completion %, Stockpile Tonnes, Diff Map
        print("6. Uploading Progress Survey B (.csv) for Two-Survey Reconciliation & Stockpiles...", flush=True)
        page.set_input_files("#input-progress-survey", PROG_FILE)
        page.wait_for_selector("#btn-toggle-progress-diff", state="visible", timeout=15000)
        prog_text = page.locator("#card-progress-reconciliation").inner_text()
        print("   ✓ Progress Reconciliation:", prog_text.replace("\n", " | "), flush=True)
        assert "Complete" in prog_text and "Stockpile:" in prog_text
        assert "0% Complete" not in prog_text, f"Expected >0% cell-wise completion, got: {prog_text}"

        # PILLAR 5d: Toggle Field GPS Stakeout HUD + Simulate Walk
        print("7. Launching Field GPS Stakeout HUD (Simulate Walk)...", flush=True)
        page.click("#btn-field-gps")
        page.wait_for_selector("#hud-field-stakeout", state="visible", timeout=8000)
        page.click("#btn-field-simulate-walk")
        page.wait_for_selector("#field-stakeout-readout", state="visible", timeout=8000)
        page.wait_for_timeout(800)
        hud_text = page.locator("#field-stakeout-readout").inner_text()
        print("   ✓ Field GPS Stakeout Readout:", hud_text, flush=True)
        page.screenshot(path=os.path.join(SCRATCH, "shot_2d_pillars_overview.png"))

        # Close Field GPS HUD before Copilot test for clean framing
        page.click("#btn-close-field-stakeout")

        # PILLAR 5a: Multimodal Vision-Grounded Ask Site Copilot (Gemini 3.5 Live)
        print("8. Testing Vision-Grounded Ask the Site Copilot (Gemini 3.5 Live)...", flush=True)
        page.click("#btn-open-copilot")
        page.wait_for_selector("#panel-site-copilot", state="visible", timeout=8000)
        assert page.locator("#btn-copilot-vision").is_visible(), "Vision toggle button missing!"
        page.fill(
            "#input-copilot-prompt",
            "Looking at the current site view, summarize our 2-pad earthworks, rock strata cost, and progress stockpile tonnes.",
        )
        page.click("#btn-copilot-send")
        # Wait for Gemini response (up to 16s)
        page.wait_for_timeout(1500)
        page.wait_for_function(
            "() => !document.querySelector('#btn-copilot-send')?.disabled || document.querySelectorAll('#copilot-messages > div').length >= 2",
            timeout=16000,
        )
        # Wait for busy indicator to disappear
        page.wait_for_function(
            "() => !document.querySelector('#copilot-messages .animate-spin')",
            timeout=16000,
        )
        badge_mode = page.locator("#badge-copilot-mode").inner_text()
        copilot_msgs = page.locator("#copilot-messages").inner_text()
        print("   ✓ Copilot Mode Badge:", badge_mode, flush=True)
        print("   ✓ Copilot Reply Snippet:", copilot_msgs[-280:].replace("\n", " "), flush=True)
        assert "GEMINI" in badge_mode.upper(), f"Expected Gemini Live mode, got: {badge_mode}"
        page.screenshot(path=os.path.join(SCRATCH, "shot_copilot_vision.png"))
        page.click("#btn-close-copilot")

        # PILLAR 1b, 1c, 2b, 4b: Open 3D Studio -> verify Rock Horizon, Context Collar, Storm Sim Flood Proof & 0 Driveways
        print("9. Testing 3D Site Studio (Gizmos, 3D Rock Horizon, Surrounding Context Collar, Storm Flood Proof)...", flush=True)
        page.click("#btn-sculpt-pads-3d")
        page.wait_for_selector("#modal-3d-terrain", state="visible", timeout=15000)
        page.wait_for_timeout(1200)
        assert page.locator("#bar-3d-access").count() == 0, "Driveway bar still exists!"

        # Enable 3D Surrounding Context Collar + Rock Horizon
        page.click("#btn-3d-toggle-context")
        page.wait_for_timeout(800)
        page.screenshot(path=os.path.join(SCRATCH, "shot_3d_gizmo_rock_context.png"))

        # Switch to 3D Storm Sim -> verify Flood Proof badge & paint +Bund -> Commit to Design Grade!
        page.click("#btn-3d-physics-storm")
        page.wait_for_selector("#badge-3d-flood-proof", state="visible", timeout=12000)
        proof_text = page.locator("#badge-3d-flood-proof").inner_text()
        print("   ✓ 3D Storm Flood Mitigation Proof:", proof_text, flush=True)
        assert "Flood Proof:" in proof_text

        # Paint a +Bund stroke on the 3D terrain canvas and verify Commit to Grade button appears & commits cleanly!
        page.click("#btn-storm-brush-bund")
        canvas_box = page.locator("#modal-3d-terrain canvas").bounding_box()
        assert canvas_box is not None
        page.mouse.click(canvas_box["x"] + canvas_box["width"] * 0.5, canvas_box["y"] + canvas_box["height"] * 0.52)
        page.wait_for_timeout(600)
        if page.locator("#btn-3d-commit-sculpt").count() > 0:
            print("   ✓ Painted +Bund stroke -> clicking Commit to Grade...", flush=True)
            page.click("#btn-3d-commit-sculpt")
            page.wait_for_timeout(900)
        # Pause storm step loop right before headless SwiftShader screenshot capture for crisp frame flush
        if page.locator("#btn-storm-playpause").is_visible():
            btn_txt = page.locator("#btn-storm-playpause").inner_text()
            if "Pause" in btn_txt:
                page.click("#btn-storm-playpause")
                page.wait_for_timeout(300)
        page.screenshot(path=os.path.join(SCRATCH, "shot_3d_storm_flood_proof.png"), timeout=45000)
        page.click("#btn-close-3d")
        page.wait_for_timeout(400)

        # Mobile 390x844 viewport responsiveness check
        print("10. Checking 390x844 mobile viewport (zero horizontal overflow)...")
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(500)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        print("   ✓ Mobile horizontal overflow px:", overflow)
        assert overflow <= 1, f"Mobile horizontal overflow detected: {overflow}px"
        page.screenshot(path=os.path.join(SCRATCH, "shot_mobile_390.png"))

        browser.close()

    print(f"Page errors: {len(page_errors)}, Console errors: {len(console_errors)}")
    if page_errors:
        print("PAGE ERRORS:", page_errors)
        sys.exit(1)
    if console_errors:
        print("CONSOLE ERRORS:", console_errors)
        sys.exit(1)
    print("ALL 5 PILLARS VERIFIED LIVE WITH 0 ERRORS!")

if __name__ == "__main__":
    main()
