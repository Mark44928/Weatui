"use strict";

const STORE_KEY = "weatui_web_config_v1";
const UNITS = ["C", "F"];
const THEMES = ["greenit", "bluney", "yellen", "gruvbox", "catppuccin", "tokyonight", "mono"];
const THEME_LABELS = {
  greenit: "Greenit", bluney: "Bluney", yellen: "Yellen",
  gruvbox: "Gruvbox", catppuccin: "Catppuccin", tokyonight: "Tokyo Night", mono: "Mono",
};
const MAX_CITIES = 24;
const REFRESH_SECONDS = 600;
const COORD_EPSILON = 1e-4;
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const AIR_URL = "https://air-quality-api.open-meteo.com/v1/air-quality";

const WEATHER_TEXT = {
  0: "clear sky", 1: "mostly clear", 2: "partly cloudy", 3: "overcast",
  45: "fog", 48: "freezing fog", 51: "light drizzle", 53: "drizzle",
  55: "heavy drizzle", 56: "freezing drizzle", 57: "heavy freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain",
  67: "heavy freezing rain", 71: "light snow", 73: "snow", 75: "heavy snow",
  77: "snow grains", 80: "light showers", 81: "showers", 82: "violent showers",
  85: "snow showers", 86: "heavy snow showers", 95: "thunderstorm",
  96: "thunderstorm with hail", 99: "severe thunderstorm",
};

class WeatherError extends Error {}

const state = {
  config: { cities: [], units: "C", theme: "greenit", selected: 0, refreshSeconds: REFRESH_SECONDS },
  forecasts: new Map(),
  air: new Map(),
  errors: new Map(),
  fetchedAt: new Map(),
  lastUpdate: null,
  hourlyMode: false,
  busy: false,
  refreshGen: 0,
  geocodeGen: 0,
  channel: null,
  refreshTimer: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function isMobile() {
  const mq = (q) => (typeof window.matchMedia === "function" ? window.matchMedia(q).matches : false);
  const coarse = mq("(pointer: coarse)") || mq("(hover: none)");
  const narrow = window.innerWidth <= 860;
  const touch = (navigator.maxTouchPoints || 0) > 0 && window.innerWidth < 1024;
  return coarse || narrow || touch;
}

function syncMobileFlag() {
  const mobile = isMobile();
  document.body.classList.toggle("is-mobile", mobile);
  for (const btn of $$(".actions button")) {
    if (!btn.dataset.title) btn.dataset.title = btn.title;
    btn.title = mobile ? btn.dataset.title.replace(/\s*\([^)]*\)/, "") : btn.dataset.title;
  }
  return mobile;
}

function cityLabel(city) {
  const bits = [city.name];
  if (city.admin && city.admin.toLowerCase() !== city.name.toLowerCase()) bits.push(city.admin);
  if (city.country) bits.push(city.country);
  return bits.join(", ");
}

function sameLocation(a, b) {
  return Math.abs(a.latitude - b.latitude) < COORD_EPSILON &&
    Math.abs(a.longitude - b.longitude) < COORD_EPSILON;
}

function cleanCity(raw) {
  if (!raw || typeof raw !== "object") return null;
  const name = String(raw.name ?? "").trim().slice(0, 80);
  const latitude = Number(raw.latitude);
  const longitude = Number(raw.longitude);
  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return {
    name,
    admin: String(raw.admin ?? "").trim().slice(0, 80),
    country: String(raw.country ?? "").trim().slice(0, 80),
    latitude,
    longitude,
  };
}

function loadConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (!raw || typeof raw !== "object") return { cities: [], units: "C", theme: "greenit", selected: 0, refreshSeconds: REFRESH_SECONDS };
    const cities = [];
    if (Array.isArray(raw.cities)) {
      for (const item of raw.cities.slice(0, MAX_CITIES)) {
        const city = cleanCity(item);
        if (city) cities.push(city);
      }
    }
    const units = String(raw.units || "C").toUpperCase();
    const theme = String(raw.theme || "greenit").toLowerCase();
    const refreshSeconds = Math.max(60, Math.min(3600, Number.isFinite(Number(raw.refreshSeconds)) ? Number(raw.refreshSeconds) : REFRESH_SECONDS));
    const selected = cities.length ? Math.max(0, Math.min(cities.length - 1, Number.isInteger(Number(raw.selected)) ? Number(raw.selected) : 0)) : 0;
    return {
      cities,
      units: UNITS.includes(units) ? units : "C",
      theme: THEMES.includes(theme) ? theme : "greenit",
      selected,
      refreshSeconds,
    };
  } catch {
    return { cities: [], units: "C", theme: "greenit", selected: 0, refreshSeconds: REFRESH_SECONDS };
  }
}

function saveConfig() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state.config));
  } catch {
    /* storage unavailable */
  }
}

function keyFor(city) {
  return `${city.latitude},${city.longitude}`;
}

function selectedCity() {
  const cities = state.config.cities;
  if (!cities.length) return null;
  const index = Math.max(0, Math.min(cities.length - 1, state.config.selected));
  return cities[index];
}

function addCity(city) {
  if (state.config.cities.some((c) => sameLocation(c, city))) return false;
  if (state.config.cities.length >= MAX_CITIES) return false;
  state.config.cities.push(city);
  state.config.selected = state.config.cities.length - 1;
  saveConfig();
  return true;
}

function removeCity(index) {
  if (index < 0 || index >= state.config.cities.length) return null;
  const [removed] = state.config.cities.splice(index, 1);
  state.config.selected = Math.max(0, Math.min(state.config.cities.length - 1, index));
  const key = keyFor(removed);
  state.forecasts.delete(key);
  state.air.delete(key);
  state.errors.delete(key);
  state.fetchedAt.delete(key);
  saveConfig();
  return removed;
}

function moveCity(index, delta) {
  const target = index + delta;
  if (index < 0 || index >= state.config.cities.length || target < 0 || target >= state.config.cities.length) return;
  const list = state.config.cities;
  [list[index], list[target]] = [list[target], list[index]];
  state.config.selected = target;
  saveConfig();
}

function selectCity(index) {
  if (index >= 0 && index < state.config.cities.length) {
    state.config.selected = index;
    saveConfig();
  }
}

