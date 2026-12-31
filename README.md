# Weatui

[![CI](https://github.com/Mark44928/Weatui/actions/workflows/ci.yml/badge.svg)](https://github.com/Mark44928/Weatui/actions/workflows/ci.yml)
[![Pages](https://github.com/Mark44928/Weatui/actions/workflows/pages.yml/badge.svg)](https://github.com/Mark44928/Weatui/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Pages site](https://img.shields.io/badge/site-GitHub%20Pages-7DBBFF)](https://mark44928.github.io/Weatui/)
![Python](https://img.shields.io/badge/python-3.10%2B-blue)
![Textual](https://img.shields.io/badge/Textual-1.0%2B-5e5ce6)

A terminal weather app for Open-Meteo. Keep a list of cities, read a plain-language weather brief, current conditions, air quality, sunrise and daylight, and check the interactive 24-hour chart and 10-day outlook without leaving the shell. There is also a browser version, Weatui Web, which covers the same ground in a page.

No API key, no account, no telemetry. Written in Python with Textual; runs on Termux and Linux.

<!-- screenshots -->

## Screenshots

<p align="center"><img src="docs/screenshot-weather.png" width="720" alt="Weatui weather screen"></p>

## Quick start

```bash
pipx install git+https://github.com/Mark44928/Weatui.git
weatui
```

Or clone it and use the install script:

```bash
git clone https://github.com/Mark44928/Weatui
cd Weatui
bash install.sh
weatui
```

## Weatui Web

The browser build has saved cities, a plain-language brief and weather tips, air quality with pollutant details, a sunrise/daylight arc, an interactive 24-hour temperature/feels/rain chart, the 10-day outlook with expandable day details, the compare table, the 7 themes and The Channel broadcast mode with a toggleable realistic CRT screen.

- Live: <https://mark44928.github.io/Weatui/>
- Locally: `python3 -m weatui --web` (or `make web`) and open <http://127.0.0.1:8000/>
  - `--port 8080`, `--host 0.0.0.0`, `--no-open` are supported

## Features

- Cities live in a plain JSON config you can read and edit.
- A plain-language weather story and actionable tips (umbrella, sun protection, layer up, wind, low visibility).
- Current conditions, feels-like, humidity, dew point, cloud cover, wind + gusts, UV with label, rain, pressure and visibility.
- A separate air-quality panel with European AQI, advice, PM2.5 / PM10, O₃ / NO₂ and US AQI when available.
- Sunrise / sunset arc, daylight and sunshine duration, and daylight progress.
- An interactive 24-hour chart (temperature, feels-like line, night shading, rain bars); hover, tap or use ← / → on the focused chart. The full 24-hour table is one key away (`h`).
- The next 10 days with high/low ranges, rain, gusts, UV and sun times; click or tap a day to expand rain amount, gusts, daylight and feels-like details.
- City search that picks the right match.
- A compare table across all saved cities with temperature, sky, feels-like, humidity, wind, gusts, rain, pressure and AQI.
- The Channel mode (`c`): a Weather Channel-style broadcast that cycles through NOW, 10-DAY OUTLOOK, HOURLY FORECAST and LOCAL FORECAST, with the blue/orange Weather Star look, a scrolling LDL ticker and the Local on the 8s clock.
- Celsius / Fahrenheit toggle; rain switches to inches in imperial.
- Themes: Greenit, Bluney, Yellen, Gruvbox, Catppuccin, Tokyo Night, Mono.
- The Channel CRT screen (on by default, inside The Channel only): scanlines, RGB phosphor mask, glass glare, rolling band, subtle flicker and grain, phosphor bloom with red/blue fringing. Controls stay above the effect; toggle with the CRT button or `k`. Static tube stays with reduced motion.
- Automatic refresh every 10 minutes by default, with a loading indicator.
- Offline and error states keep the last good data and mark it stale.

## Keys

| Key | Action |
|---|---|
| `a` | add a city |
| `d` | remove the selected city |
| `↑` / `↓` | choose a saved city |
| `[` / `]` | move city up / down |
| `r` | refresh now |
| `h` | toggle the hourly chart and the full 24-hour table |
| `u` | Celsius / Fahrenheit |
| `t` | cycle theme |
| `k` | toggle The Channel's CRT effect (web) |
| `v` | compare all cities |
| `c` | The Channel broadcast mode (←/→ or space change segment, Esc closes) |
| `?` | key help |
| `q` | quit |

On the web chart: hover or tap to inspect an hour, or focus the chart and use `←` / `→`. Click or tap a day row (or press Enter when focused) to expand its rain, gusts, daylight and feels-like details.

## Related Mark44928 projects

- [FlufflessPrompt](https://github.com/Mark44928/FlufflessPrompt) — quiet Oh My Zsh theme
- [SnakTUI](https://github.com/Mark44928/SnakTUI) — neon terminal Snake
- [Solvamath](https://github.com/Mark44928/Solvamath) — math puzzle game
- [Greenit](https://github.com/Mark44928/Greenit) · [Bluney](https://github.com/Mark44928/Bluney) · [Yellen](https://github.com/Mark44928/Yellen) — theme families
- Full hub: [Mark44928](https://mark44928.github.io/Mark44928/)

## License

MIT. Weather data by Open-Meteo under CC BY 4.0.

---

<div align="center">
<img width="100%" src="https://api.star-history.com/svg?repos=Mark44928/Weatui&type=Date" alt="Star history" />
</div>
