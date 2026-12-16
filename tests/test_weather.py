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