// ── formatting ───────────────────────────────────────────────────────────
function formatTemp(c, units = state.config.units) {
  const value = units === "F" ? c * 9 / 5 + 32 : c;
  return `${Math.round(value)}°${units === "F" ? "F" : "C"}`;
}
function formatWind(kmh, units = state.config.units) {
  return units === "F" ? `${Math.round(kmh * 0.621371)} mph` : `${Math.round(kmh)} km/h`;
}
function formatRain(mm, units = state.config.units) {
  return units === "F" ? `${(mm / 25.4).toFixed(2)} in` : `${mm.toFixed(1)} mm`;
}
function windDirection(deg) {
  const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return names[Math.round(deg / 45) % 8];
}
function weatherText(code) { return WEATHER_TEXT[code] || "mixed weather"; }
function conditionKind(code, isDay = true) {
  if (code === 0 || code === 1) return isDay ? "clear" : "night";
  if (code === 2) return isDay ? "partly" : "night";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if ([51, 53, 55, 56, 57].includes(code)) return "drizzle";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snow";
  if ([95, 96, 99].includes(code)) return "storm";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return "rain";
  return "cloudy";
}
const CLOUD_D = "M46 48H19a12 12 0 0 1-1.6-23.9A16 16 0 0 1 48 26a11 11 0 0 1-2 22z";
function iconSvg(body) {
  return `<svg class="wx-ic" viewBox="0 0 64 64" aria-hidden="true" focusable="false">${body}</svg>`;
}
function cloudShape(cls = "cloud") {
  return `<path class="${cls}" d="${CLOUD_D}"/>`;
}
function sunShape(cx, cy, r, inner, outer) {
  let rays = "";
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 4 * i;
    const x1 = (cx + Math.cos(a) * inner).toFixed(1);
    const y1 = (cy + Math.sin(a) * inner).toFixed(1);
    const x2 = (cx + Math.cos(a) * outer).toFixed(1);
    const y2 = (cy + Math.sin(a) * outer).toFixed(1);
    rays += `M${x1} ${y1}L${x2} ${y2}`;
  }
  return `<circle class="sun-disc" cx="${cx}" cy="${cy}" r="${r}"/><path class="sun-ray" d="${rays}"/>`;
}
function moonShape() {
  return `<path class="moon" d="M32 8a16 16 0 0 0 24 24 24 24 0 1 1-24-24z"/>` +
    `<circle class="moon-dot" cx="46" cy="13" r="1.9"/><circle class="moon-dot" cx="55" cy="22" r="1.3"/>` +
    `<circle class="moon-dot" cx="57" cy="12" r="1"/>`;
}
function weatherIcon(code, isDay = true) {
  const kind = conditionKind(code, isDay);
  if (kind === "clear") return iconSvg(sunShape(32, 32, 11, 18, 26));
  if (kind === "night" && (code === 0 || code === 1)) return iconSvg(moonShape());
  if (kind === "night") {
    return iconSvg(`<g transform="translate(6 2) scale(.72)">${moonShape()}</g>` +
      `<g transform="translate(4 10)">${cloudShape()}</g>`);
  }
  if (kind === "partly") {
    return iconSvg(`${sunShape(21, 21, 8, 12.5, 16.5)}<g transform="translate(4 10)">${cloudShape()}</g>`);
  }
  if (kind === "cloudy") {
    return iconSvg(`<g transform="translate(11 7) scale(.72)">${cloudShape("cloud cloud-back")}</g>` +
      `<g transform="translate(-2 8)">${cloudShape()}</g>`);
  }
  if (kind === "fog") {
    return iconSvg(`<g transform="translate(0 -6)">${cloudShape()}</g>` +
      `<path class="fog" d="M13 50h38M18 57h30M24 64h18"/>`);
  }
  if (kind === "drizzle") {
    return iconSvg(`<g transform="translate(0 -5)">${cloudShape()}</g>` +
      `<path class="rain" d="M25 47l-1.6 5M37 47l-1.6 5M49 47l-1.6 5"/>`);
  }
  if (kind === "snow") {
    return iconSvg(`<g transform="translate(0 -5)">${cloudShape()}</g>` +
      `<circle class="snow" cx="24" cy="50" r="2.6"/><circle class="snow" cx="36" cy="56" r="2.6"/>` +
      `<circle class="snow" cx="48" cy="50" r="2.6"/>`);
  }
  if (kind === "storm") {
    return iconSvg(`<g transform="translate(0 -6)">${cloudShape()}</g>` +
      `<path class="bolt" d="M34 41l-9 13h7l-3 10 11-14h-7l5-9z"/>`);
  }
  return iconSvg(`<g transform="translate(0 -5)">${cloudShape()}</g>` +
    `<path class="rain" d="M24 47l-3 8M36 47l-3 8M48 47l-3 8"/>`);
}
const UI_ICONS = {
  feels: `<path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4.5 4.5 0 1 0 4 0Z"/><path d="M12 9v7"/>`,
  humidity: `<path d="M12 3s6 6.3 6 10.2a6 6 0 0 1-12 0C6 9.3 12 3 12 3Z"/>`,
  wind: `<path d="M3 8h10a3 3 0 1 0-3-3"/><path d="M3 12h15a3 3 0 1 1-3 3"/><path d="M3 16h8"/>`,
  uv: `<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>`,
  rain: `<path d="M7 15a4.5 4.5 0 0 1 .6-9 6 6 0 0 1 11.4 2A3.8 3.8 0 0 1 18 15H7Z"/><path d="M8 18l-1 3M12 18l-1 3M16 18l-1 3"/>`,
};
function uiIcon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${UI_ICONS[name] || ""}</svg>`;
}
function aqiLabel(aqi) {
  if (aqi <= 20) return "good";
  if (aqi <= 40) return "fair";
  if (aqi <= 60) return "moderate";
  if (aqi <= 80) return "poor";
  if (aqi <= 100) return "very poor";
  return "extreme";
}
function aqiClass(aqi) {
  if (aqi <= 20) return "aqi-good";
  if (aqi <= 40) return "aqi-fair";
  if (aqi <= 60) return "aqi-moderate";
  if (aqi <= 80) return "aqi-poor";
  if (aqi <= 100) return "aqi-verypoor";
  return "aqi-extreme";
}
function sparkline(values, width = 12) {
  const points = values.filter((v) => Number.isFinite(v)).slice(0, width);
  if (!points.length) return "";
  const low = Math.min(...points);
  const high = Math.max(...points);
  if (high - low < 0.1) return "─".repeat(points.length);
  const blocks = "▁▂▃▄▅▆▇█";
  return points.map((v) => blocks[Math.round((v - low) / (high - low) * (blocks.length - 1))]).join("");
}
function weekday(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return dateStr.slice(5);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"][day];
}
function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

// ── Open-Meteo API ───────────────────────────────────────────────────────
async function requestJson(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    if (!payload || typeof payload !== "object") throw new Error("unexpected response");
    return payload;
  } catch (err) {
    if (err && err.name === "AbortError") throw new WeatherError("could not reach Open-Meteo: request timed out");
    if (err instanceof WeatherError) throw err;
    throw new WeatherError(`could not reach Open-Meteo: ${err.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

function number(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function requiredNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new WeatherError("response is missing a required reading");
  return n;
}

async function searchCities(name) {
  const query = String(name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!query) throw new WeatherError("city name is empty");
  const params = new URLSearchParams({ name: query, count: "6", language: "en", format: "json" });
  const payload = await requestJson(`${GEOCODE_URL}?${params}`);
  const cities = [];
  for (const item of payload.results || []) {
    if (!item || typeof item !== "object") continue;
    const latitude = Number(item.latitude);
    const longitude = Number(item.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) continue;
    const cityName = String(item.name || "").trim();
    if (!cityName) continue;
    cities.push({
      name: cityName.slice(0, 80),
      admin: String(item.admin1 || "").trim().slice(0, 80),
      country: String(item.country || "").trim().slice(0, 80),
      latitude,
      longitude,
    });
  }
  if (!cities.length) throw new WeatherError(`no city found for "${query}"`);
  return cities;
}

async function fetchForecast(city, days = 7) {
  const params = new URLSearchParams({
    latitude: String(city.latitude),
    longitude: String(city.longitude),
    current: "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,uv_index",
    hourly: "temperature_2m,precipitation_probability,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max,wind_speed_10m_max",
    timezone: "auto",
    forecast_days: String(Math.max(1, Math.min(16, days))),
  });
  const payload = await requestJson(`${FORECAST_URL}?${params}`);
  const current = payload.current;
  const hourly = payload.hourly;
  const daily = payload.daily;
  if (!current || !hourly || !daily) throw new WeatherError("Open-Meteo response is missing forecast sections");
  const hourTimes = Array.isArray(hourly.time) ? hourly.time : [];
  const hourTemps = hourly.temperature_2m || [];
  const hourRain = hourly.precipitation_probability || [];
  const hourCodes = hourly.weather_code || [];
  const currentHour = String(current.time || "").slice(0, 13);
  let start = 0;
  if (currentHour) {
    const idx = hourTimes.findIndex((t) => String(t).slice(0, 13) >= currentHour);
    if (idx >= 0) start = idx;
  }
  const hours = [];
  for (let offset = 0; offset < 24; offset++) {
    const index = start + offset;
    if (index >= hourTimes.length) break;
    if (index < hourTemps.length && hourTemps[index] === null) continue;
    hours.push({
      time: String(hourTimes[index] || ""),
      temperatureC: number(hourTemps[index]),
      precipitationChance: Math.max(0, Math.min(100, Math.round(number(hourRain[index])))),
      code: Math.round(number(hourCodes[index])),
    });
  }
  const dailyTimes = Array.isArray(daily.time) ? daily.time : [];
  const outDays = [];
  for (let index = 0; index < Math.min(dailyTimes.length, days); index++) {
    if (Array.isArray(daily.temperature_2m_max) && daily.temperature_2m_max[index] === null) continue;
    if (Array.isArray(daily.temperature_2m_min) && daily.temperature_2m_min[index] === null) continue;
    outDays.push({
      date: String(dailyTimes[index]),
      highC: number((daily.temperature_2m_max || [])[index]),
      lowC: number((daily.temperature_2m_min || [])[index]),
      code: Math.round(number((daily.weather_code || [])[index])),
      precipitationChance: Math.max(0, Math.min(100, Math.round(number((daily.precipitation_probability_max || [])[index])))),
      uv: number((daily.uv_index_max || [])[index]),
      sunrise: String((daily.sunrise || [])[index] || "--:--").slice(-5),
      sunset: String((daily.sunset || [])[index] || "--:--").slice(-5),
    });
  }
  return {
    currentTime: String(current.time || ""),
    temperatureC: requiredNumber(current.temperature_2m),
    feelsLikeC: requiredNumber(current.apparent_temperature),
    humidity: Math.round(requiredNumber(current.relative_humidity_2m)),
    precipitationMm: number(current.precipitation),
    code: Math.round(number(current.weather_code)),
    isDay: Boolean(current.is_day ?? 1),
    windKmh: number(current.wind_speed_10m),
    windDirection: Math.round(number(current.wind_direction_10m)),
    uv: number(current.uv_index),
    hours,
    days: outDays,
  };
}

async function fetchAirQuality(city) {
  const params = new URLSearchParams({
    latitude: String(city.latitude),
    longitude: String(city.longitude),
    current: "european_aqi,pm2_5,pm10",
    timezone: "auto",
  });
  const payload = await requestJson(`${AIR_URL}?${params}`);
  const current = payload.current;
  if (!current) throw new WeatherError("Open-Meteo air response is missing current data");
  if (current.european_aqi === null || current.european_aqi === undefined) throw new WeatherError("Open-Meteo air response is missing AQI");
  return { aqi: Math.round(number(current.european_aqi)), pm2_5: number(current.pm2_5), pm10: number(current.pm10) };
}

// ── rendering ────────────────────────────────────────────────────────────
function setBusy(busy) {
  state.busy = busy;
  const el = $("#busy");
  if (!el) return;
  el.hidden = !busy;
  $("#btn-refresh").disabled = busy;
}

function setStatus(message) {
  const el = $("#statusbar");
  if (el) el.textContent = message;
}

function setFooter() {
  const city = selectedCity();
  if (!city) {
    setStatus(
      isMobile()
        ? "No cities yet · tap ＋ Add city · © Open-Meteo.com (CC BY 4.0)"
        : "No cities yet · press a to add one · © Open-Meteo.com (CC BY 4.0)"
    );
    return;
  }
  const updated = state.lastUpdate
    ? state.lastUpdate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
    : "waiting";
  setStatus(`${city.name} · ${state.config.units} · ${updated} · © Open-Meteo.com (CC BY 4.0)`);
}

function applyTheme() {
  document.documentElement.dataset.theme = state.config.theme;
  const themeBtn = $("#btn-theme");
  const themeLbl = $("#theme-label") || (themeBtn && themeBtn.querySelector(".btn-lbl"));
  if (themeLbl) themeLbl.textContent = `Theme: ${THEME_LABELS[state.config.theme]}`;
  const unitsBtn = $("#btn-units");
  const unitsLbl = unitsBtn && unitsBtn.querySelector(".btn-lbl");
  if (unitsLbl) unitsLbl.textContent = `°${state.config.units}`;
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && bg) meta.setAttribute("content", bg);
}

