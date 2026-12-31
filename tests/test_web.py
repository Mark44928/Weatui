from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

DYNAMIC_IDS = {
    "add-error",
    "channel-hint",
    "city-cancel",
    "city-input",
    "city-search",
    "compare-close",
    "help-close",
    "pick-cancel",
    "rm-no",
    "rm-yes",
}


def _html_ids() -> list[str]:
    return re.findall(r'id="([^"]+)"', (ROOT / "index.html").read_text(encoding="utf-8"))


def test_index_has_overhaul_panels_and_unique_ids() -> None:
    ids = _html_ids()
    assert len(ids) == len(set(ids))
    required = {
        "current",
        "freshness",
        "air",
        "sun",
        "days-body",
        "hours-label",
        "hours-sub",
        "hour-detail",
        "hourly-chart",
        "hours-strip",
        "hourly-wrap",
        "hourly-table",
        "btn-hourly",
    }
    assert required <= set(ids)
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    assert "10-day forecast" in html
    assert "7-day forecast" not in html


def test_web_assets_wire_overhaul_features() -> None:
    js = (ROOT / "app.js").read_text(encoding="utf-8")
    css = (ROOT / "style.css").read_text(encoding="utf-8")
    for token in (
        "function weatherStory(",
        "function weatherTips(",
        "function hourlyChartSvg(",
        "function renderSun(",
        "function sunProgress(",
        "wind_gusts_10m",
        "precipitation_sum",
        "daylight_duration",
        "10-DAY OUTLOOK",
        "US AQI",
        "day-detail",
        "hourly-chart",
    ):
        assert token in js
    assert "7-DAY OUTLOOK" not in js
    for selector in (".story", ".tips", ".sun-arc", ".hourly-chart", ".day-detail"):
        assert selector in css
    assert "Weatui-pwa-v7" in (ROOT / "sw.js").read_text(encoding="utf-8")


def test_js_id_references_exist_in_html_or_are_dynamic() -> None:
    html_ids = set(_html_ids()) | DYNAMIC_IDS
    js = (ROOT / "app.js").read_text(encoding="utf-8")
    refs = set(re.findall(r'\$\("#([A-Za-z0-9_-]+)"', js))
    refs |= set(re.findall(r'getElementById\("([A-Za-z0-9_-]+)"\)', js))
    assert refs - html_ids == set()


def test_app_js_syntax_with_node_when_available() -> None:
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    for name in ("app.js", "sw.js"):
        result = subprocess.run(
            [node, "--check", str(ROOT / name)],
            capture_output=True,
            text=True,
            check=False,
        )
        assert result.returncode == 0, result.stderr
