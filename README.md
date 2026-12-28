# Weatui

[![CI](https://github.com/Mark44928/Weatui/actions/workflows/ci.yml/badge.svg)](https://github.com/Mark44928/Weatui/actions/workflows/ci.yml)
[![Pages](https://github.com/Mark44928/Weatui/actions/workflows/pages.yml/badge.svg)](https://github.com/Mark44928/Weatui/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Friendly terminal weather TUI powered by Open-Meteo — saved cities, current conditions, 7-day + hourly forecast — plus a full browser app (Weatui Web). No API key.**

Built with Python + Textual. Works on Termux and Linux.

<p align="center"><img src="docs/screenshot-weather.png" width="720" alt="Weatui weather screen"></p>

[![CI](https://github.com/Mark44928/Weatui/actions/workflows/ci.yml/badge.svg)](https://github.com/Mark44928/Weatui/actions/workflows/ci.yml)
[![Pages](https://img.shields.io/badge/site-GitHub%20Pages-7DBBFF)](https://mark44928.github.io/Weatui/)
![Python](https://img.shields.io/badge/python-3.10%2B-blue)
![Textual](https://img.shields.io/badge/Textual-1.0%2B-5e5ce6)
![License](https://img.shields.io/badge/license-MIT-green)

<!-- screenshots -->

## Screenshots

## Quick start

```bash
pipx install git+https://github.com/Mark44928/Weatui.git
weatui
```

Or:

```bash
git clone https://github.com/Mark44928/Weatui
cd Weatui
bash install.sh
weatui
```

## Weatui Web

The same weather app in your browser: saved cities, air quality, 7-day/hourly forecasts, compare table, 7 themes and The Channel broadcast mode.

- Live: <https://mark44928.github.io/Weatui/>
- Locally: `python3 -m weatui --web` (or `make web`) and open <http://127.0.0.1:8000/>
  - `--port 8080`, `--host 0.0.0.0`, `--no-open` are supported

## Features

- saved cities in a readable JSON config
- current conditions, feels-like, humidity, wind, UV and rain
- dedicated air-quality panel (European AQI + PM2.5 / PM10)
- 12-hour temperature sparkline + next 7 days and next 6 hours
- full 24-hour hourly table on demand (`h`)
- city search with proper match picking
- all-cities compare table
- **The Channel mode (`c`)** — a nostalgic The Weather Channel-style broadcast: cycling NOW, 7-DAY OUTLOOK, HOURLY FORECAST and LOCAL FORECAST screens with the classic blue/orange Weather Star look, scrolling LDL ticker and Local on the 8s clock
- Celsius / Fahrenheit toggle (rain switches to inches in imperial)
- themes: Greenit, Bluney, Yellen, Gruvbox, Catppuccin, Tokyo Night, Mono
- automatic refresh (10 min default) with a loading indicator
- clear offline / error states: keeps the last good data and marks it stale
- in-app key help (`?`)
- no API key, no account, no telemetry

## Keys

| Key | Action |
|---|---|
| `a` | add a city |
| `d` | remove the selected city |
| `↑` / `↓` | choose a saved city |
| `[` / `]` | move city up / down |
| `r` | refresh now |
| `h` | toggle the full 24-hour table |
| `u` | Celsius / Fahrenheit |
| `t` | cycle theme |
| `v` | compare all cities |
| `c` | The Channel broadcast mode (←/→ or space change segment, Esc closes) |
| `?` | key help |
| `q` | quit |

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
