from __future__ import annotations

from pathlib import Path

from textual.widgets import DataTable, ListView, Static

import weatui.app as app_module
from weatui.app import ChannelScreen, CityPickerScreen, CompareScreen, HelpScreen, WeatuiApp
from weatui.store import Store
from weatui.weather import Air, City, Day, Forecast, Hour, WeatherError


def fake_air(city: City) -> Air:
    return Air(aqi=34, pm2_5=12.4, pm10=21.0)


def fake_forecast(city: City, days: int = 7) -> Forecast:
    hours = tuple(
        Hour(f"2026-01-01T{hour:02d}:00", 20.0 + hour, 10 * (hour % 3), 2)
        for hour in range(24)
    )
    return Forecast(
        current_time="2026-01-01T12:00",
        temperature_c=30,
        feels_like_c=33,
        humidity=70,
        precipitation_mm=0,
        code=2,
        is_day=True,
        wind_kmh=12,
        wind_direction=180,
        uv=6,
        hours=hours,
        days=(),
    )


def failing_forecast(city: City, days: int = 7) -> Forecast:
    raise WeatherError("could not reach Open-Meteo: simulated offline")


async def test_app_boots_without_cities(tmp_path: Path) -> None:
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        assert app.query_one("#cities") is not None
        assert "No cities yet" in str(app.query_one("#statusbar").render())


async def test_adding_two_cities_rebuilds_list_without_id_collisions(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.1)
        app._add_city(City("Tokyo", "", "Japan", 35.6762, 139.6503))
        await pilot.pause(0.1)
        assert [city.name for city in app.store.config.cities] == ["Manila", "Tokyo"]
        assert app.store.config.selected == 1
        # Re-rendering must not crash or leak widget ids (old design used a
        # monotonic serial that grew unbounded). ListView.clear() removes
        # children asynchronously, so let the event loop settle between
        # renders — the same way real key events arrive.
        app._render_cities()
        await pilot.pause(0.1)
        app._render_cities()
        await pilot.pause(0.1)
        items = app.query_one("#cities", ListView).children
        assert len(items) == 2
        assert all(item.id is None for item in items)
        assert not hasattr(app, "_city_serial")


async def test_city_picker_returns_selected_match(tmp_path: Path) -> None:
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    picked: list[City] = []
    async with app.run_test(size=(100, 30)) as pilot:
        app.push_screen(
            CityPickerScreen(
                [
                    City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842),
                    City("Tokyo", "", "Japan", 35.6762, 139.6503),
                ]
            ),
            picked.append,
        )
        await pilot.pause()
        matches = app.screen.query_one("#matches", ListView)
        matches.focus()
        await pilot.press("down", "enter")
        await pilot.pause()
        assert picked and picked[0].name == "Tokyo"


async def test_compare_view_lists_saved_city(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.1)
        app.action_compare()
        await pilot.pause()
        assert isinstance(app.screen, CompareScreen)
        assert app.screen.query_one("#compare-table", DataTable).row_count == 1


async def test_brackets_reorder_cities(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    store = Store(tmp_path / "config.json")
    store.add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
    store.add_city(City("Tokyo", "", "Japan", 35.6762, 139.6503))
    app = WeatuiApp(store=store)
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        assert store.config.selected == 1
        await pilot.press("[")
        await pilot.pause()
        assert [city.name for city in store.config.cities] == ["Tokyo", "Manila"]
        assert store.config.selected == 0


async def test_hourly_toggle_shows_and_hides_full_table(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 40)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.1)
        table = app.query_one("#hourly-table", DataTable)
        assert table.styles.display == "none"
        await pilot.press("h")
        await pilot.pause()
        assert table.styles.display == "block"
        assert table.row_count == 24
        assert "NEXT 24 HOURS" in str(app.query_one("#hours-label").render())
        await pilot.press("h")
        await pilot.pause()
        assert table.styles.display == "none"


async def test_help_screen_opens_and_closes(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        await pilot.press("?")
        await pilot.pause()
        assert isinstance(app.screen, HelpScreen)
        help_text = str(app.screen.query_one("#help-keys").render())
        assert "Hourly" in help_text
        assert "All cities" in help_text
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, HelpScreen)