function renderCities() {
  const list = $("#cities");
  if (!list) return;
  const cities = state.config.cities;
  $("#empty-cities").hidden = cities.length > 0;
  $("#city-count").textContent = `${cities.length} / ${MAX_CITIES}`;
  list.innerHTML = cities.map((city, index) => {
    const forecast = state.forecasts.get(keyFor(city));
    const temp = forecast ? `<span class="city-temp">${formatTemp(forecast.temperatureC)}</span>` : "";
    const active = index === state.config.selected ? " active" : "";
    const icon = forecast ? weatherIcon(forecast.code, forecast.isDay) : "";
    const sub = city.admin && city.admin.toLowerCase() !== city.name.toLowerCase() ? city.admin : city.country;
    return `<li class="city-item${active}" data-index="${index}">
      <span class="city-ic" aria-hidden="true">${icon}</span>
      <span class="city-meta">
        <span class="city-name" title="${esc(cityLabel(city))}">${esc(city.name)}</span>
        <span class="city-sub">${esc(sub || "")}</span>
      </span>
      ${temp}
      <span class="city-btns">
        <button class="icon-btn" data-act="up" data-index="${index}" title="Move up" aria-label="Move ${esc(city.name)} up">↑</button>
        <button class="icon-btn" data-act="down" data-index="${index}" title="Move down" aria-label="Move ${esc(city.name)} down">↓</button>
        <button class="icon-btn" data-act="remove" data-index="${index}" title="Remove city" aria-label="Remove ${esc(city.name)}">✕</button>
      </span>
    </li>`;
  }).join("");
  const activeEl = list.querySelector(".city-item.active");
  if (activeEl && list.scrollWidth > list.clientWidth) {
    activeEl.scrollIntoView({ block: "nearest", inline: "center" });
  }
}

function clearForecastPanels() {
  $("#air").className = "air dim";
  $("#air").textContent = "—";
  $("#days-body").innerHTML = "";
  $("#hours-strip").innerHTML = "";
  $("#hourly-body").innerHTML = "";
  $("#hourly-wrap").hidden = true;
  $("#hours-strip").hidden = false;
  $("#hours-label").textContent = "NEXT HOURS";
  const btn = $("#btn-hourly");
  if (btn) btn.textContent = isMobile() ? "Full table" : "h · full table";
}

function renderSelection() {
  const city = selectedCity();
  const current = $("#current");
  renderCities();
  if (!city) {
    current.removeAttribute("data-cond");
    current.innerHTML = `<span class="hero-glyph" aria-hidden="true">${weatherIcon(2, true)}</span>` + (isMobile()
      ? `<p class="dim">No cities saved yet.<br><br>Tap <strong>Add city</strong> to search Open-Meteo and add a city.<br>Current weather, air quality and forecasts will appear here.</p>`
      : `<p class="dim">No cities saved yet.<br><br>Press <kbd>a</kbd> to search the Open-Meteo geocoder and add a city.<br>Current weather, air quality and forecasts will appear here.</p>`);
    clearForecastPanels();
    setFooter();
    return;
  }
  const key = keyFor(city);
  const forecast = state.forecasts.get(key);
  const error = state.errors.get(key);
  if (!forecast) {
    current.removeAttribute("data-cond");
    if (error) {
      const retryHint = isMobile()
        ? "Check your connection, then tap <strong>Refresh</strong> to retry."
        : "Check your connection, then press <kbd>r</kbd> to retry.";
      current.innerHTML = `<span class="hero-glyph" aria-hidden="true">${weatherIcon(3, true)}</span>
        <p class="place">${esc(cityLabel(city))}</p>
        <p class="error-box"><span>⚠</span><span>could not load the forecast</span></p>
        <p class="dim">${esc(error)}</p>
        <p class="dim">${retryHint}</p>`;
    } else {
      current.innerHTML = `<p class="place">${esc(cityLabel(city))}</p>
        <div class="loading-row"><span class="spinner"></span><span>Loading forecast…</span></div>`;
    }
    $("#air").className = "air dim";
    $("#air").textContent = "—";
    $("#days-body").innerHTML = "";
    $("#hours-strip").innerHTML = "";
    $("#hourly-body").innerHTML = "";
    $("#hourly-wrap").hidden = true;
    $("#hours-strip").hidden = false;
    $("#hours-label").textContent = "NEXT HOURS";
    $("#btn-hourly").textContent = isMobile() ? "Full table" : "h · full table";
    setFooter();
    return;
  }
  renderForecast(forecast, key);
  setFooter();
}

function metricHtml(icon, label, value) {
  return `<div class="metric"><span class="metric-ic">${uiIcon(icon)}</span>` +
    `<span class="metric-text"><small>${label}</small><strong>${value}</strong></span></div>`;
}

function renderForecast(forecast, key) {
  const units = state.config.units;
  const city = selectedCity();
  const current = $("#current");
  const today = forecast.days[0];
  const localTime = forecast.currentTime.length >= 16 ? forecast.currentTime.slice(11, 16) : "";
  const trendValues = forecast.hours.slice(0, 12).map((h) => h.temperatureC);
  const trend = sparkline(trendValues);
  const kind = conditionKind(forecast.code, forecast.isDay);
  current.dataset.cond = kind;
  let html = `<span class="hero-glyph" aria-hidden="true">${weatherIcon(forecast.code, forecast.isDay)}</span>
    <p class="place">${esc(cityLabel(city))}${localTime ? ` <span class="dim">· ${localTime} local</span>` : ""}</p>
    <div class="hero-main">
      <span class="temp-big">${formatTemp(forecast.temperatureC, units)}</span>
      <div class="hero-cond">
        <span class="sky"><span class="sky-icon">${weatherIcon(forecast.code, forecast.isDay)}</span>${weatherText(forecast.code)}</span>
        ${today ? `<span class="hi-lo">H ${formatTemp(today.highC, units)} · L ${formatTemp(today.lowC, units)}</span>` : ""}
      </div>
    </div>
    <div class="metrics">
      ${metricHtml("feels", "Feels like", formatTemp(forecast.feelsLikeC, units))}
      ${metricHtml("humidity", "Humidity", `${forecast.humidity}%`)}
      ${metricHtml("wind", "Wind", `${formatWind(forecast.windKmh, units)} ${windDirection(forecast.windDirection)}`)}
      ${metricHtml("uv", "UV index", `${Math.round(forecast.uv)}`)}
      ${metricHtml("rain", "Rain now", formatRain(forecast.precipitationMm, units))}
    </div>`;
  if (trend) {
    const low = formatTemp(Math.min(...trendValues), units);
    const high = formatTemp(Math.max(...trendValues), units);
    html += `<div class="hero-foot"><span class="trend-label">12h trend</span><span class="spark">${trend}</span><span class="hi-lo">${low} → ${high}</span></div>`;
  }
  if (state.errors.has(key)) {
    const fetched = state.fetchedAt.get(key);
    const when = fetched ? fetched.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "earlier";
    html += `<div class="stale">⚠ last refresh failed — showing cached data from ${when}</div>`;
  }
  current.innerHTML = html;

  const air = state.air.get(key);
  const airEl = $("#air");
  if (air) {
    const cls = aqiClass(air.aqi);
    airEl.className = `air ${cls}`;
    const pct = Math.max(4, Math.min(100, Math.round(air.aqi)));
    airEl.innerHTML = `<div class="aqi-head">
        <span class="aqi-badge">AQI ${air.aqi}</span>
        <span class="aqi-word">${aqiLabel(air.aqi)}</span>
        <span class="aqi-pols"><span>PM2.5 <strong>${Math.round(air.pm2_5)}</strong> µg/m³</span><span>PM10 <strong>${Math.round(air.pm10)}</strong> µg/m³</span></span>
      </div>
      <div class="aqi-meter" role="img" aria-label="Air quality index ${air.aqi}"><span class="aqi-fill" style="width:${pct}%"></span></div>`;
  } else {
    airEl.className = "air dim";
    airEl.textContent = "air quality unavailable";
  }

  const days = $("#days-body");
  const weekLow = forecast.days.length ? Math.min(...forecast.days.map((d) => d.lowC)) : 0;
  const weekHigh = forecast.days.length ? Math.max(...forecast.days.map((d) => d.highC)) : 1;
  const span = Math.max(0.1, weekHigh - weekLow);
  days.innerHTML = forecast.days.map((day, index) => {
    const left = Math.max(0, Math.min(100, ((day.lowC - weekLow) / span) * 100));
    const width = Math.min(100 - left, Math.max(6, ((day.highC - day.lowC) / span) * 100));
    return `<div class="day-row${index === 0 ? " today" : ""}" role="row">
      <span class="day-name" role="cell"><strong>${weekday(day.date)}</strong><small>${day.date.slice(5)}</small></span>
      <span class="day-sky" role="cell">${weatherIcon(day.code)}<span>${weatherText(day.code)}</span></span>
      <span class="day-low num" role="cell">${formatTemp(day.lowC, units)}</span>
      <span class="day-range" role="cell"><span class="range-track"><span class="range-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></span></span></span>
      <span class="day-high num" role="cell">${formatTemp(day.highC, units)}</span>
      <span class="day-rain" role="cell">${day.precipitationChance}%</span>
      <span class="day-uv" role="cell">${Math.round(day.uv)}</span>
      <span class="day-sun" role="cell">${day.sunrise}–${day.sunset}</span>
    </div>`;
  }).join("");

  const hours = forecast.hours;
  $("#hours-strip").innerHTML = hours.length
    ? hours.slice(0, 6).map((hour, index) => {
      const hourNum = Number(hour.time.slice(11, 13));
      const isDay = hourNum >= 6 && hourNum < 18;
      const rain = hour.precipitationChance;
      return `<div class="hour-chip${index === 0 ? " now" : ""}">
        <div class="t">${hour.time.slice(-5)}</div>
        <div class="i">${weatherIcon(hour.code, isDay)}</div>
        <div class="v">${formatTemp(hour.temperatureC, units)}</div>
        <div class="r"><span>${rain}%</span><span class="rainbar"><i style="width:${rain}%"></i></span></div>
      </div>`;
    }).join("")
    : `<p class="dim">No hourly data</p>`;
  $("#hourly-body").innerHTML = hours.map((hour) => {
    const hourNum = Number(hour.time.slice(11, 13));
    const isDay = hourNum >= 6 && hourNum < 18;
    return `<tr>
      <td class="num">${hour.time.slice(-5)}</td>
      <td>${weatherIcon(hour.code, isDay)} ${weatherText(hour.code)}</td>
      <td class="num">${formatTemp(hour.temperatureC, units)}</td>
      <td class="num">${hour.precipitationChance}%</td>
    </tr>`;
  }).join("");
  setHourlyVisibility(hours.length);
}

