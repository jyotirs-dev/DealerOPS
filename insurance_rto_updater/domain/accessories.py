"""
accessories.py – Model grouping and accessory-write validation
===============================================================
Accessories are priced per bike *model*, not per bike.  A register with
68 invoice rows usually covers a dozen distinct models, so the user types
one amount per model and it lands in every row that sells that model.

This module answers the two questions that requires:

  1. Which rows belong to which model?      → ``group_rows_by_model``
  2. Is this set of typed amounts writable? → ``resolve_accessory_writes``

Both are **pure** — no file or network access — so the grouping rule can
be tested without a workbook, and the browser can mirror it to build the
same groups client-side before anything is sent to the server.
"""
from __future__ import annotations

from typing import Any, Iterable, Mapping, Sequence

from insurance_rto_updater.domain.normalization import normalize_text
from insurance_rto_updater.models import AccessoryWrite, ModelGroup

FIXED_MODEL_HEADER = "Model Name"

# The register's own spelling comes first; the corrected spelling is accepted
# so a workbook someone has fixed by hand still writes to the right column.
FIXED_ACCESSORIES_HEADERS = ("Accesories", "Accessories")


def normalize_model_key(value: Any) -> str:
    """
    Grouping key for a model name: case-folded, punctuation-flattened,
    whitespace-collapsed.

    Examples
    --------
    >>> normalize_model_key("  SPLENDOR+  xtec ")
    'splendor xtec'
    >>> normalize_model_key(None)
    ''
    """
    if value is None:
        return ""
    return normalize_text(str(value))


def find_column_index(header_row: Sequence[Any], header_name: str) -> int | None:
    """Return the 0-based index of *header_name*, or ``None`` when absent."""
    target = normalize_text(header_name)
    for index, cell in enumerate(header_row):
        if normalize_text(str(cell or "")) == target:
            return index
    return None


def group_rows_by_model(
    header_row: Sequence[Any],
    data_rows: Iterable[Sequence[Any]],
    model_header: str = FIXED_MODEL_HEADER,
    first_data_row: int = 2,
) -> list[ModelGroup]:
    """
    Bucket sales rows by model name.

    Groups are returned largest-first so the highest-leverage entries come
    up first in the UI; ties keep sheet order.  Rows whose model cell is
    blank collect into a single trailing group with an empty ``label`` —
    they are surfaced rather than silently dropped.

    Raises
    ------
    ValueError
        When the sheet has no model-name column.
    """
    model_index = find_column_index(header_row, model_header)
    if model_index is None:
        raise ValueError(f"Header not found in sheet: {model_header}")

    groups: dict[str, ModelGroup] = {}
    for offset, row in enumerate(data_rows):
        raw = row[model_index] if model_index < len(row) else None
        label = str(raw).strip() if raw is not None else ""
        key = normalize_model_key(label)

        group = groups.get(key)
        if group is None:
            group = ModelGroup(key=key, label=label)
            groups[key] = group
        group.row_indexes.append(first_data_row + offset)

    ordered = sorted(
        groups.values(),
        key=lambda group: (group.key == "", -len(group.row_indexes)),
    )
    return ordered


def resolve_accessory_writes(
    entries: Iterable[Mapping[str, Any]],
    row_count: int,
    first_data_row: int = 2,
) -> list[AccessoryWrite]:
    """
    Validate ``[{"rowNumber": 14, "value": 3250}, ...]`` into write
    instructions.

    A later entry for the same row wins, so a per-bike override can follow
    its group's amount in the same payload without the caller de-duplicating.

    Raises
    ------
    ValueError
        On a non-integer row, a row outside the sheet's data range, a
        non-numeric amount, or a negative amount.
    """
    last_data_row = first_data_row + row_count - 1
    resolved: dict[int, float] = {}

    for entry in entries:
        try:
            row_index = int(entry["rowNumber"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("Each entry needs an integer rowNumber.") from exc

        if row_index < first_data_row or row_index > last_data_row:
            raise ValueError(
                f"Row {row_index} is outside the sheet's data rows "
                f"({first_data_row}–{last_data_row})."
            )

        try:
            amount = float(entry["value"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(
                f"Row {row_index} needs a numeric accessories value."
            ) from exc

        if amount < 0:
            raise ValueError(f"Row {row_index} cannot take a negative amount.")

        resolved[row_index] = amount

    return [
        AccessoryWrite(row_index=row_index, amount=resolved[row_index])
        for row_index in sorted(resolved)
    ]