async def test_error_state_when_fetch_fails(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", failing_forecast)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.3)
        text = str(app.query_one("#current", Static).render())
        assert "could not load the forecast" in text
        assert "press r to retry" in text


async def test_stale_banner_when_refresh_fails_after_success(tmp_path: Path, monkeypatch) -> None:
    calls = {"n": 0}

    def flaky_forecast(city: City, days: int = 7) -> Forecast:
        calls["n"] += 1
        if calls["n"] > 1:
            raise WeatherError("simulated offline")
        return fake_forecast(city)

    monkeypatch.setattr(app_module, "fetch_forecast", flaky_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.3)
        assert (14.5995, 120.9842) in app.forecasts
        app.action_refresh()
        await pilot.pause(0.3)
        text = str(app.query_one("#current", Static).render())
        assert "cached data" in text


async def test_busy_indicator_toggles(tmp_path: Path) -> None:
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        busy = app.query_one("#busy", Static)
        assert busy.styles.display == "none"
        app._set_busy(True)
        assert busy.styles.display == "block"
        assert "refreshing" in str(busy.render())
        app._set_busy(False)
        assert busy.styles.display == "none"


async def test_air_panel_renders_aqi(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.2)
        text = str(app.query_one("#air", Static).render())
        assert "AQI 34" in text
        assert "fair" in text
        assert "PM2.5" in text


async def test_superseded_refresh_worker_does_not_store_state(tmp_path: Path) -> None:
    # B1: a cancelled refresh worker's thread keeps running in Textual, so its
    # callbacks must be dropped once a newer refresh generation has started.
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        city = City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842)
        app.store.add_city(city)
        app._render_cities()
        await pilot.pause()
        key = (city.latitude, city.longitude)
        # Simulate "one refresh has been started" (generation 1 is current).
        app._refresh_gen = 1
        # A superseded worker (gen 0) must not be able to record an error or
        # overwrite the cached forecast.
        app._record_error(city, "stale failure", gen=0)
        assert key not in app._errors
        app._store_forecast(city, fake_forecast(city), gen=0)
        assert key not in app.forecasts
        # The current generation's worker stores normally.
        app._store_forecast(city, fake_forecast(city), gen=1)
        assert key in app.forecasts
        assert key not in app._errors


async def test_removed_city_not_resurrected_by_refresh(tmp_path: Path) -> None:
    # B2: a refresh worker holds a stale city snapshot; storing results for a
    # city that was removed mid-refresh must be rejected (no orphaned cache).
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        city = City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842)
        app.store.add_city(city)
        app._render_cities()
        await pilot.pause()
        key = (city.latitude, city.longitude)
        app._refresh_gen = 1
        # While present, the current generation stores fine.
        app._store_forecast(city, fake_forecast(city), gen=1)
        assert key in app.forecasts
        # Remove the city exactly as _remove_confirmed does.
        app.store.remove_city(0)
        app.forecasts.pop(key, None)
        app.air.pop(key, None)
        app._errors.pop(key, None)
        app._fetched_at.pop(key, None)
        # A still-running worker (current gen) tries to store the removed city;
        # the membership guard must reject forecast, air, and error alike.
        app._store_forecast(city, fake_forecast(city), gen=1)
        app._store_air(city, fake_air(city), gen=1)
        app._record_error(city, "late failure", gen=1)
        assert key not in app.forecasts
        assert key not in app.air
        assert key not in app._errors


async def test_stale_geocode_result_does_not_open_picker(tmp_path: Path) -> None:
    # B3: a superseded geocode search's thread keeps running; its results must
    # not open a city picker once a newer search has started.
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        cities = [City("Tokyo", "", "Japan", 35.6762, 139.6503)]
        # A newer search is in flight, so generation 1 is current.
        app._geocode_gen = 1
        # The superseded search (gen 0) returns; it must NOT open a picker.
        app._pick_city(cities, gen=0)
        await pilot.pause()
        assert not isinstance(app.screen, CityPickerScreen)
        # The current search (gen 1) returns; it opens the picker.
        app._pick_city(cities, gen=1)
        await pilot.pause()
        assert isinstance(app.screen, CityPickerScreen)


async def test_resize_marks_base_screen_narrow_with_modal_open(tmp_path: Path) -> None:
    # B4: resizing while a modal is open must still update the base screen's
    # narrow class (previously only the top screen was updated, going stale).
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        app.push_screen(HelpScreen())
        await pilot.pause()
        assert isinstance(app.screen, HelpScreen)
        await pilot.resize_terminal(50, 30)
        await pilot.pause()
        base = app.screen_stack[0]
        assert base.has_class("narrow")
        # Back to wide: the class is removed from every screen again.
        await pilot.resize_terminal(100, 30)
        await pilot.pause()
        assert not base.has_class("narrow")


