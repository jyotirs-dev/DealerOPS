"""
payments.py – Down-payment / outstanding / remark validation
============================================================
Stage 5 collects, per sale, what the customer paid up front and what is
still owed.  When money is still owed, the user must say why (a remark).

``resolve_payment_writes`` is **pure** — no file or network access — so the
rules can be tested without a workbook and mirrored in the browser.
"""
from __future__ import annotations

from typing import Any, Iterable, Mapping

from insurance_rto_updater.models import PaymentWrite

# The register's own spelling comes first.  Header matching goes through
# ``normalize_text``, which flattens the register's embedded newline in
# "Down \nPayment".
FIXED_DOWN_PAYMENT_HEADERS = ("Down \nPayment", "Down Payment")
FIXED_OUTSTANDING_HEADERS = ("Outstanding",)
FIXED_REMARKS_HEADERS = ("Remarks", "Remark")


def _is_blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _amount(value: Any, row_index: int, label: str) -> float:
    try:
        amount = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Row {row_index} needs a numeric {label}.") from exc
    # float("nan") / float("inf") parse but are not payable amounts.
    if amount != amount or amount in (float("inf"), float("-inf")):
        raise ValueError(f"Row {row_index} needs a numeric {label}.")
    if amount < 0:
        raise ValueError(f"Row {row_index} cannot take a negative {label}.")
    return amount


def resolve_payment_writes(
    entries: Iterable[Mapping[str, Any]],
    row_count: int,
    first_data_row: int = 2,
) -> list[PaymentWrite]:
    """
    Validate ``[{"rowNumber": 14, "downPayment": 60000, "outstanding": 24500,
    "remark": "..."}, ...]`` into write instructions.

    Rules
    -----
    * ``downPayment`` is required and must be a non-negative number.
    * ``outstanding`` is optional; blank means "leave the cell alone",
      ``0`` is written as 0.
    * ``remark`` is required when ``outstanding`` is greater than zero and
      is ignored otherwise.
    * A later entry for the same row wins.

    Raises
    ------
    ValueError
        On a non-integer row, a row outside the data range, a missing or
        non-numeric/negative amount, or an outstanding balance with no remark.
    """
    last_data_row = first_data_row + row_count - 1
    resolved: dict[int, PaymentWrite] = {}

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

        down_payment = _amount(entry.get("downPayment"), row_index, "down payment")

        outstanding: float | None = None
        remark: str | None = None
        if not _is_blank(entry.get("outstanding")):
            outstanding = _amount(entry["outstanding"], row_index, "outstanding amount")
            if outstanding > 0:
                raw_remark = entry.get("remark")
                remark = str(raw_remark).strip() if raw_remark is not None else ""
                if not remark:
                    raise ValueError(
                        f"Row {row_index} has an outstanding amount and needs a remark."
                    )

        resolved[row_index] = PaymentWrite(
            row_index=row_index,
            down_payment=down_payment,
            outstanding=outstanding,
            remark=remark,
        )

    return [resolved[row_index] for row_index in sorted(resolved)]