function setHourlyVisibility(hasHours) {
  const label = $("#hours-label");
  const strip = $("#hours-strip");
  const table = $("#hourly-wrap");
  const btn = $("#btn-hourly");
  const mobile = isMobile();
  if (!hasHours) {
    label.textContent = "NEXT HOURS";
    strip.hidden = false;
    table.hidden = true;
    btn.textContent = mobile ? "Full table" : "h · full table";
    return;
  }
  if (state.hourlyMode) {
    label.textContent = mobile ? "NEXT 24 HOURS" : "NEXT 24 HOURS  ·  h to collapse";
    strip.hidden = true;
    table.hidden = false;
    btn.textContent = mobile ? "Collapse" : "h · collapse";
  } else {
    label.textContent = mobile ? "NEXT HOURS" : "NEXT HOURS  ·  h for full table";
    strip.hidden = false;
    table.hidden = true;
    btn.textContent = mobile ? "Full table" : "h · full table";
  }
}

// ── refresh loop ─────────────────────────────────────────────────────────
function cityPresent(city) {
  return state.config.cities.some((saved) => sameLocation(saved, city));
}

async function refreshWorker(gen) {
  setBusy(true);
  try {
    for (const city of [...state.config.cities]) {
      if (gen !== state.refreshGen) return;
      try {
        const forecast = await fetchForecast(city);
        if (gen !== state.refreshGen) return;
        if (!cityPresent(city)) continue;
        const key = keyFor(city);
        state.forecasts.set(key, forecast);
        state.errors.delete(key);
        const now = new Date();
        state.fetchedAt.set(key, now);
        state.lastUpdate = now;
        renderSelection();
      } catch (err) {
        if (gen !== state.refreshGen) return;
        if (!cityPresent(city)) continue;
        state.errors.set(keyFor(city), err.message || String(err));
        renderSelection();
        setStatus(`${cityLabel(city)}: ${err.message || err}`);
        continue;
      }
      try {
        const air = await fetchAirQuality(city);
        if (gen !== state.refreshGen) return;
        if (!cityPresent(city)) continue;
        state.air.set(keyFor(city), air);
        const current = selectedCity();
        if (current && sameLocation(current, city)) renderSelection();
      } catch {
        /* air quality stays unavailable for this city */
      }
    }
  } finally {
    if (gen === state.refreshGen) setBusy(false);
  }
}

function actionRefresh() {
  if (!state.config.cities.length) {
    renderSelection();
    return;
  }
  const gen = ++state.refreshGen;
  refreshWorker(gen);
}

// ── modals ───────────────────────────────────────────────────────────────
let modalKind = "";
function openModal(html, kind, onMount) {
  modalKind = kind;
  const overlay = $("#overlay");
  const modal = $("#modal");
  modal.innerHTML = html;
  overlay.hidden = false;
  if (onMount) onMount(modal);
}
function closeModal() {
  modalKind = "";
  state.geocodeGen += 1;
  $("#overlay").hidden = true;
  $("#modal").innerHTML = "";
}

function openAddCity() {
  openModal(`
    <h2>ADD A CITY</h2>
    <div class="field">
      <input id="city-input" type="text" maxlength="80" placeholder="City name, e.g. Tokyo" autocomplete="off" enterkeyhint="search" inputmode="search">
      <button id="city-search" class="primary">Search</button>
    </div>
    <p id="add-error" class="error-box" hidden></p>
    <div class="row"><button id="city-cancel">Cancel</button></div>
    <p class="dim desktop-only">Enter to search · Esc to cancel</p>
    <p class="dim mobile-only">Tap Search to find a city.</p>`, "add", (modal) => {
    const input = $("#city-input", modal);
    const errorEl = $("#add-error", modal);
    const go = async () => {
      const name = input.value.trim();
      if (!name) return;
      const gen = ++state.geocodeGen;
      setStatus(`searching ${name}…`);
      errorEl.hidden = true;
      $("#city-search", modal).disabled = true;
      try {
        const cities = await searchCities(name);
        if (gen !== state.geocodeGen) return;
        openCityPicker(cities);
      } catch (err) {
        if (gen !== state.geocodeGen) return;
        errorEl.textContent = err.message || String(err);
        errorEl.hidden = false;
        $("#city-search", modal).disabled = false;
        setStatus(err.message || String(err));
      }
    };
    $("#city-search", modal).addEventListener("click", go);
    $("#city-cancel", modal).addEventListener("click", closeModal);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        go();
      }
    });
    input.focus();
  });
}

function openCityPicker(cities) {
  openModal(`
    <h2>MATCHES</h2>
    <ul class="match-list">
      ${cities.map((city, i) => `<li><button data-i="${i}"><span>${esc(cityLabel(city))}</span><small>${city.latitude.toFixed(2)}, ${city.longitude.toFixed(2)}</small></button></li>`).join("")}
    </ul>
    <div class="row"><button id="pick-cancel">Cancel</button></div>
    <p class="dim desktop-only">Click or press Enter to add · Esc to cancel</p>
    <p class="dim mobile-only">Tap a city to add it.</p>`, "pick", (modal) => {
    const buttons = $$(".match-list button", modal);
    buttons.forEach((btn) => btn.addEventListener("click", () => {
      const city = cities[Number(btn.dataset.i)];
      closeModal();
      addCityFlow(city);
    }));
    $("#pick-cancel", modal).addEventListener("click", closeModal);
    buttons[0]?.focus();
  });
}

function addCityFlow(city) {
  if (!addCity(city)) {
    setStatus("could not add (duplicate or limit reached)");
    return;
  }
  renderSelection();
  setStatus(`added ${cityLabel(city)}`);
  actionRefresh();
}

function openRemoveConfirm() {
  const city = selectedCity();
  if (!city) return;
  openModal(`
    <h2>REMOVE CITY?</h2>
    <p>${esc(cityLabel(city))}</p>
    <div class="row"><button id="rm-yes" class="danger">Remove</button><button id="rm-no">Keep</button></div>
    <p class="dim desktop-only">y remove · n / Esc keep</p>
    <p class="dim mobile-only">Tap Remove or Keep.</p>`, "remove", (modal) => {
    const remove = () => {
      const index = state.config.selected;
      closeModal();
      const removed = removeCity(index);
      renderSelection();
      if (removed) setStatus(`removed ${removed.name}`);
    };
    $("#rm-yes", modal).addEventListener("click", remove);
    $("#rm-no", modal).addEventListener("click", closeModal);
  });
}

