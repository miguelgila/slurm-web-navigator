import random

import pytest

from swn.hostlist import compress, expand, format_ranges


@pytest.mark.parametrize(
    ("expr", "expected"),
    [
        ("", []),
        (None, []),
        ("login01", ["login01"]),
        ("nid[001000-001002]", ["nid001000", "nid001001", "nid001002"]),
        ("nid[001000-001001,001070]", ["nid001000", "nid001001", "nid001070"]),
        ("n[1-3]", ["n1", "n2", "n3"]),
        ("n[9-11]", ["n9", "n10", "n11"]),
        ("a[1-2],b3,c[07-08]", ["a1", "a2", "b3", "c07", "c08"]),
        ("r[1-2]n[01-02]", ["r1n01", "r1n02", "r2n01", "r2n02"]),
        ("x[1]-ib", ["x1-ib"]),
        ("gpu[001-002]-eth, login", ["gpu001-eth", "gpu002-eth", "login"]),
    ],
)
def test_expand(expr, expected):
    assert expand(expr) == expected


@pytest.mark.parametrize("expr", ["n[1-", "n1-2]", "n[a-b]", "n[3-1]", "n[1-x]"])
def test_expand_rejects_invalid(expr):
    with pytest.raises(ValueError):
        expand(expr)


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        ([], ""),
        (["login"], "login"),
        (["nid001000"], "nid001000"),
        (["nid001001", "nid001000", "nid001002", "nid001070"], "nid[001000-001002,001070]"),
        (["n1", "n2", "n10", "n11"], "n[1-2,10-11]"),
        (["a1", "b1", "a2"], "a[1-2],b1"),
        (["login", "nid01", "login"], "login,nid01"),
        (["c1-ib", "c2-ib"], "c1-ib,c2-ib"),
        (["n09", "n10", "n11"], "n[09-11]"),
        (["n9", "n10", "n11"], "n[9-11]"),
        (["n10", "n09", "n100"], "n[09-10],n100"),
        (["n10", "n11"], "n[10-11]"),
    ],
)
def test_compress(names, expected):
    assert compress(names) == expected


def test_format_ranges():
    assert format_ranges([1, 2, 3, 7, 9, 10]) == "1-3,7,9-10"
    assert format_ranges([8, 9], width=3) == "008-009"


def test_round_trip_random_sets():
    rng = random.Random(7)
    for _ in range(200):
        names = {f"nid{rng.randrange(5000):06d}" for _ in range(rng.randrange(1, 300))}
        names |= {f"gpu{rng.randrange(1, 200)}" for _ in range(rng.randrange(0, 20))}
        assert sorted(expand(compress(names))) == sorted(names)
