import json
from pathlib import Path
from typing import Any

import pytest

FIXTURES = Path(__file__).parent / "fixtures" / "v0.0.42"
# "now" for the hand-written fixtures; their timestamps are relative to it.
FIXTURE_NOW = 1764442000
ENDPOINTS = ("nodes", "jobs", "partitions", "reservations", "qos", "accounts", "associations")


def load_fixture(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES / f"{name}.json").read_text())


@pytest.fixture
def raw() -> dict[str, Any]:
    return {name: load_fixture(name) for name in ENDPOINTS}
