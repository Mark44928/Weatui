"""Open-Meteo client and small weather formatting helpers."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from http.client import HTTPException
from urllib.parse import urlencode
from urllib.request import Request, urlopen

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
AIR_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
USER_AGENT = "weatui/1.0 (Open-Meteo; terminal weather)"
MAX_RESPONSE_BYTES = 2_000_000


class WeatherError(RuntimeError):
    """Network or API payload problem."""


@dataclass(frozen=True, slots=True)
class City:
    name: str
    admin: str
    country: str
    latitude: float
    longitude: float

    @property
    def label(self) -> str:
        bits = [self.name]
        if self.admin and self.admin.lower() != self.name.lower():
            bits.append(self.admin)
        if self.country:
            bits.append(self.country)
        return ", ".join(bits)


@dataclass(frozen=True, slots=True)
class Hour:
    time: str
    temperature_c: float
    precipitation_chance: int
    code: int
    feels_like_c: float | None = None
    dew_point_c: float = 0.0
    humidity: int = 0
    precipitation_mm: float = 0.0
    wind_kmh: float = 0.0
    wind_gusts_kmh: float = 0.0
    wind_direction: int = 0
    uv: float = 0.0
    cloud_cover: int = 0
    visibility_km: float = 0.0
    is_day: bool | None = None


@dataclass(frozen=True, slots=True)
class Day:
    date: str
    high_c: float
    low_c: float
    code: int
    precipitation_chance: int
    uv: float
    sunrise: str
    sunset: str
    precipitation_mm: float = 0.0
    wind_speed_kmh: float = 0.0
    wind_gusts_kmh: float = 0.0
    wind_direction: int = 0
    daylight_seconds: int = 0
    sunshine_seconds: int = 0
    apparent_high_c: float | None = None
    apparent_low_c: float | None = None


@dataclass(frozen=True, slots=True)
class Air:
    aqi: int
    pm2_5: float
    pm10: float
    us_aqi: int | None = None
    ozone: float = 0.0
    no2: float = 0.0
    so2: float = 0.0
    co: float = 0.0


@dataclass(frozen=True, slots=True)
class Forecast:
    current_time: str
    temperature_c: float
    feels_like_c: float
    humidity: int
    precipitation_mm: float
    code: int
    is_day: bool
    wind_kmh: float
    wind_direction: int
    uv: float
    hours: tuple[Hour, ...]
    days: tuple[Day, ...]
    pressure_hpa: float = 0.0
    wind_gusts_kmh: float = 0.0
    cloud_cover: int = 0
    dew_point_c: float = 0.0
    visibility_km: float = 0.0
    timezone: str = ""
    utc_offset_seconds: int = 0


def _request_json(url: str, timeout: float = 12.0) -> dict:
    request = Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read(MAX_RESPONSE_BYTES)
    except (OSError, ValueError, HTTPException) as exc:
        raise WeatherError(f"could not reach Open-Meteo: {exc}") from exc
    try:
        payload = json.loads(raw)
    except (TypeError, ValueError) as exc:
        raise WeatherError("Open-Meteo returned invalid JSON") from exc
    if not isinstance(payload, dict):
        raise WeatherError("Open-Meteo returned an unexpected response")
    return payload


def search_cities(name: str) -> list[City]:
    name = " ".join(name.split())[:80]
    if not name:
        raise WeatherError("city name is empty")
    url = f"{GEOCODE_URL}?{urlencode({'name': name, 'count': 6, 'language': 'en', 'format': 'json'})}"
    payload = _request_json(url)
    cities: list[City] = []
    for item in payload.get("results") or []:
        if not isinstance(item, dict):
            continue
        try:
            latitude = float(item["latitude"])
            longitude = float(item["longitude"])
        except (KeyError, TypeError, ValueError):
            continue
        if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
            continue
        city_name = (item.get("name") or "").strip()
        if not city_name:
            continue
        cities.append(
            City(
                name=city_name[:80],
                admin=(item.get("admin1") or "").strip()[:80],
                country=(item.get("country") or "").strip()[:80],
                latitude=latitude,
                longitude=longitude,
            )
        )
    if not cities:
        raise WeatherError(f"no city found for {name!r}")
    return cities


def _number(value: object, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


def _required_number(value: object) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise WeatherError("response is missing a required reading") from None
    if not math.isfinite(number):
        raise WeatherError("response is missing a required reading")
    return number


def _time_list(value: object) -> list[str]:
    return [str(item) if item is not None else "" for item in value] if isinstance(value, list) else []


def _at(series: object, index: int) -> object:
    return series[index] if isinstance(series, list) and index < len(series) else None


def _optional_number(value: object) -> float | None:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def fetch_forecast(city: City, days: int = 10) -> Forecast:
    days = max(1, min(16, int(days)))
    query = {
        "latitude": city.latitude,
        "longitude": city.longitude,
        "current": (
            "temperature_2m,relative_humidity_2m,apparent_temperature,"
            "is_day,precipitation,weather_code,cloud_cover,pressure_msl,"
            "wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index,"
            "dew_point_2m,visibility"
        ),
        "hourly": (
            "temperature_2m,apparent_temperature,relative_humidity_2m,"
            "dew_point_2m,precipitation_probability,precipitation,weather_code,"
            "cloud_cover,pressure_msl,wind_speed_10m,wind_gusts_10m,"
            "wind_direction_10m,uv_index,visibility,is_day"
        ),
        "daily": (
            "weather_code,temperature_2m_max,temperature_2m_min,"
            "apparent_temperature_max,apparent_temperature_min,"
            "sunrise,sunset,daylight_duration,sunshine_duration,"
            "uv_index_max,precipitation_probability_max,precipitation_sum,"
            "wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant"
        ),
        "timezone": "auto",
        "forecast_days": days,
    }
    payload = _request_json(f"{FORECAST_URL}?{urlencode(query)}")
    current = payload.get("current")
    hourly = payload.get("hourly")
    daily = payload.get("daily")
    if not isinstance(current, dict) or not isinstance(hourly, dict) or not isinstance(daily, dict):
        raise WeatherError("Open-Meteo response is missing forecast sections")

    hour_times = _time_list(hourly.get("time"))
    hour_temps = hourly.get("temperature_2m") or []
    hour_feels = hourly.get("apparent_temperature") or []
    hour_hum = hourly.get("relative_humidity_2m") or []
    hour_dew = hourly.get("dew_point_2m") or []
    hour_rain = hourly.get("precipitation_probability") or []
    hour_precip = hourly.get("precipitation") or []
    hour_codes = hourly.get("weather_code") or []
    hour_cloud = hourly.get("cloud_cover") or []
    hour_wind = hourly.get("wind_speed_10m") or []
    hour_gust = hourly.get("wind_gusts_10m") or []
    hour_wdir = hourly.get("wind_direction_10m") or []
    hour_uv = hourly.get("uv_index") or []
    hour_vis = hourly.get("visibility") or []
    hour_day = hourly.get("is_day") or []
    hours: list[Hour] = []
    # Start from the current hour, not from 00:00 of today
    current_hour = str(current.get("time", ""))[:13]
    start = 0
    if current_hour:
        for i, t in enumerate(hour_times):
            if t[:13] >= current_hour:
                start = i
                break
    for offset, time in enumerate(hour_times[start:start + 24]):
        index = start + offset
        if index < len(hour_temps) and hour_temps[index] is None:
            continue
        try:
            temperature = _number(hour_temps[index])
            rain = int(_number(hour_rain[index]))
            code = int(_number(hour_codes[index]))
            feels = _number(_at(hour_feels, index), temperature)
            visibility_m = max(0.0, _number(_at(hour_vis, index)))
            day_flag = _at(hour_day, index)
            if day_flag is None:
                hour_num = int(time[11:13] or 12) if len(time) >= 13 else 12
                is_day = 6 <= hour_num < 18
            else:
                is_day = bool(day_flag)
            hour = Hour(
                time,
                temperature,
                max(0, min(100, rain)),
                code,
                feels_like_c=feels,
                dew_point_c=_number(_at(hour_dew, index), temperature),
                humidity=max(0, min(100, int(_number(_at(hour_hum, index), 0)))),
                precipitation_mm=_number(_at(hour_precip, index), 0.0),
                wind_kmh=_number(_at(hour_wind, index), 0.0),
                wind_gusts_kmh=_number(_at(hour_gust, index), 0.0),
                wind_direction=int(_number(_at(hour_wdir, index), 0)),
                uv=_number(_at(hour_uv, index), 0.0),
                cloud_cover=max(0, min(100, int(_number(_at(hour_cloud, index), 0)))),
                visibility_km=visibility_m / 1000,
                is_day=is_day,
            )
        except (IndexError, TypeError, ValueError):
            continue
        hours.append(hour)

    daily_times = _time_list(daily.get("time"))
    highs = daily.get("temperature_2m_max") or []
    lows = daily.get("temperature_2m_min") or []
    day_codes = daily.get("weather_code") or []
    day_rain = daily.get("precipitation_probability_max") or []
    day_uv = daily.get("uv_index_max") or []
    sunrises = _time_list(daily.get("sunrise"))
    sunsets = _time_list(daily.get("sunset"))
    app_highs = daily.get("apparent_temperature_max") or []
    app_lows = daily.get("apparent_temperature_min") or []
    day_precip = daily.get("precipitation_sum") or []
    day_wind = daily.get("wind_speed_10m_max") or []
    day_gust = daily.get("wind_gusts_10m_max") or []
    day_wdir = daily.get("wind_direction_10m_dominant") or []
    day_daylight = daily.get("daylight_duration") or []
    day_sunshine = daily.get("sunshine_duration") or []
    out_days: list[Day] = []
    for index, date in enumerate(daily_times[:days]):
        if index < len(highs) and highs[index] is None:
            continue
        if index < len(lows) and lows[index] is None:
            continue
        try:
            out_days.append(
                Day(
                    date=date,
                    high_c=_number(highs[index]),
                    low_c=_number(lows[index]),
                    code=int(_number(day_codes[index])),
                    precipitation_chance=max(0, min(100, int(_number(day_rain[index])))),
                    uv=_number(day_uv[index]),
                    sunrise=sunrises[index][-5:] if index < len(sunrises) else "--:--",
                    sunset=sunsets[index][-5:] if index < len(sunsets) else "--:--",
                    precipitation_mm=_number(_at(day_precip, index), 0.0),
                    wind_speed_kmh=_number(_at(day_wind, index), 0.0),
                    wind_gusts_kmh=_number(_at(day_gust, index), 0.0),
                    wind_direction=int(_number(_at(day_wdir, index), 0)),
                    daylight_seconds=int(_number(_at(day_daylight, index), 0)),
                    sunshine_seconds=int(_number(_at(day_sunshine, index), 0)),
                    apparent_high_c=_optional_number(_at(app_highs, index)),
                    apparent_low_c=_optional_number(_at(app_lows, index)),
                )
            )
        except (IndexError, TypeError, ValueError):
            continue

    return Forecast(
        current_time=str(current.get("time", "")),
        temperature_c=_required_number(current.get("temperature_2m")),
        feels_like_c=_required_number(current.get("apparent_temperature")),
        humidity=int(_required_number(current.get("relative_humidity_2m"))),
        precipitation_mm=_number(current.get("precipitation")),
        code=int(_number(current.get("weather_code"))),
        is_day=bool(current.get("is_day", 1)),
        wind_kmh=_number(current.get("wind_speed_10m")),
        wind_direction=int(_number(current.get("wind_direction_10m"))),
        uv=_number(current.get("uv_index")),
        hours=tuple(hours),
        days=tuple(out_days),
        pressure_hpa=_number(current.get("pressure_msl")),
        wind_gusts_kmh=_number(current.get("wind_gusts_10m")),
        cloud_cover=max(0, min(100, int(_number(current.get("cloud_cover"))))),
        dew_point_c=_number(current.get("dew_point_2m")),
        visibility_km=max(0.0, _number(current.get("visibility"))) / 1000,
        timezone=str(payload.get("timezone") or ""),
        utc_offset_seconds=int(_number(payload.get("utc_offset_seconds"))),
    )


def fetch_air_quality(city: City) -> Air:
    query = {
        "latitude": city.latitude,
        "longitude": city.longitude,
        "current": (
            "european_aqi,us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,"
            "sulphur_dioxide,carbon_monoxide"
        ),
        "timezone": "auto",
    }
    payload = _request_json(f"{AIR_URL}?{urlencode(query)}")
    current = payload.get("current")
    if not isinstance(current, dict):
        raise WeatherError("Open-Meteo air response is missing current data")
    aqi_raw = current.get("european_aqi")
    if aqi_raw is None:
        raise WeatherError("Open-Meteo air response is missing AQI")
    us_raw = current.get("us_aqi")
    return Air(
        aqi=int(_number(aqi_raw)),
        pm2_5=_number(current.get("pm2_5")),
        pm10=_number(current.get("pm10")),
        us_aqi=int(_number(us_raw)) if us_raw is not None else None,
        ozone=_number(current.get("ozone")),
        no2=_number(current.get("nitrogen_dioxide")),
        so2=_number(current.get("sulphur_dioxide")),
        co=_number(current.get("carbon_monoxide")),
    )


def aqi_label(aqi: int) -> str:
    if aqi <= 20:
        return "good"
    if aqi <= 40:
        return "fair"
    if aqi <= 60:
        return "moderate"
    if aqi <= 80:
        return "poor"
    if aqi <= 100:
        return "very poor"
    return "extreme"


def aqi_style(aqi: int) -> str:
    """Rich style colour matching the aqi_label bands (European scale)."""
    if aqi <= 20:
        return "green"
    if aqi <= 40:
        return "yellow"
    if aqi <= 60:
        return "orange1"
    if aqi <= 80:
        return "red"
    if aqi <= 100:
        return "magenta"
    return "bold red"


def sparkline(values: list[float] | tuple[float, ...], width: int = 12) -> str:
    points = [float(v) for v in values if math.isfinite(float(v))][:width]
    if not points:
        return ""
    low, high = min(points), max(points)
    if high - low < 0.1:
        return "─" * len(points)
    blocks = "▁▂▃▄▅▆▇█"
    return "".join(blocks[round((v - low) / (high - low) * (len(blocks) - 1))] for v in points)


def c_to_f(value: float) -> float:
    return value * 9 / 5 + 32


def format_temp(value_c: float, units: str) -> str:
    value = c_to_f(value_c) if units.upper() == "F" else value_c
    return f"{value:.0f}°{'F' if units.upper() == 'F' else 'C'}"


def format_wind(kmh: float, units: str) -> str:
    return f"{kmh * 0.621371:.0f} mph" if units.upper() == "F" else f"{kmh:.0f} km/h"


def format_rain(millimetres: float, units: str) -> str:
    return f"{millimetres / 25.4:.2f} in" if units.upper() == "F" else f"{millimetres:.1f} mm"


def format_pressure(hpa: float, units: str) -> str:
    return f"{hpa * 0.02953:.2f} inHg" if units.upper() == "F" else f"{hpa:.0f} hPa"


def format_visibility(km: float, units: str) -> str:
    return f"{km * 0.621371:.1f} mi" if units.upper() == "F" else f"{km:.1f} km"


def format_duration(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    return f"{total // 3600}h {total % 3600 // 60:02d}m"


def uv_label(uv: float) -> str:
    if uv < 3:
        return "low"
    if uv < 6:
        return "moderate"
    if uv < 8:
        return "high"
    if uv < 11:
        return "very high"
    return "extreme"


def wind_direction(degrees: float) -> str:
    names = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
    return names[round(degrees / 45) % 8]


def weather_text(code: int) -> str:
    table = {
        0: "clear sky",
        1: "mostly clear",
        2: "partly cloudy",
        3: "overcast",
        45: "fog",
        48: "freezing fog",
        51: "light drizzle",
        53: "drizzle",
        55: "heavy drizzle",
        56: "freezing drizzle",
        57: "heavy freezing drizzle",
        61: "light rain",
        63: "rain",
        65: "heavy rain",
        66: "freezing rain",
        67: "heavy freezing rain",
        71: "light snow",
        73: "snow",
        75: "heavy snow",
        77: "snow grains",
        80: "light showers",
        81: "showers",
        82: "violent showers",
        85: "snow showers",
        86: "heavy snow showers",
        95: "thunderstorm",
        96: "thunderstorm with hail",
        99: "severe thunderstorm",
    }
    return table.get(code, "mixed weather")


def weather_icon(code: int, is_day: bool = True) -> str:
    if code in (0, 1):
        return "☀" if is_day else "☾"
    if code in (2, 3, 45, 48):
        return "☁"
    if code in (71, 73, 75, 77, 85, 86):
        return "❄"
    if code in (95, 96, 99):
        return "⚡"
    return "☂"


def aqi_advice(aqi: int) -> str:
    if aqi <= 20:
        return "Great air for outdoor plans."
    if aqi <= 40:
        return "Air is fair — enjoy time outside."
    if aqi <= 60:
        return "Moderate air — sensitive groups may ease up."
    if aqi <= 80:
        return "Poor air — limit long outdoor exertion."
    if aqi <= 100:
        return "Very poor air — stay indoors if you can."
    return "Extreme air — avoid outdoor activity."


def hour_is_day(hour: Hour) -> bool:
    if isinstance(hour.is_day, bool):
        return hour.is_day
    try:
        number = int(hour.time[11:13])
    except (TypeError, ValueError):
        number = 12
    return 6 <= number < 18


def _sky_phrase(code: int) -> str:
    if code in (0, 1):
        return "clear"
    if code == 2:
        return "partly cloudy"
    if code == 3:
        return "overcast"
    if code in (45, 48):
        return "foggy"
    if code in (51, 53, 55, 56, 57):
        return "drizzly"
    if code in (61, 63, 65, 66, 67, 80, 81, 82):
        return "rainy"
    if code in (71, 73, 75, 77, 85, 86):
        return "snowy"
    if code >= 95:
        return "stormy"
    return "mixed"


def _temp_word(temp_c: float) -> str:
    if temp_c < 0:
        return "freezing"
    if temp_c < 8:
        return "cold"
    if temp_c < 16:
        return "cool"
    if temp_c < 23:
        return "mild"
    if temp_c < 30:
        return "warm"
    return "hot"


def weather_story(forecast: Forecast, units: str = "C") -> str:
    """A plain-language summary of the next 12 hours."""
    temp = forecast.temperature_c
    story = f"{_temp_word(temp).capitalize()} and {_sky_phrase(forecast.code)}."
    if abs(forecast.feels_like_c - temp) >= 4:
        story += f" Feels like {format_temp(forecast.feels_like_c, units)}."
    next_rain = next((h for h in forecast.hours[:12] if h.precipitation_chance >= 40), None)
    max_rain = max((h.precipitation_chance for h in forecast.hours[:12]), default=0)
    if next_rain is not None:
        when = next_rain.time[-5:] if len(next_rain.time) >= 16 else "later"
        story += f" Rain likely around {when} ({next_rain.precipitation_chance}%)."
    elif max_rain >= 20:
        story += f" A slight rain chance later ({max_rain}%)."
    elif forecast.hours:
        story += " No rain expected in the next 12 hours."
    gust = max(
        forecast.wind_gusts_kmh,
        max((h.wind_gusts_kmh for h in forecast.hours[:12]), default=0),
    )
    if gust >= 35:
        story += f" Gusts reach {format_wind(gust, units)}."
    if forecast.uv >= 6 and forecast.is_day:
        story += f" UV is {uv_label(forecast.uv)} ({forecast.uv:.0f})."
    return story


def weather_tips(forecast: Forecast, units: str = "C") -> tuple[tuple[str, str], ...]:
    """Short actionable tips paired with a detail line."""
    tips: list[tuple[str, str]] = []
    max_rain = max((h.precipitation_chance for h in forecast.hours[:12]), default=0)
    if max_rain >= 40:
        tips.append(("Umbrella", f"{max_rain}% rain chance in next 12h"))
    elif max_rain >= 20:
        tips.append(("Maybe an umbrella", f"{max_rain}% rain chance later"))
    if forecast.uv >= 6:
        tips.append(("Sun protection", f"UV {forecast.uv:.0f} ({uv_label(forecast.uv)})"))
    if forecast.feels_like_c <= 10:
        tips.append(("Layer up", f"Feels like {format_temp(forecast.feels_like_c, units)}"))
    elif forecast.feels_like_c >= 32:
        tips.append(("Stay cool", f"Feels like {format_temp(forecast.feels_like_c, units)}"))
    gust = max(
        forecast.wind_gusts_kmh,
        max((h.wind_gusts_kmh for h in forecast.hours[:12]), default=0),
        max((d.wind_gusts_kmh for d in forecast.days[:1]), default=0),
    )
    if gust >= 35:
        tips.append(("Windy", f"Gusts up to {format_wind(gust, units)}"))
    if 0 < forecast.visibility_km < 2:
        tips.append(("Low visibility", format_visibility(forecast.visibility_km, units)))
    return tuple(tips)


def _clock_minutes(value: str) -> int | None:
    if len(value) < 5 or value[2] != ":":
        return None
    try:
        return int(value[:2]) * 60 + int(value[3:5])
    except ValueError:
        return None


def sun_progress(day: Day | None, current_time: str) -> float | None:
    """Fraction of today's daylight elapsed (0 before sunrise, 1 after sunset)."""
    if day is None:
        return None
    rise = _clock_minutes(day.sunrise)
    set_ = _clock_minutes(day.sunset)
    if rise is None or set_ is None or set_ <= rise:
        return None
    now = _clock_minutes(current_time[11:16] if len(current_time) >= 16 else "")
    if now is None:
        return None
    if now <= rise:
        return 0.0
    if now >= set_:
        return 1.0
    return (now - rise) / (set_ - rise)


def daylight_state(day: Day | None, current_time: str) -> str:
    if day is None:
        return "unavailable"
    rise = _clock_minutes(day.sunrise)
    set_ = _clock_minutes(day.sunset)
    now = _clock_minutes(current_time[11:16] if len(current_time) >= 16 else "")
    if rise is None or set_ is None or now is None:
        return "daylight"
    if now < rise:
        return "before sunrise"
    if now >= set_:
        return "after sunset"
    return "daylight"
