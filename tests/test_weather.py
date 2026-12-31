from __future__ import annotations

import pytest

from weatui import weather


def test_weather_labels_and_conversions() -> None:
    assert weather.weather_text(0) == "clear sky"
    assert weather.weather_text(95) == "thunderstorm"
    assert weather.weather_text(1234) == "mixed weather"
    assert weather.weather_icon(0, True) == "☀"
    assert weather.weather_icon(0, False) == "☾"
    assert weather.format_temp(20, "C") == "20°C"
    assert weather.format_temp(20, "F") == "68°F"
    assert weather.format_wind(16.09344, "F") == "10 mph"
    assert weather.wind_direction(90) == "E"
    assert weather.wind_direction(359) == "N"


def test_search_cities_parses_results(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "results": [
                {
                    "name": "Manila",
                    "admin1": "Metro Manila",
                    "country": "Philippines",
                    "latitude": 14.5995,
                    "longitude": 120.9842,
                }
            ]
        },
    )
    cities = weather.search_cities(" ManilA ")
    assert len(cities) == 1
    assert cities[0].label == "Manila, Metro Manila, Philippines"
    assert cities[0].latitude == 14.5995


def test_fetch_forecast_parses_payload(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {
                "time": "2026-01-01T12:00",
                "temperature_2m": 30,
                "apparent_temperature": 33,
                "relative_humidity_2m": 70,
                "precipitation": 0,
                "weather_code": 2,
                "is_day": 1,
                "wind_speed_10m": 12,
                "wind_direction_10m": 180,
                "uv_index": 6,
            },
            "hourly": {
                "time": ["2026-01-01T12:00", "2026-01-01T13:00"],
                "temperature_2m": [30, 31],
                "precipitation_probability": [10, 20],
                "weather_code": [2, 3],
            },
            "daily": {
                "time": ["2026-01-01"],
                "temperature_2m_max": [32],
                "temperature_2m_min": [25],
                "weather_code": [2],
                "precipitation_probability_max": [30],
                "uv_index_max": [7],
                "sunrise": ["2026-01-01T06:10"],
                "sunset": ["2026-01-01T17:40"],
            },
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    forecast = weather.fetch_forecast(city)
    assert forecast.temperature_c == 30
    assert forecast.humidity == 70
    assert forecast.hours[1].precipitation_chance == 20
    assert forecast.days[0].sunrise == "06:10"
    assert forecast.days[0].sunset == "17:40"


def test_air_quality_parses_and_labels(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {
                "european_aqi": 34,
                "pm2_5": 12.4,
                "pm10": 21.0,
            }
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    air = weather.fetch_air_quality(city)
    assert air.aqi == 34
    assert air.pm2_5 == 12.4
    assert weather.aqi_label(34) == "fair"
    assert weather.aqi_label(10) == "good"
    assert weather.aqi_label(150) == "extreme"


def test_sparkline_is_bounded_and_ordered() -> None:
    assert weather.sparkline([]) == ""
    assert weather.sparkline([20, 20, 20]) == "───"
    line = weather.sparkline([10, 20, 30])
    assert line[0] == "▁"
    assert line[-1] == "█"
    assert len(line) == 3


def test_search_cities_tolerates_null_results(monkeypatch) -> None:
    monkeypatch.setattr(weather, "_request_json", lambda *_a, **_k: {"results": None})
    with pytest.raises(weather.WeatherError):
        weather.search_cities("Manila")


def test_search_cities_tolerates_null_fields(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "results": [
                {
                    "name": "Nowhere",
                    "admin1": None,
                    "country": None,
                    "latitude": 1.0,
                    "longitude": 2.0,
                }
            ]
        },
    )
    cities = weather.search_cities("Nowhere")
    assert len(cities) == 1
    assert "None" not in cities[0].label


def test_air_quality_rejects_null_aqi(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {"european_aqi": None, "pm2_5": 1.0, "pm10": 2.0}
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    with pytest.raises(weather.WeatherError):
        weather.fetch_air_quality(city)


def test_forecast_rejects_null_current_readings(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {"time": "2026-01-01T12:00", "temperature_2m": None},
            "hourly": {"time": [], "temperature_2m": []},
            "daily": {"time": []},
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    with pytest.raises(weather.WeatherError):
        weather.fetch_forecast(city)


def test_forecast_skips_days_without_high_or_low(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {
                "time": "2026-01-01T12:00",
                "temperature_2m": 30,
                "apparent_temperature": 33,
                "relative_humidity_2m": 70,
            },
            "hourly": {"time": [], "temperature_2m": []},
            "daily": {
                "time": ["2026-01-01", "2026-01-02"],
                "temperature_2m_max": [None, 20],
                "temperature_2m_min": [10, 10],
                "weather_code": [0, 1],
                "precipitation_probability_max": [0, 0],
                "uv_index_max": [0, 0],
            },
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    forecast = weather.fetch_forecast(city)
    assert [day.date for day in forecast.days] == ["2026-01-02"]


def test_format_rain_metric_and_imperial() -> None:
    assert weather.format_rain(0.0, "C") == "0.0 mm"
    assert weather.format_rain(2.5, "C") == "2.5 mm"
    assert weather.format_rain(25.4, "F") == "1.00 in"
    assert weather.format_rain(0.0, "F") == "0.00 in"


def test_aqi_style_matches_label_bands() -> None:
    assert weather.aqi_style(10) == "green"
    assert weather.aqi_style(30) == "yellow"
    assert weather.aqi_style(50) == "orange1"
    assert weather.aqi_style(70) == "red"
    assert weather.aqi_style(90) == "magenta"
    assert weather.aqi_style(150) == "bold red"


def test_request_json_wraps_network_error(monkeypatch) -> None:
    # Probe: a transport-level failure must surface as WeatherError, never a
    # raw OSError leaking to callers.
    def offline(*_args, **_kwargs):
        raise OSError("simulated offline")

    monkeypatch.setattr(weather, "urlopen", offline)
    with pytest.raises(weather.WeatherError):
        weather._request_json("https://api.open-meteo.com/v1/forecast?x=1")


def test_forecast_rejects_missing_section(monkeypatch) -> None:
    # Probe: a payload missing the hourly/daily sections entirely is a partial
    # response and must be rejected rather than silently rendering empty.
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {
                "time": "2026-01-01T12:00",
                "temperature_2m": 30,
                "apparent_temperature": 33,
                "relative_humidity_2m": 70,
            }
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    with pytest.raises(weather.WeatherError):
        weather.fetch_forecast(city)


def test_fetch_forecast_parses_rich_fields(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "timezone": "Asia/Manila",
            "utc_offset_seconds": 28800,
            "current": {
                "time": "2026-01-01T12:00",
                "temperature_2m": 30,
                "apparent_temperature": 34,
                "relative_humidity_2m": 70,
                "precipitation": 0.2,
                "weather_code": 2,
                "is_day": 1,
                "cloud_cover": 40,
                "pressure_msl": 1010,
                "wind_speed_10m": 12,
                "wind_direction_10m": 180,
                "wind_gusts_10m": 38,
                "uv_index": 7,
                "dew_point_2m": 23,
                "visibility": 9000,
            },
            "hourly": {
                "time": ["2026-01-01T12:00"],
                "temperature_2m": [30],
                "apparent_temperature": [34],
                "relative_humidity_2m": [70],
                "dew_point_2m": [23],
                "precipitation_probability": [20],
                "precipitation": [0.1],
                "weather_code": [2],
                "cloud_cover": [40],
                "wind_speed_10m": [12],
                "wind_gusts_10m": [38],
                "wind_direction_10m": [180],
                "uv_index": [7],
                "visibility": [9000],
                "is_day": [1],
            },
            "daily": {
                "time": ["2026-01-01"],
                "temperature_2m_max": [32],
                "temperature_2m_min": [25],
                "weather_code": [2],
                "precipitation_probability_max": [30],
                "uv_index_max": [8],
                "sunrise": ["2026-01-01T06:10"],
                "sunset": ["2026-01-01T17:40"],
                "apparent_temperature_max": [36],
                "apparent_temperature_min": [26],
                "precipitation_sum": [0.5],
                "wind_speed_10m_max": [20],
                "wind_gusts_10m_max": [40],
                "wind_direction_10m_dominant": [180],
                "daylight_duration": [41400],
                "sunshine_duration": [30000],
            },
        },
    )
    city = weather.City("Manila", "", "Philippines", 14.6, 121.0)
    forecast = weather.fetch_forecast(city)
    assert forecast.pressure_hpa == 1010
    assert forecast.wind_gusts_kmh == 38
    assert forecast.cloud_cover == 40
    assert forecast.dew_point_c == 23
    assert forecast.visibility_km == 9
    assert forecast.timezone == "Asia/Manila"
    hour = forecast.hours[0]
    assert hour.feels_like_c == 34
    assert hour.wind_gusts_kmh == 38
    assert hour.visibility_km == 9
    assert hour.is_day is True
    day = forecast.days[0]
    assert day.precipitation_mm == 0.5
    assert day.wind_gusts_kmh == 40
    assert day.daylight_seconds == 41400
    assert day.sunshine_seconds == 30000
    assert day.apparent_high_c == 36


def test_air_quality_parses_pollutants(monkeypatch) -> None:
    monkeypatch.setattr(
        weather,
        "_request_json",
        lambda *_a, **_k: {
            "current": {
                "european_aqi": 34,
                "us_aqi": 42,
                "pm2_5": 12.4,
                "pm10": 21.0,
                "ozone": 64,
                "nitrogen_dioxide": 18,
                "sulphur_dioxide": 3,
                "carbon_monoxide": 210,
            }
        },
    )
    air = weather.fetch_air_quality(weather.City("Manila", "", "Philippines", 14.6, 121.0))
    assert air.us_aqi == 42
    assert air.ozone == 64
    assert air.no2 == 18
    assert air.so2 == 3
    assert air.co == 210


def test_story_tips_and_sun_helpers() -> None:
    hours = (
        weather.Hour("2026-01-01T10:00", 18, 10, 2, feels_like_c=18, wind_gusts_kmh=20, is_day=True),
        weather.Hour(
            "2026-01-01T11:00",
            19,
            55,
            63,
            feels_like_c=18,
            wind_gusts_kmh=40,
            precipitation_mm=2.0,
            is_day=True,
        ),
    )
    day = weather.Day(
        "2026-01-01",
        22,
        12,
        2,
        55,
        7,
        "06:00",
        "18:00",
        daylight_seconds=43200,
        sunshine_seconds=36000,
        wind_gusts_kmh=40,
    )
    forecast = weather.Forecast(
        current_time="2026-01-01T12:00",
        temperature_c=18,
        feels_like_c=14,
        humidity=80,
        precipitation_mm=0,
        code=63,
        is_day=True,
        wind_kmh=20,
        wind_direction=180,
        uv=7,
        hours=hours,
        days=(day,),
        pressure_hpa=1012,
        wind_gusts_kmh=40,
        cloud_cover=50,
        dew_point_c=11,
        visibility_km=1.5,
    )
    story = weather.weather_story(forecast)
    assert story.startswith("Mild and rainy.")
    assert "Feels like 14°C." in story
    assert "Rain likely around 11:00 (55%)." in story
    assert "Gusts reach 40 km/h." in story
    assert "UV is high (7)." in story
    tips = weather.weather_tips(forecast)
    titles = [title for title, _detail in tips]
    assert "Umbrella" in titles
    assert "Sun protection" in titles
    assert "Windy" in titles
    assert "Low visibility" in titles
    assert weather.sun_progress(day, "2026-01-01T06:00") == 0.0
    assert weather.sun_progress(day, "2026-01-01T12:00") == 0.5
    assert weather.sun_progress(day, "2026-01-01T18:00") == 1.0
    assert weather.daylight_state(day, "2026-01-01T05:30") == "before sunrise"
    assert weather.daylight_state(day, "2026-01-01T12:00") == "daylight"
    assert weather.daylight_state(day, "2026-01-01T18:30") == "after sunset"


def test_formatters_uv_labels_and_hour_day_fallback() -> None:
    assert weather.format_pressure(1012, "C") == "1012 hPa"
    assert weather.format_pressure(1012, "F") == "29.88 inHg"
    assert weather.format_visibility(10, "C") == "10.0 km"
    assert weather.format_visibility(10, "F") == "6.2 mi"
    assert weather.format_duration(41400) == "11h 30m"
    assert weather.uv_label(1) == "low"
    assert weather.uv_label(4) == "moderate"
    assert weather.uv_label(7) == "high"
    assert weather.uv_label(9) == "very high"
    assert weather.uv_label(12) == "extreme"
    assert "Great air" in weather.aqi_advice(10)
    assert "avoid" in weather.aqi_advice(150)
    night = weather.Hour("2026-01-01T23:00", 18, 0, 0)
    day = weather.Hour("2026-01-01T12:00", 18, 0, 0)
    assert weather.hour_is_day(night) is False
    assert weather.hour_is_day(day) is True
