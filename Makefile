.PHONY: check test web

WEB_PORT ?= 8000

web:
	python3 -m weatui --web --port $(WEB_PORT)

check:
	ruff check .
	python3 -m pytest -q
	python3 -m weatui --version
	python3 -m weatui --list-cities

test: check
