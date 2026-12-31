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
  config: { cities: [], units: "C", theme: "greenit", selected: 0, refreshSeconds: REFRESH_SECONDS, crt: true },
  forecasts: new Map(),
  air: new Map(),
  errors: new Map(),
  fetchedAt: new Map(),
  lastUpdate: null,
  hourlyMode: false,
  hourCursor: 0,
  openDay: -1,
  lastKey: "",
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
    if (!raw || typeof raw !== "object") return { cities: [], units: "C", theme: "greenit", selected: 0, refreshSeconds: REFRESH_SECONDS, crt: true };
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
      crt: raw.crt !== false,
    };
  } catch {
    return { cities: [], units: "C", theme: "greenit", selected: 0, refreshSeconds: REFRESH_SECONDS, crt: true };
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
function formatPressure(hpa, units = state.config.units) {
  return units === "F" ? `${(hpa * 0.02953).toFixed(2)} inHg` : `${Math.round(hpa)} hPa`;
}
function formatVisibility(km, units = state.config.units) {
  return units === "F" ? `${(km * 0.621371).toFixed(1)} mi` : `${km.toFixed(1)} km`;
}
function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  return `${Math.floor(total / 3600)}h ${String(Math.floor((total % 3600) / 60)).padStart(2, "0")}m`;
}
function uvLabel(uv) {
  if (uv < 3) return "low";
  if (uv < 6) return "moderate";
  if (uv < 8) return "high";
  if (uv < 11) return "very high";
  return "extreme";
}
function windDirection(deg) {
  const names = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  return names[Math.round(deg / 45) % 8];
}
function weatherText(code) { return WEATHER_TEXT[code] || "mixed weather"; }
function hourIsDay(hour) {
  if (typeof hour.isDay === "boolean") return hour.isDay;
  const n = Number(String(hour.time || "").slice(11, 13));
  return Number.isFinite(n) ? n >= 6 && n < 18 : true;
}
function tempWord(c) {
  if (c < 0) return "freezing";
  if (c < 8) return "cold";
  if (c < 16) return "cool";
  if (c < 23) return "mild";
  if (c < 30) return "warm";
  return "hot";
}
function skyPhrase(code) {
  if (code === 0 || code === 1) return "clear";
  if (code === 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "foggy";
  if ([51, 53, 55, 56, 57].includes(code)) return "drizzly";
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return "rainy";
  if ([71, 73, 75, 77, 85, 86].includes(code)) return "snowy";
  if (code >= 95) return "stormy";
  return "mixed";
}
function weatherStory(forecast, units = state.config.units) {
  const band = tempWord(forecast.temperatureC);
  let story = `${band[0].toUpperCase()}${band.slice(1)} and ${skyPhrase(forecast.code)}.`;
  if (Math.abs(forecast.feelsLikeC - forecast.temperatureC) >= 4) {
    story += ` Feels like ${formatTemp(forecast.feelsLikeC, units)}.`;
  }
  const next12 = forecast.hours.slice(0, 12);
  const nextRain = next12.find((h) => h.precipitationChance >= 40);
  const maxRain = next12.length ? Math.max(...next12.map((h) => h.precipitationChance)) : 0;
  if (nextRain) {
    const when = nextRain.time.length >= 16 ? nextRain.time.slice(-5) : "later";
    story += ` Rain likely around ${when} (${nextRain.precipitationChance}%).`;
  } else if (maxRain >= 20) {
    story += ` A slight rain chance later (${maxRain}%).`;
  } else if (next12.length) {
    story += " No rain expected in the next 12 hours.";
  }
  const gust = Math.max(forecast.windGustsKmh || 0, ...next12.map((h) => h.windGustsKmh || 0));
  if (gust >= 35) story += ` Gusts reach ${formatWind(gust, units)}.`;
  if (forecast.uv >= 6 && forecast.isDay) story += ` UV is ${uvLabel(forecast.uv)} (${Math.round(forecast.uv)}).`;
  return story;
}
function weatherTips(forecast, units = state.config.units) {
  const tips = [];
  const next12 = forecast.hours.slice(0, 12);
  const maxRain = next12.length ? Math.max(...next12.map((h) => h.precipitationChance)) : 0;
  if (maxRain >= 40) tips.push(["Umbrella", `${maxRain}% rain chance in next 12h`]);
  else if (maxRain >= 20) tips.push(["Maybe an umbrella", `${maxRain}% rain chance later`]);
  if (forecast.uv >= 6) tips.push(["Sun protection", `UV ${Math.round(forecast.uv)} (${uvLabel(forecast.uv)})`]);
  if (forecast.feelsLikeC <= 10) tips.push(["Layer up", `Feels like ${formatTemp(forecast.feelsLikeC, units)}`]);
  else if (forecast.feelsLikeC >= 32) tips.push(["Stay cool", `Feels like ${formatTemp(forecast.feelsLikeC, units)}`]);
  const gust = Math.max(forecast.windGustsKmh || 0, ...next12.map((h) => h.windGustsKmh || 0), ...forecast.days.slice(0, 1).map((d) => d.windGustsKmh || 0));
  if (gust >= 35) tips.push(["Windy", `Gusts up to ${formatWind(gust, units)}`]);
  if (forecast.visibilityKm > 0 && forecast.visibilityKm < 2) tips.push(["Low visibility", formatVisibility(forecast.visibilityKm, units)]);
  return tips;
}
function aqiAdvice(aqi) {
  if (aqi <= 20) return "Great air for outdoor plans.";
  if (aqi <= 40) return "Air is fair — enjoy time outside.";
  if (aqi <= 60) return "Moderate air — sensitive groups may ease up.";
  if (aqi <= 80) return "Poor air — limit long outdoor exertion.";
  if (aqi <= 100) return "Very poor air — stay indoors if you can.";
  return "Extreme air — avoid outdoor activity.";
}
function clockMinutes(value) {
  if (!value || value.length < 5 || value[2] !== ":") return null;
  const h = Number(value.slice(0, 2));
  const m = Number(value.slice(3, 5));
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}
function sunProgress(day, currentTime) {
  if (!day) return null;
  const rise = clockMinutes(day.sunrise);
  const set = clockMinutes(day.sunset);
  const now = clockMinutes(String(currentTime || "").slice(11, 16));
  if (rise === null || set === null || now === null || set <= rise) return null;
  if (now <= rise) return 0;
  if (now >= set) return 1;
  return (now - rise) / (set - rise);
}
function daylightState(day, currentTime) {
  if (!day) return "unavailable";
  const rise = clockMinutes(day.sunrise);
  const set = clockMinutes(day.sunset);
  const now = clockMinutes(String(currentTime || "").slice(11, 16));
  if (rise === null || set === null || now === null) return "daylight";
  if (now < rise) return "before sunrise";
  if (now >= set) return "after sunset";
  return "daylight";
}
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
  gusts: `<path d="M3 7h9a2.5 2.5 0 1 0-2.4-3.2"/><path d="M3 12h14a2.5 2.5 0 1 1-2.4 3.2"/><path d="M3 17h6"/>`,
  dew: `<path d="M12 3s5 5.6 5 9a5 5 0 0 1-10 0c0-3.4 5-9 5-9Z"/><path d="M9.5 13.5a2.7 2.7 0 0 0 2.2 2.5"/>`,
  pressure: `<circle cx="12" cy="12" r="8.5"/><path d="M12 12l4-3.5M7 15h10"/>`,
  visibility: `<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.6"/>`,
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
  if (value === null || value === undefined || value === "") return fallback;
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

async function fetchForecast(city, days = 10) {
  const params = new URLSearchParams({
    latitude: String(city.latitude),
    longitude: String(city.longitude),
    current: "temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index,dew_point_2m,visibility",
    hourly: "temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m,precipitation_probability,precipitation,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_gusts_10m,wind_direction_10m,uv_index,visibility,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,apparent_temperature_max,apparent_temperature_min,sunrise,sunset,daylight_duration,sunshine_duration,uv_index_max,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant",
    timezone: "auto",
    forecast_days: String(Math.max(1, Math.min(16, days))),
  });
  const payload = await requestJson(`${FORECAST_URL}?${params}`);
  const current = payload.current;
  const hourly = payload.hourly;
  const daily = payload.daily;
  if (!current || !hourly || !daily) throw new WeatherError("Open-Meteo response is missing forecast sections");
  const series = (obj, key) => (Array.isArray(obj[key]) ? obj[key] : []);
  const hourTimes = series(hourly, "time");
  const hourTemps = series(hourly, "temperature_2m");
  const hourFeels = series(hourly, "apparent_temperature");
  const hourHum = series(hourly, "relative_humidity_2m");
  const hourDew = series(hourly, "dew_point_2m");
  const hourRain = series(hourly, "precipitation_probability");
  const hourPrecip = series(hourly, "precipitation");
  const hourCodes = series(hourly, "weather_code");
  const hourCloud = series(hourly, "cloud_cover");
  const hourWind = series(hourly, "wind_speed_10m");
  const hourGust = series(hourly, "wind_gusts_10m");
  const hourWindDir = series(hourly, "wind_direction_10m");
  const hourUv = series(hourly, "uv_index");
  const hourVis = series(hourly, "visibility");
  const hourDay = series(hourly, "is_day");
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
    const time = String(hourTimes[index] || "");
    const temp = number(hourTemps[index]);
    const feelsRaw = hourFeels[index];
    const feels = feelsRaw === null || feelsRaw === undefined ? temp : number(feelsRaw, temp);
    const dayRaw = hourDay[index];
    const hourNum = Number(time.slice(11, 13));
    const isDay = dayRaw === null || dayRaw === undefined
      ? (Number.isFinite(hourNum) ? hourNum >= 6 && hourNum < 18 : true)
      : Boolean(dayRaw);
    hours.push({
      time,
      temperatureC: temp,
      feelsLikeC: feels,
      dewPointC: number(hourDew[index], temp),
      humidity: Math.max(0, Math.min(100, Math.round(number(hourHum[index])))),
      precipitationChance: Math.max(0, Math.min(100, Math.round(number(hourRain[index])))),
      precipitationMm: number(hourPrecip[index]),
      code: Math.round(number(hourCodes[index])),
      cloudCover: Math.max(0, Math.min(100, Math.round(number(hourCloud[index])))),
      windKmh: number(hourWind[index]),
      windGustsKmh: number(hourGust[index]),
      windDirection: Math.round(number(hourWindDir[index])),
      uv: number(hourUv[index]),
      visibilityKm: Math.max(0, number(hourVis[index])) / 1000,
      isDay,
    });
  }
  const dailyTimes = series(daily, "time");
  const highs = series(daily, "temperature_2m_max");
  const lows = series(daily, "temperature_2m_min");
  const dayCodes = series(daily, "weather_code");
  const dayRain = series(daily, "precipitation_probability_max");
  const dayUv = series(daily, "uv_index_max");
  const sunrises = series(daily, "sunrise");
  const sunsets = series(daily, "sunset");
  const appHighs = series(daily, "apparent_temperature_max");
  const appLows = series(daily, "apparent_temperature_min");
  const dayPrecip = series(daily, "precipitation_sum");
  const dayWind = series(daily, "wind_speed_10m_max");
  const dayGust = series(daily, "wind_gusts_10m_max");
  const dayWindDir = series(daily, "wind_direction_10m_dominant");
  const dayDaylight = series(daily, "daylight_duration");
  const daySunshine = series(daily, "sunshine_duration");
  const outDays = [];
  for (let index = 0; index < Math.min(dailyTimes.length, days); index++) {
    if (index < highs.length && highs[index] === null) continue;
    if (index < lows.length && lows[index] === null) continue;
    const opt = (arr) => (arr[index] === null || arr[index] === undefined ? null : number(arr[index]));
    outDays.push({
      date: String(dailyTimes[index]),
      highC: number(highs[index]),
      lowC: number(lows[index]),
      code: Math.round(number(dayCodes[index])),
      precipitationChance: Math.max(0, Math.min(100, Math.round(number(dayRain[index])))),
      uv: number(dayUv[index]),
      sunrise: String(sunrises[index] || "--:--").slice(-5),
      sunset: String(sunsets[index] || "--:--").slice(-5),
      precipitationMm: number(dayPrecip[index]),
      windSpeedKmh: number(dayWind[index]),
      windGustsKmh: number(dayGust[index]),
      windDirection: Math.round(number(dayWindDir[index])),
      daylightSeconds: Math.round(number(dayDaylight[index])),
      sunshineSeconds: Math.round(number(daySunshine[index])),
      apparentHighC: opt(appHighs),
      apparentLowC: opt(appLows),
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
    pressureHpa: number(current.pressure_msl),
    windGustsKmh: number(current.wind_gusts_10m),
    cloudCover: Math.max(0, Math.min(100, Math.round(number(current.cloud_cover)))),
    dewPointC: number(current.dew_point_2m),
    visibilityKm: Math.max(0, number(current.visibility)) / 1000,
    timezone: String(payload.timezone || ""),
    utcOffsetSeconds: Math.round(number(payload.utc_offset_seconds)),
    hours,
    days: outDays,
  };
}

async function fetchAirQuality(city) {
  const params = new URLSearchParams({
    latitude: String(city.latitude),
    longitude: String(city.longitude),
    current: "european_aqi,us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide",
    timezone: "auto",
  });
  const payload = await requestJson(`${AIR_URL}?${params}`);
  const current = payload.current;
  if (!current) throw new WeatherError("Open-Meteo air response is missing current data");
  if (current.european_aqi === null || current.european_aqi === undefined) throw new WeatherError("Open-Meteo air response is missing AQI");
  return {
    aqi: Math.round(number(current.european_aqi)),
    pm2_5: number(current.pm2_5),
    pm10: number(current.pm10),
    usAqi: current.us_aqi === null || current.us_aqi === undefined ? null : Math.round(number(current.us_aqi)),
    ozone: number(current.ozone),
    no2: number(current.nitrogen_dioxide),
    so2: number(current.sulphur_dioxide),
    co: number(current.carbon_monoxide),
  };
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

function applyCrt() {
  const on = state.config.crt !== false;
  document.documentElement.dataset.crt = on ? "on" : "off";
  const btn = $("#btn-crt");
  if (btn) {
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.title = `CRT effect in The Channel: ${on ? "on" : "off"} (k)`;
  }
  const lbl = $("#crt-label");
  if (lbl) lbl.textContent = `CRT: ${on ? "On" : "Off"}`;
}

function toggleCrt() {
  state.config.crt = !(state.config.crt !== false);
  saveConfig();
  applyCrt();
  setStatus(`CRT effect ${state.config.crt ? "on" : "off"}.`);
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
  $("#sun").className = "sun dim";
  $("#sun").textContent = "—";
  $("#days-body").innerHTML = "";
  $("#hours-strip").innerHTML = "";
  $("#hourly-chart").innerHTML = "";
  $("#hour-detail").innerHTML = "";
  $("#hourly-body").innerHTML = "";
  $("#hourly-wrap").hidden = true;
  $("#hours-strip").hidden = false;
  $("#hours-label").textContent = "Next 24 hours";
  const sub = $("#hours-sub");
  if (sub) sub.textContent = "Hover, tap or use ← → on the chart to inspect an hour";
  const fresh = $("#freshness");
  if (fresh) fresh.textContent = "";
  const btn = $("#btn-hourly");
  if (btn) btn.textContent = isMobile() ? "Full table" : "Full table";
}

function renderSelection() {
  const city = selectedCity();
  const current = $("#current");
  renderCities();
  if (!city) {
    state.lastKey = "";
    current.removeAttribute("data-cond");
    current.innerHTML = `<span class="hero-glyph" aria-hidden="true">${weatherIcon(2, true)}</span>` + (isMobile()
      ? `<p class="dim">No cities saved yet.<br><br>Tap <strong>Add city</strong> to search Open-Meteo and add a city.<br>Current weather, air quality and forecasts will appear here.</p>`
      : `<p class="dim">No cities saved yet.<br><br>Press <kbd>a</kbd> to search the Open-Meteo geocoder and add a city.<br>Current weather, air quality and forecasts will appear here.</p>`);
    clearForecastPanels();
    setFooter();
    return;
  }
  const key = keyFor(city);
  if (state.lastKey !== key) {
    state.lastKey = key;
    state.hourCursor = 0;
    state.openDay = -1;
  }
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
    clearForecastPanels();
    const fresh = $("#freshness");
    if (fresh) fresh.textContent = error ? "Offline" : "Loading…";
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

function selectedForecast() {
  const city = selectedCity();
  return city ? state.forecasts.get(keyFor(city)) || null : null;
}

function renderSun(forecast, units) {
  const el = $("#sun");
  const day = forecast.days[0];
  if (!day || !day.sunrise || day.sunrise === "--:--") {
    el.className = "sun dim";
    el.textContent = "sun times unavailable";
    return;
  }
  const progress = sunProgress(day, forecast.currentTime);
  const p = progress === null ? 0 : progress;
  const stateLabel = daylightState(day, forecast.currentTime);
  const angle = Math.PI - Math.PI * p;
  const cx = 130 + 116 * Math.cos(angle);
  const cy = 94 - 68 * Math.sin(angle);
  const percent = Math.round(p * 100);
  el.className = "sun";
  el.innerHTML = `<div class="sun-wrap">
    <svg class="sun-arc" viewBox="0 0 260 118" role="img" aria-label="Sunrise ${esc(day.sunrise)}, sunset ${esc(day.sunset)}, ${percent}% of daylight elapsed">
      <line class="sun-horizon" x1="4" y1="94" x2="256" y2="94"/>
      <path class="sun-arc-path" d="M14 94 A116 68 0 0 1 246 94"/>
      <line class="sun-now" x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${cx.toFixed(1)}" y2="94"/>
      <circle class="sun-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6"/>
      <text class="sun-time" x="14" y="112" text-anchor="start">${esc(day.sunrise)}</text>
      <text class="sun-time" x="246" y="112" text-anchor="end">${esc(day.sunset)}</text>
    </svg>
    <div class="sun-stats">
      <div><small>Daylight</small><strong>${formatDuration(day.daylightSeconds)}</strong><span>${percent}% · ${esc(stateLabel)}</span></div>
      <div><small>Sunshine</small><strong>${formatDuration(day.sunshineSeconds)}</strong><span>UV peak ${Math.round(day.uv)} (${uvLabel(day.uv)})</span></div>
    </div>
  </div>`;
}

function hourlyChartSvg(forecast, units) {
  const hours = forecast.hours.slice(0, 24);
  if (!hours.length) return `<p class="dim">No hourly data</p>`;
  const W = 720, H = 210, padL = 42, padR = 14, padT = 18, padB = 36;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const cursor = Math.max(0, Math.min(hours.length - 1, state.hourCursor));
  const temps = hours.map((h) => h.temperatureC);
  const feels = hours.map((h) => (h.feelsLikeC ?? h.temperatureC));
  const all = temps.concat(feels);
  let low = Math.min(...all), high = Math.max(...all);
  if (high - low < 2) { high += 1; low -= 1; }
  const span = high - low;
  const xAt = (i) => padL + (hours.length === 1 ? plotW / 2 : (i / (hours.length - 1)) * plotW);
  const yAt = (t) => padT + (1 - (t - low) / span) * plotH;
  let night = "";
  for (let i = 0; i < hours.length; i++) {
    if (hourIsDay(hours[i])) continue;
    const x0 = i === 0 ? padL : (xAt(i - 1) + xAt(i)) / 2;
    const x1 = i === hours.length - 1 ? padL + plotW : (xAt(i) + xAt(i + 1)) / 2;
    night += `<rect class="chart-night" x="${x0.toFixed(1)}" y="${padT}" width="${(x1 - x0).toFixed(1)}" height="${plotH}"/>`;
  }
  let grid = "";
  for (const frac of [0, 0.5, 1]) {
    const value = high - frac * span;
    const y = yAt(value);
    grid += `<line class="chart-grid" x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}"/>` +
      `<text class="chart-axis" x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end">${formatTemp(value, units)}</text>`;
  }
  const barW = Math.max(3, Math.min(12, plotW / hours.length * 0.45));
  const rainBase = H - padB;
  const rainZone = plotH * 0.34;
  let rain = "";
  hours.forEach((h, i) => {
    const pct = Math.max(0, Math.min(100, h.precipitationChance));
    const height = (pct / 100) * rainZone;
    if (height < 1) return;
    rain += `<rect class="chart-rain" x="${(xAt(i) - barW / 2).toFixed(1)}" y="${(rainBase - height).toFixed(1)}" width="${barW.toFixed(1)}" height="${height.toFixed(1)}" rx="2"/>`;
  });
  const path = (vals) => vals.map((v, i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`).join(" ");
  const dots = temps.map((t, i) => `<circle class="chart-dot" cx="${xAt(i).toFixed(1)}" cy="${yAt(t).toFixed(1)}" r="2.3"/>`).join("");
  const cx = xAt(cursor);
  const cyan = yAt(temps[cursor]);
  const xLabels = hours.map((h, i) => i % 3 === 0
    ? `<text class="chart-axis" x="${xAt(i).toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(h.time.slice(-5))}</text>` : "").join("");
  const marker = `<line class="chart-cursor" x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${rainBase}"/>` +
    `<circle class="chart-dot-selected" cx="${cx.toFixed(1)}" cy="${cyan.toFixed(1)}" r="4.5"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="24-hour forecast chart, selected ${esc(hours[cursor].time.slice(-5))} at ${formatTemp(temps[cursor], units)}">${night}${grid}${rain}<path class="chart-temp" d="${path(temps)}"/><path class="chart-feels" d="${path(feels)}"/>${dots}${marker}${xLabels}</svg>`;
}

function renderHourDetail(forecast, units) {
  const el = $("#hour-detail");
  const hour = forecast.hours[state.hourCursor];
  if (!hour) {
    el.innerHTML = "";
    return;
  }
  const feels = hour.feelsLikeC ?? hour.temperatureC;
  el.innerHTML = `<span class="hd-time">${esc(hour.time.slice(-5))}</span>
    <span class="hd-main">${weatherIcon(hour.code, hourIsDay(hour))} <strong>${formatTemp(hour.temperatureC, units)}</strong> · ${esc(weatherText(hour.code))}</span>
    <span class="hd-sub">Feels ${formatTemp(feels, units)} · Rain ${hour.precipitationChance}%${hour.precipitationMm ? ` (${formatRain(hour.precipitationMm, units)})` : ""} · Wind ${formatWind(hour.windKmh, units)} ${windDirection(hour.windDirection)}${hour.windGustsKmh ? ` (gusts ${formatWind(hour.windGustsKmh, units)})` : ""} · UV ${Math.round(hour.uv)}</span>`;
}

function refreshHourlyCursor() {
  const forecast = selectedForecast();
  if (!forecast) return;
  const units = state.config.units;
  state.hourCursor = Math.max(0, Math.min(Math.max(0, forecast.hours.length - 1), state.hourCursor));
  const chart = $("#hourly-chart");
  if (chart) chart.innerHTML = hourlyChartSvg(forecast, units);
  renderHourDetail(forecast, units);
  $$("#hours-strip .hour-chip").forEach((el, i) => {
    const active = i === state.hourCursor;
    el.classList.toggle("now", active);
    el.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function setHourCursor(index) {
  state.hourCursor = index;
  refreshHourlyCursor();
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
  const fetched = state.fetchedAt.get(key);
  const freshness = $("#freshness");
  if (freshness) {
    const when = fetched ? fetched.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "just now";
    freshness.textContent = `${state.errors.has(key) ? "Cached" : "Updated"} ${when} · auto ${Math.round(state.config.refreshSeconds / 60)}m`;
    freshness.classList.toggle("stale", state.errors.has(key));
  }
  current.dataset.cond = kind;
  const windArrow = `<span class="wind-arrow" style="transform:rotate(${Math.round(forecast.windDirection)}deg)" aria-hidden="true">↑</span>`;
  const tips = weatherTips(forecast, units);
  let html = `<span class="hero-glyph" aria-hidden="true">${weatherIcon(forecast.code, forecast.isDay)}</span>
    <p class="place">${esc(cityLabel(city))}${localTime ? ` <span class="dim">· ${localTime} local</span>` : ""}</p>
    <div class="hero-main">
      <span class="temp-big">${formatTemp(forecast.temperatureC, units)}</span>
      <div class="hero-cond">
        <span class="sky"><span class="sky-icon">${weatherIcon(forecast.code, forecast.isDay)}</span>${weatherText(forecast.code)}</span>
        ${today ? `<span class="hi-lo">H ${formatTemp(today.highC, units)} · L ${formatTemp(today.lowC, units)}</span>` : ""}
      </div>
    </div>
    <p class="story">${esc(weatherStory(forecast, units))}</p>
    ${tips.length ? `<div class="tips">${tips.map(([title, detail]) => `<span class="tip"><strong>${esc(title)}</strong> ${esc(detail)}</span>`).join("")}</div>` : ""}
    <div class="metrics">
      ${metricHtml("feels", "Feels like", formatTemp(forecast.feelsLikeC, units))}
      ${metricHtml("humidity", "Humidity", `${forecast.humidity}%`)}
      ${metricHtml("wind", "Wind", `${formatWind(forecast.windKmh, units)} ${windDirection(forecast.windDirection)} ${windArrow}`)}
      ${metricHtml("gusts", "Gusts", formatWind(forecast.windGustsKmh, units))}
      ${metricHtml("uv", "UV index", `${Math.round(forecast.uv)} · ${uvLabel(forecast.uv)}`)}
      ${metricHtml("rain", "Rain now", formatRain(forecast.precipitationMm, units))}
      ${metricHtml("dew", "Dew point", formatTemp(forecast.dewPointC, units))}
      ${metricHtml("pressure", "Pressure", formatPressure(forecast.pressureHpa, units))}
      ${metricHtml("visibility", "Visibility", formatVisibility(forecast.visibilityKm, units))}
    </div>`;
  if (trend) {
    const low = formatTemp(Math.min(...trendValues), units);
    const high = formatTemp(Math.max(...trendValues), units);
    html += `<div class="hero-foot"><span class="trend-label">12h trend</span><span class="spark">${trend}</span><span class="hi-lo">${low} → ${high}</span></div>`;
  }
  if (state.errors.has(key)) {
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
    const pols = [
      `<span>PM2.5 <strong>${Math.round(air.pm2_5)}</strong> µg/m³</span>`,
      `<span>PM10 <strong>${Math.round(air.pm10)}</strong> µg/m³</span>`,
    ];
    if (air.ozone) pols.push(`<span>O₃ <strong>${Math.round(air.ozone)}</strong> µg/m³</span>`);
    if (air.no2) pols.push(`<span>NO₂ <strong>${Math.round(air.no2)}</strong> µg/m³</span>`);
    if (air.usAqi !== null && air.usAqi !== undefined) pols.push(`<span>US AQI <strong>${air.usAqi}</strong></span>`);
    airEl.innerHTML = `<div class="aqi-head">
        <span class="aqi-badge">AQI ${air.aqi}</span>
        <span class="aqi-word">${aqiLabel(air.aqi)}</span>
        <span class="aqi-pols">${pols.join("")}</span>
      </div>
      <p class="aqi-advice">${esc(aqiAdvice(air.aqi))}</p>
      <div class="aqi-meter" role="img" aria-label="Air quality index ${air.aqi}"><span class="aqi-fill" style="width:${pct}%"></span></div>`;
  } else {
    airEl.className = "air dim";
    airEl.textContent = "air quality unavailable";
  }

  renderSun(forecast, units);

  const days = $("#days-body");
  const weekLow = forecast.days.length ? Math.min(...forecast.days.map((d) => d.lowC)) : 0;
  const weekHigh = forecast.days.length ? Math.max(...forecast.days.map((d) => d.highC)) : 1;
  const span = Math.max(0.1, weekHigh - weekLow);
  if (state.openDay >= forecast.days.length) state.openDay = -1;
  days.innerHTML = forecast.days.map((day, index) => {
    const left = Math.max(0, Math.min(100, ((day.lowC - weekLow) / span) * 100));
    const width = Math.min(100 - left, Math.max(6, ((day.highC - day.lowC) / span) * 100));
    const open = state.openDay === index;
    const detailBits = [
      `Rain ${formatRain(day.precipitationMm, units)} (${day.precipitationChance}%)`,
      `Gusts ${day.windGustsKmh ? formatWind(day.windGustsKmh, units) : "—"} ${day.windGustsKmh ? windDirection(day.windDirection) : ""}`.trim(),
      day.daylightSeconds ? `Daylight ${formatDuration(day.daylightSeconds)}` : "",
      day.sunshineSeconds ? `Sunshine ${formatDuration(day.sunshineSeconds)}` : "",
      day.apparentHighC !== null && day.apparentHighC !== undefined
        ? `Feels H ${formatTemp(day.apparentHighC, units)} / L ${formatTemp(day.apparentLowC ?? day.lowC, units)}` : "",
    ].filter(Boolean);
    return `<div class="day-row${index === 0 ? " today" : ""}" role="row" tabindex="0" data-day="${index}" aria-expanded="${open ? "true" : "false"}">
      <span class="day-name" role="cell"><strong>${weekday(day.date)}</strong><small>${day.date.slice(5)}</small></span>
      <span class="day-sky" role="cell">${weatherIcon(day.code)}<span>${weatherText(day.code)}</span></span>
      <span class="day-low num" role="cell">${formatTemp(day.lowC, units)}</span>
      <span class="day-range" role="cell"><span class="range-track"><span class="range-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></span></span></span>
      <span class="day-high num" role="cell">${formatTemp(day.highC, units)}</span>
      <span class="day-rain" role="cell">${day.precipitationChance}%</span>
      <span class="day-uv" role="cell">${Math.round(day.uv)}</span>
      <span class="day-sun" role="cell">${day.sunrise}–${day.sunset}</span>
    </div>${open ? `<div class="day-detail" role="row"><span>${esc(detailBits.join(" · "))}</span></div>` : ""}`;
  }).join("");

  const hours = forecast.hours;
  state.hourCursor = Math.max(0, Math.min(Math.max(0, hours.length - 1), state.hourCursor));
  $("#hours-strip").innerHTML = hours.length
    ? hours.map((hour, index) => {
      const rain = hour.precipitationChance;
      const active = index === state.hourCursor;
      return `<button type="button" class="hour-chip${active ? " now" : ""}${hourIsDay(hour) ? "" : " night"}" data-hour="${index}" aria-pressed="${active ? "true" : "false"}" aria-label="${esc(hour.time.slice(-5))} ${esc(weatherText(hour.code))} ${formatTemp(hour.temperatureC, units)} rain ${rain}%">
        <span class="t">${esc(hour.time.slice(-5))}</span>
        <span class="i">${weatherIcon(hour.code, hourIsDay(hour))}</span>
        <span class="v">${formatTemp(hour.temperatureC, units)}</span>
        <span class="r"><span>${rain}%</span><span class="rainbar"><i style="width:${rain}%"></i></span></span>
      </button>`;
    }).join("")
    : `<p class="dim">No hourly data</p>`;
  $("#hourly-body").innerHTML = hours.map((hour) => {
    const feels = hour.feelsLikeC ?? hour.temperatureC;
    return `<tr>
      <td class="num">${esc(hour.time.slice(-5))}</td>
      <td>${weatherIcon(hour.code, hourIsDay(hour))} ${esc(weatherText(hour.code))}</td>
      <td class="num">${formatTemp(hour.temperatureC, units)}</td>
      <td class="num">${formatTemp(feels, units)}</td>
      <td class="num">${hour.precipitationChance}%</td>
      <td class="num">${formatWind(hour.windKmh, units)} ${windDirection(hour.windDirection)}</td>
      <td class="num">${Math.round(hour.uv)}</td>
    </tr>`;
  }).join("");
  const chart = $("#hourly-chart");
  if (chart) chart.innerHTML = hourlyChartSvg(forecast, units);
  renderHourDetail(forecast, units);
  setHourlyVisibility(hours.length);
}

function setHourlyVisibility(hasHours) {
  const label = $("#hours-label");
  const strip = $("#hours-strip");
  const table = $("#hourly-wrap");
  const chart = $("#hourly-chart");
  const detail = $("#hour-detail");
  const btn = $("#btn-hourly");
  const sub = $("#hours-sub");
  const mobile = isMobile();
  if (!hasHours) {
    label.textContent = "Next 24 hours";
    strip.hidden = false;
    table.hidden = true;
    chart.hidden = true;
    detail.hidden = true;
    btn.textContent = "Full table";
    if (sub) sub.textContent = "Hourly data is not available for this forecast";
    return;
  }
  if (state.hourlyMode) {
    label.textContent = mobile ? "Next 24 hours" : "Next 24 hours · table";
    strip.hidden = true;
    table.hidden = false;
    chart.hidden = true;
    detail.hidden = true;
    btn.textContent = "Chart";
    if (sub) sub.textContent = "All 24 hours in a compact table · h to return to the chart";
  } else {
    label.textContent = mobile ? "Next 24 hours" : "Next 24 hours · chart";
    strip.hidden = false;
    table.hidden = true;
    chart.hidden = false;
    detail.hidden = false;
    btn.textContent = "Full table";
    if (sub) sub.textContent = "Hover, tap or use ← → on the chart to inspect an hour · h for the table";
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
    if (!forecast) return `<tr><td>${esc(city.name)}</td><td>loading</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;
    return `<tr>
      <td>${esc(city.name)}</td>
      <td class="num"><strong>${formatTemp(forecast.temperatureC)}</strong></td>
      <td>${weatherIcon(forecast.code, forecast.isDay)} ${weatherText(forecast.code)}</td>
      <td class="num">${formatTemp(forecast.feelsLikeC)}</td>
      <td class="num">${forecast.humidity}%</td>
      <td class="num">${formatWind(forecast.windKmh)}</td>
      <td class="num">${formatWind(forecast.windGustsKmh)}</td>
      <td class="num">${formatRain(forecast.precipitationMm)}</td>
      <td class="num">${formatPressure(forecast.pressureHpa)}</td>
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
      <thead><tr><th>City</th><th>Now</th><th>Sky</th><th>Feels</th><th>Humidity</th><th>Wind</th><th>Gust</th><th>Rain</th><th>Pressure</th><th>AQI</th></tr></thead>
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
      ["CRT", "toggle The Channel's CRT screen effect"],
      ["Hour chart", "tap or drag to inspect an hour"],
      ["Day row", "tap to expand rain, gusts and daylight"],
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
    ["[ / ]", "move city up / down"], ["r", "refresh now"], ["h", "toggle hourly chart / table"],
    ["← / →", "chart focused: browse hours"] , ["Enter", "day row focused: expand details"],
    ["u", "Celsius / Fahrenheit"], ["t", "cycle theme"], ["k", "toggle The Channel's CRT effect"],
    ["v", "compare all cities"], ["c", "The Channel broadcast mode"], ["?", "key help"],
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
const CHANNEL_SEGMENTS = ["NOW", "10-DAY OUTLOOK", "HOURLY FORECAST", "LOCAL FORECAST"];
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
  renderChannel();
  state.channel.timers.push(setInterval(() => channelMove(1), 5000));
  state.channel.timers.push(setInterval(() => paintChannelLdl(), 30000));
}

function closeChannel() {
  if (state.channel) {
    for (const t of state.channel.timers) clearInterval(t);
    state.channel = null;
  }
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
      <p style="color:#FFFFFF">${esc(weatherStory(f, units))}</p>
      <p>FEELS LIKE ${formatTemp(f.feelsLikeC, units)} &nbsp; HUMIDITY ${f.humidity}% &nbsp; WIND ${formatWind(f.windKmh, units)} ${windDirection(f.windDirection)} &nbsp; GUSTS ${formatWind(f.windGustsKmh, units)}</p>
      <p>UV INDEX ${Math.round(f.uv)} (${uvLabel(f.uv)}) &nbsp; RAIN ${formatRain(f.precipitationMm, units)} &nbsp; PRESSURE ${formatPressure(f.pressureHpa, units)}</p>`;
    if (ch.air) html += `<p style="color:#B9F06A">AIR QUALITY &nbsp; AQI ${ch.air.aqi} &nbsp; ${aqiLabel(ch.air.aqi)} &nbsp; ${esc(aqiAdvice(ch.air.aqi))}</p>`;
    return html;
  }
  if (ch.segment === 1) {
    if (!f.days.length) return `<h3>10-DAY OUTLOOK · ${cityName}</h3><p>OUTLOOK UNAVAILABLE</p>`;
    return `<h3>10-DAY OUTLOOK · ${cityName}</h3>
      <table><thead><tr><th>DAY</th><th>SKY</th><th>HIGH</th><th>LOW</th><th>RAIN</th><th>GUST</th><th>UV</th></tr></thead><tbody>
      ${f.days.map((d) => `<tr><td>${weekday(d.date)}</td><td>${weatherIcon(d.code)} ${weatherText(d.code)}</td><td>${formatTemp(d.highC, units)}</td><td>${formatTemp(d.lowC, units)}</td><td>${d.precipitationChance}%</td><td>${d.windGustsKmh ? formatWind(d.windGustsKmh, units) : "—"}</td><td>${Math.round(d.uv)}</td></tr>`).join("")}
      </tbody></table>`;
  }
  if (ch.segment === 2) {
    if (!f.hours.length) return `<h3>HOURLY FORECAST · ${cityName}</h3><p>HOURLY DATA UNAVAILABLE</p>`;
    return `<h3>HOURLY FORECAST · ${cityName}</h3>
      <table><thead><tr><th>TIME</th><th>SKY</th><th>TEMP</th><th>FEELS</th><th>PRECIP</th><th>WIND</th></tr></thead><tbody>
      ${f.hours.slice(0, 12).map((h) => {
        const feels = h.feelsLikeC ?? h.temperatureC;
        return `<tr><td>${h.time.slice(-5)}</td><td>${weatherIcon(h.code, hourIsDay(h))} ${weatherText(h.code)}</td><td>${formatTemp(h.temperatureC, units)}</td><td>${formatTemp(feels, units)}</td><td>${h.precipitationChance}%</td><td>${formatWind(h.windKmh, units)} ${windDirection(h.windDirection)}</td></tr>`;
      }).join("")}
      </tbody></table>`;
  }
  let html = `<h3>LOCAL FORECAST DISCUSSION · ${cityName}</h3>`;
  html += `<p style="color:#FFFFFF">${esc(weatherStory(f, units))}</p>`;
  const tips = weatherTips(f, units);
  if (tips.length) html += `<p style="color:#FFE08A">${tips.map(([t, d]) => `${esc(t)}: ${esc(d)}`).join(" &nbsp;·&nbsp; ")}</p>`;
  if (f.days.length) {
    const today = f.days[0];
    html += `<p>TODAY: ${weatherIcon(today.code)} ${weatherText(today.code)}, high ${formatTemp(today.highC, units)}, low ${formatTemp(today.lowC, units)}, chance of precipitation ${today.precipitationChance}%.</p>
      <p style="color:#8FD3FF">SUNRISE ${today.sunrise} &nbsp; SUNSET ${today.sunset} &nbsp; DAYLIGHT ${formatDuration(today.daylightSeconds)} &nbsp; UV INDEX ${Math.round(today.uv)} (${uvLabel(today.uv)})</p>`;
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
  $("#btn-crt").addEventListener("click", toggleCrt);
  $("#btn-compare").addEventListener("click", openCompare);
  $("#btn-channel").addEventListener("click", openChannel);
  $("#btn-help").addEventListener("click", openHelp);
  $("#btn-hourly").addEventListener("click", toggleHourly);
  $("#hours-strip").addEventListener("click", (e) => {
    const chip = e.target.closest(".hour-chip[data-hour]");
    if (chip) setHourCursor(Number(chip.dataset.hour));
  });
  const chart = $("#hourly-chart");
  const pickHour = (e) => {
    const svg = chart.querySelector("svg");
    const forecast = selectedForecast();
    if (!svg || !forecast || !forecast.hours.length) return;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const index = Math.round(ratio * (forecast.hours.length - 1));
    if (index !== state.hourCursor) setHourCursor(index);
  };
  chart.addEventListener("pointermove", (e) => {
    if (e.pointerType === "touch" && e.buttons === 0) return;
    pickHour(e);
  });
  chart.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch" && e.button !== 0) return;
    pickHour(e);
  });
  $("#days-body").addEventListener("click", (e) => {
    const row = e.target.closest(".day-row[data-day]");
    if (!row) return;
    const index = Number(row.dataset.day);
    state.openDay = state.openDay === index ? -1 : index;
    renderSelection();
  });
  $("#overlay").addEventListener("click", (e) => {
    if (e.target.id === "overlay") closeModal();
  });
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
    if (target && target.closest && target.closest("input, textarea, select, .city-list, .hours-strip, .hourly-chart, .table-wrap, .days-panel, .actions")) return;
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
    if (e.target && e.target.closest) {
      if (e.target.closest("#hourly-chart") && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        const forecast = selectedForecast();
        if (forecast && forecast.hours.length) {
          const delta = e.key === "ArrowRight" ? 1 : -1;
          setHourCursor((state.hourCursor + delta + forecast.hours.length) % forecast.hours.length);
        }
        return;
      }
      const dayRow = e.target.closest(".day-row[data-day]");
      if (dayRow && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        const index = Number(dayRow.dataset.day);
        state.openDay = state.openDay === index ? -1 : index;
        renderSelection();
        return;
      }
    }
    switch (e.key) {
      case "a": case "A": e.preventDefault(); openAddCity(); break;
      case "d": case "D": e.preventDefault(); openRemoveConfirm(); break;
      case "r": case "R": e.preventDefault(); actionRefresh(); break;
      case "[": e.preventDefault(); if (state.config.cities.length) { moveCity(state.config.selected, -1); renderSelection(); } break;
      case "]": e.preventDefault(); if (state.config.cities.length) { moveCity(state.config.selected, 1); renderSelection(); } break;
      case "h": case "H": e.preventDefault(); toggleHourly(); break;
      case "u": case "U": e.preventDefault(); toggleUnits(); break;
      case "t": case "T": e.preventDefault(); cycleTheme(); break;
      case "k": case "K": e.preventDefault(); toggleCrt(); break;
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
  applyCrt();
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
