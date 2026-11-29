"""Slurm hostlist expressions: ``nid[001000-001063,001070],login[1-2]``."""

import re
from collections.abc import Iterable

_TRAILING_DIGITS = re.compile(r"^(.*?)(\d+)$")


def _split_top_level(expr: str) -> list[str]:
    """Split on commas that are not inside brackets."""
    parts: list[str] = []
    depth = 0
    start = 0
    for i, ch in enumerate(expr):
        if ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth < 0:
                raise ValueError(f"unbalanced ']' in hostlist {expr!r}")
        elif ch == "," and depth == 0:
            parts.append(expr[start:i])
            start = i + 1
    if depth != 0:
        raise ValueError(f"unbalanced '[' in hostlist {expr!r}")
    parts.append(expr[start:])
    return [p.strip() for p in parts if p.strip()]


def _expand_ranges(body: str) -> list[str]:
    values: list[str] = []
    for item in body.split(","):
        item = item.strip()
        if not item:
            continue
        lo, sep, hi = item.partition("-")
        if not lo.isdigit() or (sep and not hi.isdigit()):
            raise ValueError(f"invalid range {item!r} in hostlist")
        if not sep:
            values.append(lo)
            continue
        start, end = int(lo), int(hi)
        if end < start:
            raise ValueError(f"descending range {item!r} in hostlist")
        width = len(lo)
        values.extend(str(n).zfill(width) for n in range(start, end + 1))
    return values


def _expand_one(pattern: str) -> list[str]:
    open_at = pattern.find("[")
    if open_at < 0:
        return [pattern]
    close_at = pattern.find("]", open_at)
    if close_at < 0:
        raise ValueError(f"unbalanced '[' in hostlist {pattern!r}")
    prefix = pattern[:open_at]
    tails = _expand_one(pattern[close_at + 1 :])
    return [
        prefix + value + tail
        for value in _expand_ranges(pattern[open_at + 1 : close_at])
        for tail in tails
    ]


def expand(expr: str | None) -> list[str]:
    """Expand a hostlist expression into host names, keeping order."""
    if not expr:
        return []
    names: list[str] = []
    for part in _split_top_level(expr):
        names.extend(_expand_one(part))
    return names


def format_ranges(numbers: list[int], width: int = 0) -> str:
    """Sorted numbers as ``1-3,7``, zero padded to ``width``."""
    chunks: list[str] = []
    start = prev = numbers[0]
    for n in [*numbers[1:], None]:
        if n is not None and n == prev + 1:
            prev = n
            continue
        lo = str(start).zfill(width)
        chunks.append(lo if start == prev else f"{lo}-{str(prev).zfill(width)}")
        if n is not None:
            start = prev = n
    return ",".join(chunks)


def compress(names: Iterable[str]) -> str:
    """Compress host names into a hostlist expression.

    Names are grouped by prefix and by the width of their trailing number; zero padded
    numbers keep their width. An unpadded number joins a padded group of the same
    width (``n09,n10`` -> ``n[09-10]``), other unpadded numbers form their own group.
    Groups appear in order of first occurrence, numbers are sorted inside a group.
    """
    entries: dict[str, tuple[str, str] | None] = {}
    for name in names:
        match = _TRAILING_DIGITS.match(name)
        entries.setdefault(name, (match.group(1), match.group(2)) if match else None)
    padded = {
        (prefix, len(digits))
        for prefix, digits in filter(None, entries.values())
        if digits.startswith("0") and len(digits) > 1
    }
    groups: dict[tuple[str, int] | str, set[int]] = {}
    for name, parsed in entries.items():
        if parsed is None:
            groups[name] = set()
            continue
        prefix, digits = parsed
        width = len(digits) if (prefix, len(digits)) in padded else 0
        groups.setdefault((prefix, width), set()).add(int(digits))

    parts: list[str] = []
    for key, numbers in groups.items():
        if isinstance(key, str):
            parts.append(key)
            continue
        prefix, width = key
        ordered = sorted(numbers)
        if len(ordered) == 1:
            parts.append(f"{prefix}{str(ordered[0]).zfill(width)}")
        else:
            parts.append(f"{prefix}[{format_ranges(ordered, width)}]")
    return ",".join(parts)
