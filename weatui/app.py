"""Weatui Textual application."""

from __future__ import annotations

from datetime import datetime

from rich.text import Text
from textual import events, work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical, VerticalScroll
from textual.css.query import NoMatches
from textual.screen import ModalScreen
from textual.widgets import DataTable, Input, Label, ListItem, ListView, Static

from .store import THEMES, Store
from .weather import (
    Air,
    City,
    Forecast,
    WeatherError,
    aqi_label,
    aqi_style,
    fetch_air_quality,
    fetch_forecast,
    format_rain,
    format_temp,
    format_wind,
    search_cities,
    sparkline,
    weather_icon,
    weather_text,
    wind_direction,
)


class AddCityScreen(ModalScreen[str | None]):
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def compose(self) -> ComposeResult:
        with Vertical(id="add-card"):
            yield Static("ADD A CITY", id="add-title")
            yield Input(placeholder="City name, e.g. Tokyo", id="city-input", max_length=80)
            yield Static("Enter to search · Esc to cancel", id="add-hint")

    def on_mount(self) -> None:
        self.query_one("#city-input", Input).focus()

    def on_input_submitted(self, event: Input.Submitted) -> None:
        name = event.value.strip()
        self.dismiss(name or None)

    def action_cancel(self) -> None:
        self.dismiss(None)


class CityPickerScreen(ModalScreen[City | None]):
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def __init__(self, cities: list[City]) -> None:
        super().__init__()
        self.cities = cities

    def compose(self) -> ComposeResult:
        with Vertical(id="pick-card"):
            yield Static("MATCHES", id="add-title")
            yield ListView(
                *[ListItem(Label(city.label), id=f"match-{index}") for index, city in enumerate(self.cities)],
                id="matches",
            )
            yield Static("Enter to add · Esc to cancel", id="add-hint")

    def on_list_view_selected(self, event: ListView.Selected) -> None:
        item = event.item
        if item is None or not item.id or not item.id.startswith("match-"):
            return
        try:
            index = int(item.id.removeprefix("match-"))
        except ValueError:
            return
        if 0 <= index < len(self.cities):
            self.dismiss(self.cities[index])

    def action_cancel(self) -> None:
        self.dismiss(None)


class CompareScreen(ModalScreen[None]):
    BINDINGS = [Binding("escape", "close", "Close"), Binding("v", "close", "Close")]

    def __init__(self, rows: list[tuple[str, ...]]) -> None:
        super().__init__()
        self.rows = rows

    def compose(self) -> ComposeResult:
        with Vertical(id="compare-card"):
            yield Static("ALL CITIES", id="add-title")
            yield DataTable(id="compare-table", zebra_stripes=True, cursor_type="none")
            yield Static("v / Esc close", id="add-hint")

    def on_mount(self) -> None:
        table = self.query_one("#compare-table", DataTable)
        table.add_columns("City", "Now", "Sky", "Feels", "Humidity", "Wind", "Rain", "AQI")
        for row in self.rows:
            table.add_row(*row)

    def action_close(self) -> None:
        self.dismiss()


class HelpScreen(ModalScreen[None]):
    """Lists every key binding the main screen understands."""

    BINDINGS = [
        Binding("escape", "close", "Close"),
        Binding("q", "close", "Close"),
    ]

    def compose(self) -> ComposeResult:
        with Vertical(id="help-card"):
            yield Static("KEYS", id="add-title")
            keys = Text()
            keys.append(" ↑ / ↓       choose a saved city\n")
            for binding in self.app.BINDINGS:
                key = binding.key_display or binding.key
                keys.append(f" {key:<14}{binding.description}\n")
            yield Static(keys, id="help-keys")
            yield Static("Esc / q close", id="add-hint")

    def action_close(self) -> None:
        self.dismiss()


class ConfirmRemoveScreen(ModalScreen[bool]):
    BINDINGS = [
        Binding("escape", "cancel", "Cancel"),
        Binding("n", "cancel", "Cancel"),
        Binding("y", "confirm", "Remove"),
    ]

    def __init__(self, city: City) -> None:
        super().__init__()
        self.city = city

    def compose(self) -> ComposeResult:
        with Vertical(id="confirm-card"):
            yield Static("REMOVE CITY?", id="add-title")
            yield Static(self.city.label, id="confirm-city")
            yield Static("y remove · n / Esc keep", id="add-hint")

    def action_confirm(self) -> None:
        self.dismiss(True)

    def action_cancel(self) -> None:
        self.dismiss(False)