async def test_channel_mode_opens_and_cycles_segments(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", fake_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.1)
        app.action_channel()
        await pilot.pause()
        assert isinstance(app.screen, ChannelScreen)
        header = app.screen.query_one("#channel-header", Static)
        body = app.screen.query_one("#channel-body", Static)
        assert "LOCAL ON THE 8s" in str(header.render())
        assert "NOW" in str(header.render())
        assert "MANILA" in str(body.render())
        app.screen.action_next_segment()
        assert "10-DAY OUTLOOK" in str(header.render())
        app.screen.action_next_segment()
        assert "HOURLY FORECAST" in str(header.render())
        app.screen.action_next_segment()
        assert "LOCAL FORECAST" in str(header.render())
        app.screen.action_next_segment()
        assert "NOW" in str(header.render())
        await pilot.press("escape")
        await pilot.pause()
        assert not isinstance(app.screen, ChannelScreen)


async def test_channel_mode_without_city_sets_status(tmp_path: Path) -> None:
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()
        app.action_channel()
        await pilot.pause()
        assert "no saved cities" in str(app.query_one("#statusbar").render())


def rich_forecast(city: City, days: int = 10) -> Forecast:
    hours = tuple(
        Hour(
            f"2026-01-01T{hour:02d}:00",
            20.0 + hour % 6,
            60 if hour == 5 else 10,
            63 if hour == 5 else 2,
            feels_like_c=22.0,
            dew_point_c=15.0,
            humidity=65,
            precipitation_mm=1.5 if hour == 5 else 0.0,
            wind_kmh=12,
            wind_gusts_kmh=40,
            wind_direction=180,
            uv=6,
            cloud_cover=40,
            visibility_km=8,
            is_day=6 <= hour < 18,
        )
        for hour in range(24)
    )
    days_out = tuple(
        Day(
            f"2026-01-{index + 1:02d}",
            30,
            22,
            63 if index == 2 else 2,
            60 if index == 2 else 20,
            7,
            "06:10",
            "17:40",
            precipitation_mm=6.0 if index == 2 else 0.0,
            wind_speed_kmh=18,
            wind_gusts_kmh=40,
            wind_direction=180,
            daylight_seconds=41400,
            sunshine_seconds=30000,
            apparent_high_c=34,
            apparent_low_c=24,
        )
        for index in range(days)
    )
    return Forecast(
        current_time="2026-01-01T12:00",
        temperature_c=30,
        feels_like_c=34,
        humidity=70,
        precipitation_mm=0,
        code=2,
        is_day=True,
        wind_kmh=12,
        wind_direction=180,
        uv=7,
        hours=hours,
        days=days_out,
        pressure_hpa=1010,
        wind_gusts_kmh=40,
        cloud_cover=40,
        dew_point_c=20,
        visibility_km=9,
        timezone="Asia/Manila",
        utc_offset_seconds=28800,
    )


async def test_overhaul_panels_render_rich_forecast(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", rich_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(110, 40)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.2)
        current = str(app.query_one("#current", Static).render())
        assert "Feels like" in current
        assert "Gusts" in current
        assert "Pressure" in current
        assert "Visibility" in current
        assert "Umbrella" in current
        sun = str(app.query_one("#sun", Static).render())
        assert "Sunrise" in sun
        assert "Daylight" in sun
        assert "11h 30m" in sun
        assert app.query_one("#days", DataTable).row_count == 10
        air = str(app.query_one("#air", Static).render())
        assert "AQI 34" in air
        assert "Air is fair" in air
        await pilot.press("h")
        await pilot.pause()
        table = app.query_one("#hourly-table", DataTable)
        assert table.row_count == 24
        assert "NEXT 24 HOURS" in str(app.query_one("#hours-label", Static).render())


async def test_channel_rich_forecast_has_10_day_outlook(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(app_module, "fetch_forecast", rich_forecast)
    monkeypatch.setattr(app_module, "fetch_air_quality", fake_air)
    app = WeatuiApp(store=Store(tmp_path / "config.json"))
    async with app.run_test(size=(110, 40)) as pilot:
        app._add_city(City("Manila", "Metro Manila", "Philippines", 14.5995, 120.9842))
        await pilot.pause(0.2)
        app.action_channel()
        await pilot.pause()
        assert isinstance(app.screen, ChannelScreen)
        body = app.screen.query_one("#channel-body", Static)
        assert "Rain likely" in str(body.render())
        app.screen.action_next_segment()
        outlook = str(body.render())
        assert "10-DAY OUTLOOK" in outlook
        assert "GUST" in outlook
        await pilot.press("escape")
        await pilot.pause()