function openCompare() {
  const rows = state.config.cities.map((city) => {
    const forecast = state.forecasts.get(keyFor(city));
    const air = state.air.get(keyFor(city));
    if (!forecast) return `<tr><td>${esc(city.name)}</td><td>loading</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;
    return `<tr>
      <td>${esc(city.name)}</td>
      <td class="num"><strong>${formatTemp(forecast.temperatureC)}</strong></td>
      <td>${weatherIcon(forecast.code, forecast.isDay)} ${weatherText(forecast.code)}</td>
      <td class="num">${formatTemp(forecast.feelsLikeC)}</td>
      <td class="num">${forecast.humidity}%</td>
      <td class="num">${formatWind(forecast.windKmh)}</td>
      <td class="num">${formatRain(forecast.precipitationMm)}</td>
      <td class="num">${air ? `<span class="${aqiClass(air.aqi)}">${air.aqi}</span>` : "—"}</td>
    </tr>`;
  }).join("");
  if (!rows) {
    setStatus("no saved cities yet");
    return;
  }
  openModal(`
    <h2>ALL CITIES</h2>
    <div class="table-wrap"><table class="weather-table">
      <thead><tr><th>City</th><th>Now</th><th>Sky</th><th>Feels</th><th>Humidity</th><th>Wind</th><th>Rain</th><th>AQI</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <div class="row"><button id="compare-close">Close</button></div>
    <p class="dim desktop-only">v / Esc close</p>
    <p class="dim mobile-only">Tap Close to return.</p>`, "compare", (modal) => {
    $("#compare-close", modal).addEventListener("click", closeModal);
    modal.querySelector("#compare-close")?.focus();
  });
}

function openHelp() {
  if (isMobile()) {
    const tips = [
      ["Tap a city", "switch saved city"], ["Swipe left / right", "next or previous city"],
      ["Add city", "search and add a city"], ["Refresh", "reload weather now"],
      ["°C / °F", "switch units"], ["Theme", "cycle colour themes"],
      ["All cities", "compare saved cities"], ["The Channel", "forecast broadcast mode"],
      ["Swipe / controls", "change Channel segments · Close exits"],
    ];
    openModal(`
      <h2>TOUCH GUIDE</h2>
      <div class="help-grid">${tips.map(([k, d]) => `<span>${esc(k)}</span><span>${esc(d)}</span>`).join("")}</div>
      <div class="row"><button id="help-close">Close</button></div>`, "help", (modal) => {
      $("#help-close", modal).addEventListener("click", closeModal);
    });
    return;
  }
  const items = [
    ["a", "add a city"], ["d", "remove the selected city"], ["↑ / ↓", "choose a saved city"],
    ["[ / ]", "move city up / down"], ["r", "refresh now"], ["h", "toggle full 24-hour table"],
    ["u", "Celsius / Fahrenheit"], ["t", "cycle theme"], ["v", "compare all cities"],
    ["c", "The Channel broadcast mode"], ["?", "key help"],
  ];
  openModal(`
    <h2>KEYS</h2>
    <div class="help-grid">${items.map(([k, d]) => `<span>${esc(k)}</span><span>${esc(d)}</span>`).join("")}</div>
    <p class="dim">The Channel: ← / → or space change segment · Esc closes</p>
    <div class="row"><button id="help-close">Close</button></div>`, "help", (modal) => {
    $("#help-close", modal).addEventListener("click", closeModal);
  });
}

// ── The Channel ──────────────────────────────────────────────────────────
const CHANNEL_SEGMENTS = ["NOW", "7-DAY OUTLOOK", "HOURLY FORECAST", "LOCAL FORECAST"];
let channelMusic = null, channelUnlockBound = false;
function unlockChannelAudio() {
  const m = channelMusic;
  if (!m) return;
  if (m.ctx.state !== "running" && typeof m.ctx.resume === "function") {
    try { const p = m.ctx.resume(); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
  }
}
function bindChannelUnlock() {
  if (channelUnlockBound) return;
  channelUnlockBound = true;
  for (const ev of ["pointerdown", "keydown", "touchstart"]) {
    document.addEventListener(ev, unlockChannelAudio, { passive: true });
  }
}
const CHANNEL_BPM = 82;
const CHANNEL_STEP = 60 / CHANNEL_BPM / 2; // one eighth note, in seconds
const CHANNEL_SWING = CHANNEL_STEP * 0.1;
const CHANNEL_BARS = 16;
const CHANNEL_TOTAL_STEPS = CHANNEL_BARS * 8;
const CHANNEL_LOOKAHEAD = 0.14;
const CHANNEL_MASTER_GAIN = 0.8;
const CHANNEL_PROGRESSION = [
  "Fmaj9", "Fmaj9", "Dm9", "Dm9",
  "Gm9", "Gm9", "C13", "C13",
  "Fmaj9", "Fmaj9", "Am7", "Dm9",
  "Gm9", "C13", "Fmaj9", "C13sus",
];
const CHANNEL_CHORDS = {
  Fmaj9: { root: 41, voicing: [57, 60, 64, 67] },
  Dm9: { root: 38, voicing: [53, 57, 60, 64] },
  Gm9: { root: 43, voicing: [53, 58, 62, 69] },
  C13: { root: 36, voicing: [52, 58, 62, 69] },
  Am7: { root: 45, voicing: [52, 55, 60, 64] },
  C13sus: { root: 36, voicing: [53, 58, 62, 67] },
};
// [eighth-step within bar, MIDI note, length in steps, velocity]
const CHANNEL_LEAD_BARS = [
  [[1, 69, 1.4, 0.78], [3, 72, 0.9, 0.68], [4, 76, 2.3, 0.82]],
  [[2, 74, 0.9, 0.70], [4, 72, 0.9, 0.66], [5, 69, 2.2, 0.74]],
  [[1, 69, 0.9, 0.72], [2, 74, 1.6, 0.80], [4, 77, 1.4, 0.84], [6, 76, 1.4, 0.74]],
  [[0, 74, 1.8, 0.80], [3, 72, 0.9, 0.66], [4, 69, 2.8, 0.76]],
  [[0, 70, 1.4, 0.78], [2, 74, 0.85, 0.76], [3, 77, 1.7, 0.82], [5, 74, 0.9, 0.68], [6, 70, 1.4, 0.68]],
  [[0, 69, 1.6, 0.76], [2, 67, 0.9, 0.64], [3, 69, 1.3, 0.70], [5, 70, 0.9, 0.70], [6, 69, 1.4, 0.68]],
  [[0, 67, 0.9, 0.68], [2, 69, 0.9, 0.70], [3, 72, 1.3, 0.78], [5, 76, 0.9, 0.76], [6, 74, 1.7, 0.76]],
  [[0, 72, 1.6, 0.78], [2, 69, 1.2, 0.70], [4, 67, 2.0, 0.66]],
  [[1, 69, 1.4, 0.78], [3, 72, 0.9, 0.70], [4, 77, 2.0, 0.84]],
  [[1, 76, 1.3, 0.78], [3, 74, 0.9, 0.70], [4, 72, 2.2, 0.74]],
  [[1, 76, 0.9, 0.74], [2, 72, 1.3, 0.72], [4, 69, 1.8, 0.76], [6, 72, 1.3, 0.68]],
  [[0, 74, 1.7, 0.80], [2, 77, 1.2, 0.80], [4, 76, 0.9, 0.72], [5, 74, 1.8, 0.74]],
  [[0, 70, 1.3, 0.76], [2, 69, 0.9, 0.66], [3, 67, 1.7, 0.72], [5, 74, 1.3, 0.74]],
  [[0, 76, 1.3, 0.80], [2, 74, 0.9, 0.72], [4, 72, 1.3, 0.74], [6, 69, 0.9, 0.68], [7, 72, 0.8, 0.60]],
  [[0, 77, 1.8, 0.84], [3, 72, 0.9, 0.68], [4, 69, 2.6, 0.76]],
  [[2, 74, 1.3, 0.68], [4, 72, 1.5, 0.68], [6, 69, 1.5, 0.62]],
];
const CHANNEL_LEAD_BY_STEP = new Map();
CHANNEL_LEAD_BARS.forEach((notes, bar) => {
  for (const [pos, midi, dur, vel] of notes) {
    const step = bar * 8 + pos;
    if (!CHANNEL_LEAD_BY_STEP.has(step)) CHANNEL_LEAD_BY_STEP.set(step, []);
    CHANNEL_LEAD_BY_STEP.get(step).push({ step, midi, dur, vel });
  }
});
function channelHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}
function channelReverb(ctx, seconds, decay) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  const conv = ctx.createConvolver();
  conv.buffer = buf;
  return conv;
}
function channelShaperCurve(drive) {
  const n = 1024;
  const curve = new Float32Array(n);
  const norm = Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}
function channelSend(ctx, from, to, amount) {
  const g = ctx.createGain();
  g.gain.value = amount;
  from.connect(g);
  g.connect(to);
  return g;
}
function channelPan(ctx, source, pan) {
  if (typeof ctx.createStereoPanner !== "function") return source;
  const p = ctx.createStereoPanner();
  p.pan.value = pan;
  source.connect(p);
  return p;
}
// Warm tine electric piano: stacked sine partials with a fast bell ping.
function channelRhodes(ctx, bus, midi, t, dur, vel) {
  const f = channelHz(midi);
  const voice = ctx.createGain();
  voice.gain.value = 1;
  const out = channelPan(ctx, voice, ((midi % 5) - 2) * 0.14);
  out.connect(bus);
  const level = Math.max(0.05, vel);
  const tail = Math.max(0.25, dur);
  const partial = (ratio, gainScale, attack, ring) => {
    if (f * ratio > 8000) return;
    const end = t + Math.min(tail, ring);
    const span = Math.max(0.1, end - t);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = f * ratio;
    const peak = level * gainScale;
    const mid = t + Math.max(attack + 0.01, Math.min(0.2, span * 0.35));
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(Math.max(peak * 0.22, 0.0002), mid);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    o.connect(g);
    g.connect(voice);
    o.start(t);
    o.stop(end + 0.03);
  };
  partial(1, 0.085, 0.008, tail);
  partial(2, 0.024, 0.005, 0.9);
  partial(3, 0.009, 0.004, 0.45);
  partial(14, 0.006, 0.002, 0.12);
}
function channelPad(ctx, bus, midi, t, dur, vol) {
  const f = channelHz(midi);
  const out = ctx.createGain();
  const hold = Math.max(0.6, dur - 0.55);
  out.gain.setValueAtTime(0.0001, t);
  out.gain.linearRampToValueAtTime(vol, t + 0.55);
  out.gain.setValueAtTime(vol, t + hold);
  out.gain.setTargetAtTime(0.0001, t + hold, 0.28);
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 760;
  filter.Q.value = 0.6;
  filter.connect(out);
  for (const [type, cents, scale] of [["triangle", -5, 0.6], ["sawtooth", 6, 0.4]]) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = f;
    o.detune.value = cents;
    g.gain.value = scale;
    o.connect(g);
    g.connect(filter);
    o.start(t);
    o.stop(t + dur + 1.2);
  }
  channelPan(ctx, out, ((midi % 4) - 1.5) * 0.1).connect(bus);
}
function channelBass(ctx, bus, midi, t, dur, vel) {
  const f = channelHz(midi);
  const o1 = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const o3 = ctx.createOscillator();
  const g1 = ctx.createGain();
  const g2 = ctx.createGain();
  const g3 = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  const g = ctx.createGain();
  o1.type = "sine";
  o2.type = "triangle";
  o3.type = "sine";
  o1.frequency.value = f;
  o2.frequency.value = f;
  o3.frequency.value = f * 2;
  g1.gain.value = 1;
  g2.gain.value = 0.55;
  g3.gain.value = 0.16;
  o1.connect(g1);
  o2.connect(g2);
  o3.connect(g3);
  g1.connect(filter);
  g2.connect(filter);
  g3.connect(filter);
  filter.type = "lowpass";
  filter.Q.value = 0.7;
  filter.frequency.setValueAtTime(680, t);
  filter.frequency.exponentialRampToValueAtTime(260, t + Math.max(0.1, dur * 0.85));
  const peak = Math.max(0.02, vel) * 0.15;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.018);
  g.gain.exponentialRampToValueAtTime(Math.max(peak * 0.45, 0.0002), t + Math.min(0.22, dur * 0.5));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  filter.connect(g);
  g.connect(bus);
  for (const o of [o1, o2, o3]) {
    o.start(t);
    o.stop(t + dur + 0.03);
  }
}
function channelLead(ctx, bus, midi, t, dur, vel) {
  const f = channelHz(midi);
  const filter = ctx.createBiquadFilter();
  const g = ctx.createGain();
  filter.type = "lowpass";
  filter.Q.value = 0.9;
  filter.frequency.setValueAtTime(1100, t);
  filter.frequency.linearRampToValueAtTime(2100, t + 0.09);
  filter.frequency.linearRampToValueAtTime(1500, t + Math.max(0.16, dur));
  filter.connect(g);
  const oscillators = [];
  for (const [type, detune, scale] of [["triangle", -3, 0.8], ["sine", 4, 0.45], ["sawtooth", 0, 0.16]]) {
    const o = ctx.createOscillator();
    const og = ctx.createGain();
    o.type = type;
    o.frequency.value = f;
    o.detune.value = detune;
    og.gain.value = scale;
    o.connect(og);
    og.connect(filter);
    oscillators.push(o);
  }
  const lfo = ctx.createOscillator();
  const lfoGain = ctx.createGain();
  lfo.type = "sine";
  lfo.frequency.value = 5.2;
  lfoGain.gain.setValueAtTime(0, t);
  lfoGain.gain.linearRampToValueAtTime(f * 0.007, t + Math.min(0.32, dur * 0.5));
  lfo.connect(lfoGain);
  for (const o of oscillators) lfoGain.connect(o.frequency);
  const peak = Math.max(0.02, vel) * 0.075;
  const end = t + dur;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.06);
  g.gain.linearRampToValueAtTime(peak * 0.82, t + Math.min(0.2, dur * 0.4));
  g.gain.setTargetAtTime(0.0001, Math.max(t + 0.12, end - 0.14), 0.045);
  g.connect(bus);
  for (const o of oscillators) {
    o.start(t);
    o.stop(end + 0.35);
  }
  lfo.start(t);
  lfo.stop(end + 0.35);
}
function channelNoiseBuffer(ctx) {
  const len = Math.max(1, Math.floor(ctx.sampleRate));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}
function channelKick(ctx, bus, t, vel) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = "sine";
  o.frequency.setValueAtTime(105, t);
  o.frequency.exponentialRampToValueAtTime(46, t + 0.12);
  const peak = Math.max(0.05, vel) * 0.2;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
  o.connect(g);
  g.connect(bus);
  o.start(t);
  o.stop(t + 0.3);
}
function channelPerc(ctx, bus, buf, t, dur, vol, filterType, freq, q, attack) {
  const src = ctx.createBufferSource();
  const f = ctx.createBiquadFilter();
  const g = ctx.createGain();
  src.buffer = buf;
  f.type = filterType;
  f.frequency.value = freq;
  f.Q.value = q;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f);
  f.connect(g);
  g.connect(bus);
  src.start(t, (t * 3.7) % 0.7);
  src.stop(t + dur + 0.02);
}
function scheduleChannelStep(m, step, gridTime) {
  const ctx = m.ctx;
  const bar = Math.floor(step / 8);
  const pos = step % 8;
  const chord = CHANNEL_CHORDS[CHANNEL_PROGRESSION[bar % CHANNEL_PROGRESSION.length]];
  const nextChord = CHANNEL_CHORDS[CHANNEL_PROGRESSION[(bar + 1) % CHANNEL_PROGRESSION.length]];
  const t = gridTime + (pos % 2 === 1 ? CHANNEL_SWING : 0);
  if (pos === 0) {
    chord.voicing.forEach((midi, idx) => {
      channelRhodes(ctx, m.epBus, midi, t + idx * 0.006, 6.2 * CHANNEL_STEP, 0.72);
      channelPad(ctx, m.padBus, midi, t, 8.6 * CHANNEL_STEP, 0.026);
    });
  }
  if (pos === 5) {
    chord.voicing.slice(1).forEach((midi, idx) => {
      channelRhodes(ctx, m.epBus, midi, t + idx * 0.006, 2.5 * CHANNEL_STEP, 0.4);
    });
  }
  if (pos === 7 && bar % 4 === 3) {
    channelRhodes(ctx, m.epBus, chord.voicing[chord.voicing.length - 1] + 12, t, 1.7 * CHANNEL_STEP, 0.26);
  }
  const root = chord.root;
  const nextRoot = nextChord.root;
  const approach = nextRoot >= root ? nextRoot - 1 : nextRoot + 2;
  if (pos === 0) channelBass(ctx, m.bassBus, root, t, 1.5 * CHANNEL_STEP, 0.9);
  if (pos === 2) channelBass(ctx, m.bassBus, root + 7, t, 0.85 * CHANNEL_STEP, 0.6);
  if (pos === 3 && bar % 2 === 1) channelBass(ctx, m.bassBus, root + 12, t, 0.8 * CHANNEL_STEP, 0.45);
  if (pos === 4) channelBass(ctx, m.bassBus, bar % 2 === 1 ? root + 7 : root, t, 1.2 * CHANNEL_STEP, 0.75);
  if (pos === 6) channelBass(ctx, m.bassBus, approach, t, 0.9 * CHANNEL_STEP, 0.55);
  if (pos === 0 || pos === 4) channelKick(ctx, m.drumBus, t, pos === 0 ? 0.95 : 0.8);
  if (bar % 2 === 1 && pos === 6) channelKick(ctx, m.drumBus, t, 0.4);
  if (pos === 2 || pos === 6) {
    channelPerc(ctx, m.drumBus, m.noise, t, 0.18, pos === 2 ? 0.075 : 0.062, "bandpass", 1900, 0.8, 0.012);
  }
  channelPerc(ctx, m.drumBus, m.noise, t, pos % 2 === 1 ? 0.045 : 0.03, pos % 2 === 1 ? 0.02 : 0.013, "highpass", 7200, 0.7, 0.003);
  if (pos === 3 || pos === 7) {
    channelPerc(ctx, m.drumBus, m.noise, t, 0.07, 0.011, "bandpass", 4600, 1.1, 0.015);
  }
  if (pos === 7 && (bar === 7 || bar === 15)) {
    channelPerc(ctx, m.drumBus, m.noise, t + CHANNEL_STEP * 0.5, 0.12, 0.05, "bandpass", 2100, 0.8, 0.008);
  }
  const lead = CHANNEL_LEAD_BY_STEP.get(step);
  if (lead) {
    for (const ev of lead) {
      channelLead(ctx, m.leadBus, ev.midi, t, Math.max(0.12, ev.dur * CHANNEL_STEP - 0.02), ev.vel);
    }
  }
}
function channelMusicTick(m) {
  if (channelMusic !== m) return;
  const ctx = m.ctx;
  if (ctx.state !== "running") {
    m.next = null;
    return;
  }
  const now = ctx.currentTime;
  if (m.next === null) m.next = now + 0.08;
  if (m.next < now) {
    const skipped = Math.ceil((now - m.next) / CHANNEL_STEP);
    m.step = (m.step + skipped) % CHANNEL_TOTAL_STEPS;
    m.next += skipped * CHANNEL_STEP;
  }
  while (m.next < now + CHANNEL_LOOKAHEAD) {
    scheduleChannelStep(m, m.step, m.next);
    m.step = (m.step + 1) % CHANNEL_TOTAL_STEPS;
    m.next += CHANNEL_STEP;
  }
}
function startChannelMusic() {
  if (channelMusic) return;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) { syncChannelMusicButton(); return; }
  let ctx;
  try { ctx = new Ctor(); } catch { syncChannelMusicButton(); return; }
  bindChannelUnlock();
  const master = ctx.createGain();
  const t0 = ctx.currentTime;
  master.gain.setValueAtTime(0.0001, t0);
  master.gain.linearRampToValueAtTime(CHANNEL_MASTER_GAIN, t0 + 1.1);
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 18;
  comp.ratio.value = 3;
  comp.attack.value = 0.008;
  comp.release.value = 0.25;
  const shaper = ctx.createWaveShaper();
  shaper.curve = channelShaperCurve(1.25);
  shaper.oversample = "2x";
  const tone = ctx.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = 10500;
  tone.Q.value = 0.4;
  const mix = ctx.createGain();
  mix.gain.value = 1;
  mix.connect(shaper);
  shaper.connect(comp);
  comp.connect(master);
  master.connect(tone);
  tone.connect(ctx.destination);
  const reverb = channelReverb(ctx, 1.8, 3.2);
  const reverbWet = ctx.createGain();
  reverbWet.gain.value = 0.55;
  reverb.connect(reverbWet);
  reverbWet.connect(mix);
  const delay = ctx.createDelay(1);
  delay.delayTime.value = CHANNEL_STEP * 1.5;
  const feedback = ctx.createGain();
  feedback.gain.value = 0.26;
  const delayWet = ctx.createGain();
  delayWet.gain.value = 0.3;
  delay.connect(feedback);
  feedback.connect(delay);
  delay.connect(delayWet);
  delayWet.connect(mix);
  const busSends = [
    ["epBus", 0.9, 0.22, 0.07],
    ["padBus", 1, 0.24, 0],
    ["leadBus", 1, 0.3, 0.16],
    ["bassBus", 1, 0, 0],
    ["drumBus", 1, 0.08, 0],
  ];
  const buses = {};
  for (const [name, gain, revAmount, delayAmount] of busSends) {
    const bus = ctx.createGain();
    bus.gain.value = gain;
    bus.connect(mix);
    if (revAmount) channelSend(ctx, bus, reverb, revAmount);
    if (delayAmount) channelSend(ctx, bus, delay, delayAmount);
    buses[name] = bus;
  }
  const noise = channelNoiseBuffer(ctx);
  const m = {
    ctx, master, noise, step: 0, next: null, muted: false, timer: 0,
    epBus: buses.epBus, padBus: buses.padBus, leadBus: buses.leadBus,
    bassBus: buses.bassBus, drumBus: buses.drumBus,
  };
  channelMusic = m;
  ctx.onstatechange = () => {
    if (channelMusic === m) syncChannelMusicButton();
  };
  unlockChannelAudio();
  m.timer = setInterval(() => channelMusicTick(m), 25);
  channelMusicTick(m);
  syncChannelMusicButton();
}
function stopChannelMusic() {
  if (!channelMusic) return;
  const m = channelMusic;
  channelMusic = null;
  clearInterval(m.timer);
  m.ctx.onstatechange = null;
  try {
    m.master.gain.cancelScheduledValues(m.ctx.currentTime);
    m.master.gain.setTargetAtTime(0.0001, m.ctx.currentTime, 0.07);
  } catch { /* ignore */ }
  setTimeout(() => { try { m.ctx.close(); } catch { /* ignore */ } }, 380);
  syncChannelMusicButton();
}
function syncChannelMusicButton() {
  const b = $("#ch-mute");
  if (!b) return;
  if (!channelMusic) {
    b.textContent = "🔇 Music";
    b.disabled = true;
    b.setAttribute("aria-pressed", "true");
    b.title = "Audio is not available in this browser";
    return;
  }
  const running = channelMusic.ctx.state === "running";
  const muted = channelMusic.muted;
  b.disabled = false;
  b.textContent = !running ? "🔈 Music" : (muted ? "🔇 Music" : "🔊 Music");
  b.setAttribute("aria-pressed", muted ? "true" : "false");
  b.title = !running ? "Tap to enable music" : (muted ? "Unmute music" : "Mute music");
}
function toggleChannelMusic() {
  const m = channelMusic;
  if (!m) return;
  if (m.ctx.state !== "running") {
    unlockChannelAudio();
    return;
  }
  m.muted = !m.muted;
  const t = m.ctx.currentTime;
  m.master.gain.cancelScheduledValues(t);
  m.master.gain.setTargetAtTime(m.muted ? 0.0001 : CHANNEL_MASTER_GAIN, t, 0.06);
  syncChannelMusicButton();
}

function channelClock() {
  return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

function openChannel() {
  if (!state.config.cities.length) {
    setStatus(isMobile() ? "no saved cities yet — tap ＋ Add city" : "no saved cities yet — press a to add one");
    return;
  }
  const city = selectedCity();
  const key = keyFor(city);
  state.channel = {
    city,
    forecast: state.forecasts.get(key) || null,
    air: state.air.get(key) || null,
    units: state.config.units,
    segment: 0,
    timers: [],
  };
  const el = $("#channel");
  if (!$("#channel-hint") && !isMobile()) {
    const hint = document.createElement("div");
    hint.className = "channel-hint";
    hint.id = "channel-hint";
    hint.textContent = "← → / space · Esc closes";
    el.appendChild(hint);
  }
  el.hidden = false;
  startChannelMusic();
  renderChannel();
  state.channel.timers.push(setInterval(() => channelMove(1), 5000));
  state.channel.timers.push(setInterval(() => paintChannelLdl(), 30000));
}

function closeChannel() {
  if (state.channel) {
    for (const t of state.channel.timers) clearInterval(t);
    state.channel = null;
  }
  stopChannelMusic();
  syncChannelMusicButton();
  $("#channel").hidden = true;
}

function channelMove(delta) {
  if (!state.channel) return;
  state.channel.segment = (state.channel.segment + delta + CHANNEL_SEGMENTS.length) % CHANNEL_SEGMENTS.length;
  renderChannel();
  for (const t of state.channel.timers) clearInterval(t);
  state.channel.timers = [
    setInterval(() => channelMove(1), 5000),
    setInterval(() => paintChannelLdl(), 30000),
  ];
}

function paintChannelHeader() {
  const ch = state.channel;
  if (!ch) return;
  const title = ch.forecast ? CHANNEL_SEGMENTS[ch.segment] : "STAND BY";
  const header = $("#channel-header");
  if (window.innerWidth >= 720) {
    header.innerHTML = `<span class="flag"> THE WEATHER CHANNEL </span><span class="badge">WEATUI</span><span> LOCAL ON THE 8s · ${esc(title)}</span>`;
  } else {
    header.innerHTML = `<span class="flag"> WEATHER CHANNEL </span><span class="badge">${esc(title)}</span>`;
  }
}

function paintChannelLdl() {
  const ch = state.channel;
  if (!ch) return;
  const el = $("#channel-ldl");
  const f = ch.forecast;
  let base;
  if (!f) {
    base = `LDL · ${cityLabel(ch.city)} · FORECAST DATA TEMPORARILY UNAVAILABLE · STAND BY`;
  } else {
    base = `LDL · ${cityLabel(ch.city)} · NOW ${formatTemp(f.temperatureC, ch.units)} ${weatherText(f.code)} · ` +
      `FEELS ${formatTemp(f.feelsLikeC, ch.units)} · HUMIDITY ${f.humidity}% · ` +
      `WIND ${formatWind(f.windKmh, ch.units)} ${windDirection(f.windDirection)} · ${channelClock()} · `;
  }
  el.innerHTML = `<span>${esc(base + "***   " + base)}</span>`;
}

function channelBodyHtml() {
  const ch = state.channel;
  const f = ch.forecast;
  if (!f) {
    return `<div class="standby"><div class="accent" style="font-size:1.6em;font-weight:800">STAND BY</div>
      <p>The Local Forecast is temporarily unavailable.</p>
      <p style="color:#BFD7FF">Tune back after the next refresh.</p></div>`;
  }
  const units = ch.units;
  const cityName = esc(cityLabel(ch.city).toUpperCase());
  if (ch.segment === 0) {
    let html = `<h3>LOCAL FORECAST FOR ${cityName}</h3>
      <div class="big-temp">${formatTemp(f.temperatureC, units)}</div>
      <div class="sky-line">${weatherIcon(f.code, f.isDay)} ${weatherText(f.code)}</div>
      <p>FEELS LIKE ${formatTemp(f.feelsLikeC, units)} &nbsp; HUMIDITY ${f.humidity}% &nbsp; WIND ${formatWind(f.windKmh, units)} ${windDirection(f.windDirection)}</p>
      <p>UV INDEX ${Math.round(f.uv)} &nbsp; RAIN ${formatRain(f.precipitationMm, units)}</p>`;
    if (ch.air) html += `<p style="color:#B9F06A">AIR QUALITY &nbsp; AQI ${ch.air.aqi} &nbsp; ${aqiLabel(ch.air.aqi)}</p>`;
    return html;
  }
  if (ch.segment === 1) {
    if (!f.days.length) return `<h3>7-DAY OUTLOOK · ${cityName}</h3><p>OUTLOOK UNAVAILABLE</p>`;
    return `<h3>7-DAY OUTLOOK · ${cityName}</h3>
      <table><thead><tr><th>DAY</th><th>SKY</th><th>HIGH</th><th>LOW</th><th>RAIN</th><th>UV</th></tr></thead><tbody>
      ${f.days.map((d) => `<tr><td>${weekday(d.date)}</td><td>${weatherIcon(d.code)} ${weatherText(d.code)}</td><td>${formatTemp(d.highC, units)}</td><td>${formatTemp(d.lowC, units)}</td><td>${d.precipitationChance}%</td><td>${Math.round(d.uv)}</td></tr>`).join("")}
      </tbody></table>`;
  }
  if (ch.segment === 2) {
    if (!f.hours.length) return `<h3>HOURLY FORECAST · ${cityName}</h3><p>HOURLY DATA UNAVAILABLE</p>`;
    return `<h3>HOURLY FORECAST · ${cityName}</h3>
      <table><thead><tr><th>TIME</th><th>SKY</th><th>TEMP</th><th>PRECIP</th></tr></thead><tbody>
      ${f.hours.slice(0, 12).map((h) => `<tr><td>${h.time.slice(-5)}</td><td>${weatherIcon(h.code)} ${weatherText(h.code)}</td><td>${formatTemp(h.temperatureC, units)}</td><td>${h.precipitationChance}%</td></tr>`).join("")}
      </tbody></table>`;
  }
  let html = `<h3>LOCAL FORECAST DISCUSSION · ${cityName}</h3>`;
  if (f.days.length) {
    const today = f.days[0];
    html += `<p>TODAY: ${weatherIcon(today.code)} ${weatherText(today.code)}, high ${formatTemp(today.highC, units)}, low ${formatTemp(today.lowC, units)}, chance of precipitation ${today.precipitationChance}%.</p>
      <p style="color:#8FD3FF">SUNRISE ${today.sunrise} &nbsp; SUNSET ${today.sunset} &nbsp; UV INDEX ${Math.round(today.uv)}</p>`;
  }
  html += `<p>RIGHT NOW: ${weatherIcon(f.code, f.isDay)} ${weatherText(f.code)} at ${formatTemp(f.temperatureC, units)}.</p>
    <p style="color:#BFD7FF">Stay tuned for your complete local forecast, and count on Weatui for weather you can rely on, any time of day.</p>`;
  return html;
}

function renderChannel() {
  if (!state.channel) return;
  paintChannelHeader();
  paintChannelLdl();
  $("#channel-body").innerHTML = channelBodyHtml();
}

// ── events + boot ────────────────────────────────────────────────────────
function cycleTheme() {
  const index = THEMES.indexOf(state.config.theme);
  state.config.theme = THEMES[(index + 1) % THEMES.length];
  saveConfig();
  applyTheme();
  renderSelection();
}

function toggleUnits() {
  state.config.units = state.config.units === "C" ? "F" : "C";
  saveConfig();
  applyTheme();
  renderSelection();
}

function toggleHourly() {
  state.hourlyMode = !state.hourlyMode;
  renderSelection();
}

function moveSelection(delta) {
  const cities = state.config.cities;
  if (!cities.length) return;
  const next = (state.config.selected + delta + cities.length) % cities.length;
  selectCity(next);
  renderSelection();
}

function wireEvents() {
  $("#btn-add").addEventListener("click", openAddCity);
  $("#btn-refresh").addEventListener("click", actionRefresh);
  $("#btn-units").addEventListener("click", toggleUnits);
  $("#btn-theme").addEventListener("click", cycleTheme);
  $("#btn-compare").addEventListener("click", openCompare);
  $("#btn-channel").addEventListener("click", openChannel);
  $("#btn-help").addEventListener("click", openHelp);
  $("#btn-hourly").addEventListener("click", toggleHourly);
  $("#overlay").addEventListener("click", (e) => {
    if (e.target.id === "overlay") closeModal();
  });
  $("#ch-mute").addEventListener("click", toggleChannelMusic);
  $("#ch-prev").addEventListener("click", () => channelMove(-1));
  $("#ch-next").addEventListener("click", () => channelMove(1));
  $("#ch-close").addEventListener("click", closeChannel);
  let touchStart = null;
  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    touchStart = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      t: Date.now(),
      target: e.target,
    };
  }, { passive: true });
  document.addEventListener("touchend", (e) => {
    if (!touchStart) return;
    const start = touchStart;
    touchStart = null;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const dt = Date.now() - start.t;
    if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.5 || dt > 650) return;
    if (state.channel) {
      channelMove(dx < 0 ? 1 : -1);
      return;
    }
    if (!$("#overlay").hidden) return;
    const target = start.target;
    if (target && target.closest && target.closest("input, textarea, select, .city-list, .hours-strip, .table-wrap, .actions")) return;
    moveSelection(dx < 0 ? 1 : -1);
  }, { passive: true });
  $("#cities").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-act]");
    if (btn) {
      e.stopPropagation();
      const index = Number(btn.dataset.index);
      if (btn.dataset.act === "up") {
        moveCity(index, -1);
        renderSelection();
      } else if (btn.dataset.act === "down") {
        moveCity(index, 1);
        renderSelection();
      } else if (btn.dataset.act === "remove") {
        selectCity(index);
        renderSelection();
        openRemoveConfirm();
      }
      return;
    }
    const li = e.target.closest(".city-item");
    if (li) {
      selectCity(Number(li.dataset.index));
      renderSelection();
    }
  });
  document.addEventListener("keydown", (e) => {
    const channelOpen = state.channel !== null;
    if (channelOpen) {
      if (e.key === "Escape" || e.key === "c") { e.preventDefault(); closeChannel(); }
      else if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); channelMove(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); channelMove(-1); }
      return;
    }
    if (!$("#overlay").hidden) {
      if (e.key === "Escape") { e.preventDefault(); closeModal(); return; }
      if (modalKind === "remove") {
        if (e.key === "y" || e.key === "Y") { e.preventDefault(); $("#rm-yes")?.click(); }
        else if (e.key === "n" || e.key === "N") { e.preventDefault(); closeModal(); }
      } else if (modalKind === "help" && e.key === "?") {
        closeModal();
      } else if (modalKind === "compare" && (e.key === "v" || e.key === "V")) {
        closeModal();
      }
      return;
    }
    const tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    switch (e.key) {
      case "a": case "A": e.preventDefault(); openAddCity(); break;
      case "d": case "D": e.preventDefault(); openRemoveConfirm(); break;
      case "r": case "R": e.preventDefault(); actionRefresh(); break;
      case "[": e.preventDefault(); if (state.config.cities.length) { moveCity(state.config.selected, -1); renderSelection(); } break;
      case "]": e.preventDefault(); if (state.config.cities.length) { moveCity(state.config.selected, 1); renderSelection(); } break;
      case "h": case "H": e.preventDefault(); toggleHourly(); break;
      case "u": case "U": e.preventDefault(); toggleUnits(); break;
      case "t": case "T": e.preventDefault(); cycleTheme(); break;
      case "v": case "V": e.preventDefault(); openCompare(); break;
      case "c": case "C": e.preventDefault(); openChannel(); break;
      case "?": e.preventDefault(); openHelp(); break;
      case "ArrowDown": e.preventDefault(); moveSelection(1); break;
      case "ArrowUp": e.preventDefault(); moveSelection(-1); break;
      default: break;
    }
  });
}

function boot() {
  state.config = loadConfig();
  applyTheme();
  syncMobileFlag();
  wireEvents();
  renderSelection();
  let lastMobile = document.body.classList.contains("is-mobile");
  window.addEventListener("resize", () => {
    const mobile = syncMobileFlag();
    if (mobile !== lastMobile) {
      lastMobile = mobile;
      renderSelection();
    }
  });
  if (state.config.cities.length) actionRefresh();
  setInterval(() => {
    if (!document.hidden) actionRefresh();
  }, state.config.refreshSeconds * 1000);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