class WeatuiApp(App[None]):
    CSS_PATH = "styles.tcss"
    TITLE = "Weatui"
    SUB_TITLE = "open weather, no account"
    BINDINGS = [
        Binding("a", "add_city", "Add"),
        Binding("d", "remove_city", "Remove"),
        Binding("r", "refresh", "Refresh"),
        Binding("[", "move_up", "Move up"),
        Binding("]", "move_down", "Move down"),
        Binding("h", "toggle_hourly", "Hourly"),
        Binding("u", "toggle_units", "Units"),
        Binding("t", "cycle_theme", "Theme"),
        Binding("v", "compare", "All cities"),
        Binding("question_mark", "help", "Help", key_display="?"),
        Binding("q", "quit", "Quit"),
    ]

    def __init__(self, store: Store | None = None) -> None:
        super().__init__()
        self.store = store or Store()
        self.forecasts: dict[tuple[float, float], Forecast] = {}
        self.air: dict[tuple[float, float], Air] = {}
        self._errors: dict[tuple[float, float], str] = {}
        self._fetched_at: dict[tuple[float, float], datetime] = {}
        self._last_update: datetime | None = None
        self._hourly_mode = False
        self._busy = False
        self._refresh_gen = 0
        self._geocode_gen = 0

    def compose(self) -> ComposeResult:
        with Vertical(id="shell"):
            yield Static("WEATUI  ·  open weather, no account", id="topbar")
            with Horizontal(id="body"):
                with Vertical(id="sidebar"):
                    yield Static("CITIES", classes="section")
                    yield ListView(id="cities")
                    yield Static(
                        "a add  d remove  ↑↓ browse\n"
                        "[ ] move  h hourly  v all\n"
                        "r refresh  u units  t theme\n"
                        "? help",
                        id="side-hint",
                    )
                with VerticalScroll(id="details"):
                    yield Static("CURRENT", classes="section")
                    yield Static(id="current")
                    yield Static(id="busy")
                    yield Static("AIR QUALITY", classes="section")
                    yield Static(id="air")
                    yield Static("NEXT 7 DAYS", classes="section")
                    yield DataTable(id="days", zebra_stripes=True, cursor_type="none")
                    yield Static("NEXT HOURS", classes="section", id="hours-label")
                    yield Static(id="hours")
                    yield DataTable(id="hourly-table", zebra_stripes=True, cursor_type="none")
            yield Static(self._footer_text(), id="statusbar")

    def on_mount(self) -> None:
        self._apply_theme()
        self._render_cities()
        self.refresh_interval = self.set_interval(self.store.config.refresh_seconds, self.action_refresh)
        self.action_refresh()

    def on_resize(self, event: events.Resize) -> None:
        # Apply to every screen in the stack: while a modal is open the top
        # screen is the modal, so setting the class only there would leave the
        # base screen's narrow class stale after the modal closes.
        narrow = event.size.width < 64
        for screen in self.screen_stack:
            screen.set_class(narrow, "narrow")

    def _footer_text(self) -> Text:
        if self.store.config.cities:
            city = self.store.config.cities[self.store.config.selected]
            updated = self._last_update.strftime("%H:%M") if self._last_update else "waiting"
            return Text(
                f"{city.name} · {self.store.config.units} · {updated} · © Open-Meteo.com (CC BY 4.0)",
                style="dim",
            )
        return Text(
            "No cities yet · press a to add one · © Open-Meteo.com (CC BY 4.0)",
            style="dim",
        )

    def _apply_theme(self) -> None:
        base = self.screen_stack[0] if self.screen_stack else self.screen
        for theme in THEMES:
            base.remove_class(f"theme-{theme}")
        base.add_class(f"theme-{self.store.config.theme}")

    def _shell_ready(self) -> bool:
        try:
            self.query_one("#current", Static)
        except NoMatches:
            return False
        return True

    def _render_cities(self) -> None:
        if not self._shell_ready():
            return
        city_list = self.query_one("#cities", ListView)
        city_list.clear()
        # No widget ids here on purpose: ids would need a monotonic counter to
        # stay unique across clear()+append cycles, which grows unbounded in a
        # long-running session. Nothing queries these items by id.
        for city in self.store.config.cities:
            city_list.append(ListItem(Label(city.name)))
        if self.store.config.cities:
            city_list.index = self.store.config.selected

    def _render_selection(self) -> None:
        if not self._shell_ready():
            return
        cities = self.store.config.cities
        if not cities:
            self.query_one("#current", Static).update(
                Text(
                    "No cities saved yet.\n\n"
                    "Press a to search the Open-Meteo geocoder and add a city.\n"
                    "Current weather, air quality and forecasts will appear here.",
                    style="dim",
                )
            )
            self.query_one("#days", DataTable).clear(columns=True)
            self.query_one("#hours", Static).update("")
            self._set_hours_visibility(None)
            self.query_one("#air", Static).update(Text("—", style="dim"))
            self.query_one("#statusbar", Static).update(self._footer_text())
            return
        city = cities[self.store.config.selected]
        key = (city.latitude, city.longitude)
        forecast = self.forecasts.get(key)
        error = self._errors.get(key)
        current = self.query_one("#current", Static)
        if forecast is None:
            if error:
                text = Text()
                text.append(f"{city.label}\n\n", style="bold")
                text.append("⚠  could not load the forecast\n", style="bold red")
                text.append(f"{error}\n\n", style="dim")
                text.append("Check your connection, then press r to retry.", style="dim")
                current.update(text)
            else:
                current.update(f"{city.label}\n\nLoading forecast…")
            self.query_one("#days", DataTable).clear(columns=True)
            self.query_one("#hours", Static).update("")
            self._set_hours_visibility(None)
            self.query_one("#air", Static).update(Text("—", style="dim"))
        else:
            self._render_forecast(city, forecast)
        self.query_one("#statusbar", Static).update(self._footer_text())

    def _render_forecast(self, city: City, forecast: Forecast) -> None:
        units = self.store.config.units
        current = Text()
        current.append(f"{city.label}\n\n", style="bold")
        current.append(f"{format_temp(forecast.temperature_c, units)}", style="bold")
        current.append(
            f"  ·  {weather_icon(forecast.code, forecast.is_day)} {weather_text(forecast.code)}\n",
            style="",
        )
        current.append(
            f"feels {format_temp(forecast.feels_like_c, units)}  ·  "
            f"{forecast.humidity}% humidity  ·  "
            f"{format_wind(forecast.wind_kmh, units)} {wind_direction(forecast.wind_direction)}  ·  "
            f"UV {forecast.uv:.0f}\n",
            style="dim",
        )
        current.append(f"{format_rain(forecast.precipitation_mm, units)} now", style="dim")
        key = (city.latitude, city.longitude)
        if key in self._errors:
            fetched = self._fetched_at.get(key)
            when = fetched.strftime("%H:%M") if fetched else "earlier"
            current.append(
                f"\n⚠  last refresh failed — showing cached data from {when}",
                style="yellow",
            )
        trend = sparkline([hour.temperature_c for hour in forecast.hours[:12]])
        if trend:
            current.append(f"\n12h  {trend}", style="dim")
        self.query_one("#current", Static).update(current)
        self._render_air(key)

        table = self.query_one("#days", DataTable)
        table.clear(columns=True)
        table.add_columns("Day", "Sky", "High", "Low", "Rain", "UV", "Sun")
        for day in forecast.days:
            table.add_row(
                day.date[5:],
                f"{weather_icon(day.code)} {weather_text(day.code)}",
                format_temp(day.high_c, units),
                format_temp(day.low_c, units),
                f"{day.precipitation_chance}%",
                f"{day.uv:.0f}",
                f"{day.sunrise}–{day.sunset}",
            )
        hours = "   ".join(
            f"{hour.time[-5:]} {weather_icon(hour.code)} "
            f"{format_temp(hour.temperature_c, units)} {hour.precipitation_chance}%"
            for hour in forecast.hours[:6]
        )
        self.query_one("#hours", Static).update(hours or "No hourly data")
        self._render_hourly_table(forecast, units)
        self._set_hours_visibility(forecast)

    def _render_hourly_table(self, forecast: Forecast, units: str) -> None:
        table = self.query_one("#hourly-table", DataTable)
        table.clear(columns=True)
        table.add_columns("Time", "Sky", "Temp", "Rain")
        for hour in forecast.hours:
            table.add_row(
                hour.time[-5:],
                f"{weather_icon(hour.code)} {weather_text(hour.code)}",
                format_temp(hour.temperature_c, units),
                f"{hour.precipitation_chance}%",
            )

    def _set_hours_visibility(self, forecast: Forecast | None) -> None:
        """Swap between the compact hour strip and the full hourly table."""
        label = self.query_one("#hours-label", Static)
        strip = self.query_one("#hours", Static)
        table = self.query_one("#hourly-table", DataTable)
        if forecast is None or not forecast.hours:
            label.update("NEXT HOURS")
            strip.styles.display = "block"
            table.styles.display = "none"
            return
        if self._hourly_mode:
            label.update("NEXT 24 HOURS  ·  h to collapse")
            strip.styles.display = "none"
            table.styles.display = "block"
        else:
            label.update("NEXT HOURS  ·  h for full table")
            strip.styles.display = "block"
            table.styles.display = "none"

    def _render_air(self, key: tuple[float, float]) -> None:
        widget = self.query_one("#air", Static)
        air = self.air.get(key)
        if air is None:
            widget.update(Text("air quality unavailable", style="dim"))
            return
        style = aqi_style(air.aqi)
        text = Text()
        text.append(f"AQI {air.aqi}", style=f"bold {style}")
        text.append(f" · {aqi_label(air.aqi)}", style=style)
        text.append(f"  ·  PM2.5 {air.pm2_5:.0f} µg/m³  ·  PM10 {air.pm10:.0f} µg/m³", style="dim")
        widget.update(text)

    def _set_status(self, message: str) -> None:
        if not self._shell_ready():
            return
        self.query_one("#statusbar", Static).update(Text(message, style="dim"))

    def _set_busy(self, busy: bool) -> None:
        self._busy = busy
        if not self._shell_ready():
            return
        widget = self.query_one("#busy", Static)
        if busy:
            widget.styles.display = "block"
            widget.update(Text("⟳ refreshing weather…", style="bold"))
        else:
            widget.styles.display = "none"
            widget.update("")

    def action_refresh(self) -> None:
        if not self.store.config.cities:
            self._render_selection()
            return
        self._start_refresh()

    def _start_refresh(self) -> None:
        self._refresh_gen += 1
        self._refresh_worker(self._refresh_gen)

    @work(thread=True, exclusive=True)
    def _refresh_worker(self, gen: int) -> None:
        self.call_from_thread(self._set_busy, True)
        try:
            for city in list(self.store.config.cities):
                try:
                    forecast = fetch_forecast(city)
                except WeatherError as exc:
                    self.call_from_thread(self._record_error, city, str(exc), gen)
                    continue
                self.call_from_thread(self._store_forecast, city, forecast, gen)
                try:
                    air = fetch_air_quality(city)
                except WeatherError:
                    continue
                self.call_from_thread(self._store_air, city, air, gen)
        finally:
            self.call_from_thread(self._finish_refresh, gen)

    def _city_present(self, city: City) -> bool:
        """True when the city is still in the saved list (a refresh worker may
        hold a stale snapshot of a city that has since been removed)."""
        return any(
            saved.latitude == city.latitude and saved.longitude == city.longitude
            for saved in self.store.config.cities
        )

    def _refresh_is_current(self, gen: int) -> bool:
        """A superseded worker's thread keeps running (Textual cannot kill
        executor threads), so its callbacks must be dropped once a newer
        refresh has started."""
        return gen == self._refresh_gen

    def _record_error(self, city: City, message: str, gen: int) -> None:
        if not self._refresh_is_current(gen) or not self._city_present(city):
            return
        self._errors[(city.latitude, city.longitude)] = message
        self._set_status(f"{city.label}: {message}")
        self._render_selection()

    def _store_forecast(self, city: City, forecast: Forecast, gen: int) -> None:
        if not self._refresh_is_current(gen) or not self._city_present(city):
            return
        key = (city.latitude, city.longitude)
        self.forecasts[key] = forecast
        self._errors.pop(key, None)
        now = datetime.now()
        self._fetched_at[key] = now
        self._last_update = now
        self._render_selection()

    def _store_air(self, city: City, air: Air, gen: int) -> None:
        if not self._refresh_is_current(gen) or not self._city_present(city):
            return
        self.air[(city.latitude, city.longitude)] = air
        self._render_selection()

    def _finish_refresh(self, gen: int) -> None:
        # A superseded (cancelled) worker must not clear the busy indicator
        # while its replacement is still running.
        if self._refresh_is_current(gen):
            self._set_busy(False)

    def action_compare(self) -> None:
        rows: list[tuple[str, ...]] = []
        units = self.store.config.units
        for city in self.store.config.cities:
            forecast = self.forecasts.get((city.latitude, city.longitude))
            air = self.air.get((city.latitude, city.longitude))
            if forecast is None:
                rows.append((city.name, "loading", "—", "—", "—", "—", "—", "—"))
                continue
            rows.append(
                (
                    city.name,
                    format_temp(forecast.temperature_c, units),
                    weather_text(forecast.code),
                    format_temp(forecast.feels_like_c, units),
                    f"{forecast.humidity}%",
                    format_wind(forecast.wind_kmh, units),
                    format_rain(forecast.precipitation_mm, units),
                    str(air.aqi) if air else "—",
                )
            )
        if rows:
            self.push_screen(CompareScreen(rows))
        else:
            self._set_status("no saved cities yet")

    def action_add_city(self) -> None:
        self.push_screen(AddCityScreen(), self._lookup_city)

    def _lookup_city(self, name: str | None) -> None:
        if name:
            self._geocode_gen += 1
            gen = self._geocode_gen
            self._set_status(f"searching {name}…")
            self._geocode_worker(name, gen)

    @work(thread=True, exclusive=True)
    def _geocode_worker(self, name: str, gen: int) -> None:
        try:
            cities = search_cities(name)
        except WeatherError as exc:
            self.call_from_thread(self._geocode_failed, str(exc), gen)
            return
        self.call_from_thread(self._pick_city, cities, gen)

    def _geocode_failed(self, message: str, gen: int) -> None:
        # A superseded search's thread keeps running; don't let its error
        # clobber the status of a newer search.
        if gen == self._geocode_gen:
            self._set_status(message)

    def _pick_city(self, cities: list[City], gen: int) -> None:
        if gen != self._geocode_gen:
            return
        self.push_screen(CityPickerScreen(cities), self._add_city)

    def _add_city(self, city: City) -> None:
        if city is None:
            return
        if not self.store.add_city(city):
            self._set_status("could not add (duplicate or limit reached)")
            return
        self._render_cities()
        self._render_selection()
        self._set_status(f"added {city.label}")
        self._start_refresh()

    def action_remove_city(self) -> None:
        if not self.store.config.cities:
            return
        city = self.store.config.cities[self.store.config.selected]
        self.push_screen(ConfirmRemoveScreen(city), self._remove_confirmed)

    def _remove_confirmed(self, confirmed: bool | None) -> None:
        if not confirmed or not self.store.config.cities:
            return
        city = self.store.config.cities[self.store.config.selected]
        self.store.remove_city(self.store.config.selected)
        key = (city.latitude, city.longitude)
        self.forecasts.pop(key, None)
        self.air.pop(key, None)
        self._errors.pop(key, None)
        self._fetched_at.pop(key, None)
        self._render_cities()
        self._render_selection()
        self._set_status(f"removed {city.name}")

    def action_move_up(self) -> None:
        self._move_city(-1)

    def action_move_down(self) -> None:
        self._move_city(1)

    def _move_city(self, delta: int) -> None:
        if not self.store.config.cities:
            return
        self.store.move_city(self.store.config.selected, delta)
        self._render_cities()
        self._render_selection()

    def action_toggle_units(self) -> None:
        self.store.set_units("F" if self.store.config.units == "C" else "C")
        self._render_selection()

    def action_toggle_hourly(self) -> None:
        self._hourly_mode = not self._hourly_mode
        self._render_selection()

    def action_help(self) -> None:
        self.push_screen(HelpScreen())

    def action_cycle_theme(self) -> None:
        index = THEMES.index(self.store.config.theme)
        self.store.set_theme(THEMES[(index + 1) % len(THEMES)])
        self._apply_theme()
        self._render_selection()

    def on_list_view_highlighted(self, event: ListView.Highlighted) -> None:
        if event.list_view.id != "cities":
            return
        index = event.list_view.index
        if index is None or index < 0:
            return
        self.store.select(index)
        self._render_selection()


def run(store: Store | None = None) -> None:
    WeatuiApp(store=store).run()
