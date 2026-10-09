"""
test_domain.py – Unit tests for domain logic modules
======================================================
Tests normalization, matching, and assignment individually.
These tests import directly from the new package (no shims).
"""
from __future__ import annotations

import unittest
from decimal import Decimal

from dealerops.domain import matching as matching_module
from dealerops.domain.accessories import (
    group_rows_by_model,
    normalize_model_key,
    resolve_accessory_writes,
)
from dealerops.domain.amounts import finalize_bill_amount
from dealerops.domain.normalization import (
    normalize_customer_name,
    normalize_text,
)
from dealerops.domain.matching import score_all_candidates, serialize_candidates
from dealerops.domain.assignment import (
    assign_bill_to_row,
    assign_bill_to_row_by_filename_first_name,
    detect_row_conflicts,
)
from dealerops.models import Assignment, BillParseResult, ReviewRow, SalesRow


class NormalizationTests(unittest.TestCase):
    """Tests for the normalize_text utility."""

    def test_lowercases_and_strips(self):
        self.assertEqual(normalize_text("  HELLO World  "), "hello world")

    def test_removes_special_characters(self):
        self.assertEqual(normalize_text("ANSHU—Singh_42"), "anshu singh 42")

    def test_empty_string(self):
        self.assertEqual(normalize_text(""), "")

    def test_collapses_whitespace(self):
        self.assertEqual(normalize_text("a    b   c"), "a b c")

    def test_normalize_customer_name_strips_relationship_suffix(self):
        self.assertEqual(
            normalize_customer_name("BADARASINGH C/O NAGUSINGH"),
            "badarasingh",
        )


class MatchingTests(unittest.TestCase):
    """Tests for fuzzy name scoring."""

    def _make_sales_rows(self, names: list[str]) -> list[SalesRow]:
        return [
            SalesRow(
                row_index=i + 2,
                customer_raw=name,
                customer_norm=normalize_customer_name(name),
            )
            for i, name in enumerate(names)
        ]

    def test_exact_match_scores_highest(self):
        rows = self._make_sales_rows(["ANSHU SINGH", "OTHER PERSON"])
        scored = score_all_candidates("ANSHU SINGH", rows)
        # The first result should be the exact match.
        self.assertEqual(scored[0][0].customer_raw, "ANSHU SINGH")
        self.assertGreater(scored[0][1], 90)

    def test_no_rows_returns_empty(self):
        scored = score_all_candidates("ANSHU", [])
        self.assertEqual(scored, [])

    def test_relationship_suffix_in_sales_row_does_not_block_match(self):
        rows = self._make_sales_rows(
            [
                "BADARASINGH C/O NAGUSINGH",
                "MANGU SINGH S/O RAM SINGH JI",
                "AANNAD SINGH S/O NEN SINGH",
            ]
        )
        scored = score_all_candidates("BADARA SINGH", rows)
        self.assertEqual(scored[0][0].customer_raw, "BADARASINGH C/O NAGUSINGH")
        self.assertGreaterEqual(scored[0][1], 95.0)

    def test_missing_query_token_caps_subset_score(self):
        rows = self._make_sales_rows(
            [
                "VIRENDRA VALIYA S/O GIRDHARI",
                "VIRENDRA S/O KANHAIYALAL",
            ]
        )
        scored = score_all_candidates("VIRENDRA VALIYA", rows)
        self.assertEqual(scored[0][0].customer_raw, "VIRENDRA VALIYA S/O GIRDHARI")
        self.assertEqual(scored[0][1], 100.0)
        self.assertEqual(scored[1][0].customer_raw, "VIRENDRA S/O KANHAIYALAL")
        self.assertEqual(scored[1][1], 50.0)

    def test_missing_query_token_caps_subset_score_with_rapidfuzz(self):
        rows = self._make_sales_rows(
            [
                "VIRENDRA VALIYA S/O GIRDHARI",
                "VIRENDRA S/O KANHAIYALAL",
            ]
        )

        class FakeFuzz:
            @staticmethod
            def WRatio(query: str, candidate: str) -> float:
                if candidate == "virendra":
                    return 90.0
                return 100.0

            @staticmethod
            def token_set_ratio(query: str, candidate: str) -> float:
                return 100.0

        previous = matching_module._fuzz
        matching_module._fuzz = FakeFuzz()
        try:
            scored = score_all_candidates("VIRENDRA VALIYA", rows)
        finally:
            matching_module._fuzz = previous

        self.assertEqual(scored[0][0].customer_raw, "VIRENDRA VALIYA S/O GIRDHARI")
        self.assertEqual(scored[0][1], 100.0)
        self.assertEqual(scored[1][0].customer_raw, "VIRENDRA S/O KANHAIYALAL")
        self.assertEqual(scored[1][1], 50.0)

    def test_serialize_candidates_format(self):
        rows = self._make_sales_rows(["ABC"])
        result = serialize_candidates([(rows[0], 95.5)])
        self.assertIn("row=2", result)
        self.assertIn("score=95.50", result)
        self.assertIn("customer=ABC", result)


class AmountAdjustmentTests(unittest.TestCase):
    """Tests for final bill amount adjustments."""

    def test_adds_agent_fee_to_rto_amount(self):
        self.assertEqual(
            finalize_bill_amount("rto", Decimal("3200")),
            Decimal("3700"),
        )

    def test_leaves_insurance_amount_unchanged(self):
        self.assertEqual(
            finalize_bill_amount("insurance", Decimal("5400")),
            Decimal("5400"),
        )


class AssignmentTests(unittest.TestCase):
    """Tests for bill → row assignment logic."""

    def _make_bill(self, customer: str, amount: str = "5000") -> BillParseResult:
        return BillParseResult(
            bill_type="insurance",
            file_name="test.pdf",
            raw_text="",
            customer_name=customer,
            amount=Decimal(amount),
        )

    def _make_sales_rows(self, names: list[str]) -> list[SalesRow]:
        return [
            SalesRow(
                row_index=i + 2,
                customer_raw=name,
                customer_norm=normalize_customer_name(name),
            )
            for i, name in enumerate(names)
        ]

    def test_single_exact_match_returns_assignment(self):
        bill = self._make_bill("ANSHU SINGH SISODIYA")
        rows = self._make_sales_rows(["ANSHU SINGH SISODIYA", "OTHER PERSON"])
        result = assign_bill_to_row(bill, rows, name_threshold=95.0)
        self.assertIsInstance(result, Assignment)
        self.assertEqual(result.row_index, 2)

    def test_no_match_returns_review(self):
        bill = self._make_bill("COMPLETELY DIFFERENT NAME")
        rows = self._make_sales_rows(["ANSHU SINGH SISODIYA"])
        result = assign_bill_to_row(bill, rows, name_threshold=95.0)
        self.assertIsInstance(result, ReviewRow)
        self.assertEqual(result.reason, "NO_MATCH")

    def test_sheet_relationship_suffix_still_allows_assignment(self):
        bill = self._make_bill("BADARA SINGH")
        rows = self._make_sales_rows(
            [
                "BADARASINGH C/O NAGUSINGH",
                "MANGU SINGH S/O RAM SINGH JI",
            ]
        )
        result = assign_bill_to_row(bill, rows, name_threshold=95.0)
        self.assertIsInstance(result, Assignment)
        self.assertEqual(result.row_index, 2)

    def test_filename_first_name_fallback_returns_unique_assignment(self):
        bill = BillParseResult(
            bill_type="rto",
            file_name="virendra_valiya_girdhari_2_feb.pdf",
            raw_text="",
            amount=Decimal("5937"),
            customer_error="CUSTOMER_LABEL_NOT_FOUND",
        )
        rows = self._make_sales_rows(
            ["VIRENDRA VALIYA S/O GIRDHARI", "OTHER PERSON"]
        )
        result = assign_bill_to_row_by_filename_first_name(bill, rows)
        self.assertIsInstance(result, Assignment)
        assert isinstance(result, Assignment)
        self.assertEqual(result.row_index, 2)
        self.assertEqual(result.score, 100.0)

    def test_filename_first_name_fallback_rejects_ambiguous_matches(self):
        bill = BillParseResult(
            bill_type="rto",
            file_name="virendra_valiya_girdhari_2_feb.pdf",
            raw_text="",
            amount=Decimal("5937"),
            customer_error="CUSTOMER_LABEL_NOT_FOUND",
        )
        rows = self._make_sales_rows(
            [
                "VIRENDRA VALIYA S/O GIRDHARI",
                "VIRENDRA S/O KANHAIYALAL",
            ]
        )
        result = assign_bill_to_row_by_filename_first_name(bill, rows)
        self.assertIsNone(result)

    def test_detect_row_conflicts_accepts_unique(self):
        assignments = [
            Assignment("insurance", "a.pdf", 2, Decimal("1000"), "A", 98.0),
            Assignment("rto", "b.pdf", 2, Decimal("2000"), "A", 97.0),
        ]
        # Different bill types on same row = no conflict.
        accepted, conflicts = detect_row_conflicts(assignments)
        self.assertEqual(len(accepted), 2)
        self.assertEqual(len(conflicts), 0)

    def test_detect_row_conflicts_flags_duplicate_type(self):
        assignments = [
            Assignment("insurance", "a.pdf", 2, Decimal("1000"), "A", 98.0),
            Assignment("insurance", "b.pdf", 2, Decimal("2000"), "A", 97.0),
        ]
        # Same bill type on same row = conflict.
        accepted, conflicts = detect_row_conflicts(assignments)
        self.assertEqual(len(accepted), 0)
        self.assertEqual(len(conflicts), 1)
        self.assertEqual(conflicts[0].reason, "MULTIPLE_BILLS_FOR_ROW_TYPE")


class AccessoryGroupingTests(unittest.TestCase):
    HEADER_ROW = ["Invoice No.", "Contact Name", "Model Name"]

    def _rows(self, models: list[str]) -> list[list[str]]:
        return [
            [f"INV-{index}", f"Customer {index}", model]
            for index, model in enumerate(models, start=1)
        ]

    def test_normalize_model_key_folds_case_spacing_and_punctuation(self):
        self.assertEqual(
            normalize_model_key("  SPLENDOR+  Xtec "),
            normalize_model_key("splendor xtec"),
        )

    def test_group_rows_by_model_buckets_matching_names(self):
        groups = group_rows_by_model(
            self.HEADER_ROW,
            self._rows(["Splendor Plus", "splendor  plus", "Passion Pro"]),
        )

        self.assertEqual(len(groups), 2)
        self.assertEqual(groups[0].label, "Splendor Plus")
        self.assertEqual(groups[0].row_indexes, [2, 3])
        self.assertEqual(groups[1].label, "Passion Pro")
        self.assertEqual(groups[1].row_indexes, [4])

    def test_group_rows_by_model_keeps_variants_apart(self):
        groups = group_rows_by_model(
            self.HEADER_ROW,
            self._rows(["Splendor Plus", "Splendor Plus Xtec"]),
        )
        self.assertEqual([group.label for group in groups], [
            "Splendor Plus",
            "Splendor Plus Xtec",
        ])

    def test_group_rows_by_model_orders_largest_group_first(self):
        groups = group_rows_by_model(
            self.HEADER_ROW,
            self._rows(["Passion Pro", "Splendor Plus", "Splendor Plus"]),
        )
        self.assertEqual([len(group.row_indexes) for group in groups], [2, 1])

    def test_group_rows_by_model_collects_blank_models_last(self):
        groups = group_rows_by_model(
            self.HEADER_ROW,
            self._rows(["", "Passion Pro", "   "]),
        )

        self.assertEqual(groups[-1].key, "")
        self.assertEqual(groups[-1].label, "")
        self.assertEqual(groups[-1].row_indexes, [2, 4])

    def test_group_rows_by_model_requires_a_model_column(self):
        with self.assertRaises(ValueError):
            group_rows_by_model(["Contact Name"], self._rows(["Passion Pro"]))


class AccessoryWriteTests(unittest.TestCase):
    def test_resolve_accessory_writes_sorts_and_coerces(self):
        writes = resolve_accessory_writes(
            [{"rowNumber": 4, "value": "3250"}, {"rowNumber": 2, "value": 0}],
            row_count=3,
        )
        self.assertEqual([(w.row_index, w.amount) for w in writes], [
            (2, 0.0),
            (4, 3250.0),
        ])

    def test_resolve_accessory_writes_lets_a_later_override_win(self):
        writes = resolve_accessory_writes(
            [{"rowNumber": 2, "value": 3250}, {"rowNumber": 2, "value": 4100}],
            row_count=3,
        )
        self.assertEqual(len(writes), 1)
        self.assertEqual(writes[0].amount, 4100.0)

    def test_resolve_accessory_writes_rejects_rows_outside_the_sheet(self):
        with self.assertRaises(ValueError):
            resolve_accessory_writes([{"rowNumber": 9, "value": 100}], row_count=3)
        with self.assertRaises(ValueError):
            resolve_accessory_writes([{"rowNumber": 1, "value": 100}], row_count=3)

    def test_resolve_accessory_writes_rejects_bad_amounts(self):
        with self.assertRaises(ValueError):
            resolve_accessory_writes([{"rowNumber": 2, "value": "abc"}], row_count=3)
        with self.assertRaises(ValueError):
            resolve_accessory_writes([{"rowNumber": 2, "value": -5}], row_count=3)



class PriceListMatchTests(unittest.TestCase):
    def _rows(self):
        from dealerops.models import PriceListRow

        return [
            PriceListRow("HF DLX PRO", 1775.0),
            PriceListRow("HF DLX SLF CST BLK", 370.0),
            PriceListRow("Splendor+ Cast self", 1775.0),
            PriceListRow("Spl + Cast self FLEX FUEL", 1775.0),
            PriceListRow("NEW Super Spl. Xtec 2.O", 1850.0),
            PriceListRow("DESTINY 110", 2969.0),
            PriceListRow("DESTINY 110 DISK BRAKE", 3100.0),
        ]

    def test_uses_the_amount_when_every_variant_agrees(self):
        from dealerops.domain.accessories import match_price_list

        match = match_price_list("SPLENDOR +", self._rows())
        self.assertEqual(match.amount, 1775.0)
        self.assertEqual(match.options, [])

    def test_lists_options_when_variants_disagree(self):
        from dealerops.domain.accessories import match_price_list

        match = match_price_list("HF DELUXE", self._rows())
        self.assertIsNone(match.amount)
        self.assertEqual([row.accessories for row in match.options], [1775.0, 370.0])

    def test_expands_abbreviations_and_prefers_an_exact_name(self):
        from dealerops.domain.accessories import match_price_list

        self.assertEqual(match_price_list("SUPER SPLENDOR XTEC 2.0", self._rows()).amount, 1850.0)
        self.assertEqual(match_price_list("DESTINY 110", self._rows()).amount, 2969.0)

    def test_returns_nothing_for_an_unknown_or_blank_model(self):
        from dealerops.domain.accessories import match_price_list

        for model in ("PLEASURE+", ""):
            match = match_price_list(model, self._rows())
            self.assertIsNone(match.amount)
            self.assertEqual(match.options, [])


if __name__ == "__main__":
    unittest.main()


class PaymentWriteTests(unittest.TestCase):
    def _resolve(self, entries, row_count=3):
        from dealerops.domain.payments import resolve_payment_writes

        return resolve_payment_writes(entries, row_count)

    def test_full_sale_with_outstanding_and_remark(self):
        [write] = self._resolve(
            [{"rowNumber": 2, "downPayment": 60000, "outstanding": 24500,
              "remark": "  Cheque on the 15th "}]
        )
        self.assertEqual(
            (write.row_index, write.down_payment, write.outstanding, write.remark),
            (2, 60000.0, 24500.0, "Cheque on the 15th"),
        )

    def test_blank_outstanding_is_left_untouched_and_needs_no_remark(self):
        for blank in (None, "", "  "):
            with self.subTest(blank=blank):
                [write] = self._resolve(
                    [{"rowNumber": 2, "downPayment": 1000, "outstanding": blank}]
                )
                self.assertIsNone(write.outstanding)
                self.assertIsNone(write.remark)

    def test_zero_outstanding_is_written_and_drops_the_remark(self):
        [write] = self._resolve(
            [{"rowNumber": 2, "downPayment": 1000, "outstanding": 0, "remark": "old"}]
        )
        self.assertEqual(write.outstanding, 0.0)
        self.assertIsNone(write.remark)

    def test_outstanding_without_remark_is_rejected(self):
        for remark in (None, "", "   "):
            with self.subTest(remark=remark):
                with self.assertRaisesRegex(ValueError, "needs a remark"):
                    self._resolve(
                        [{"rowNumber": 2, "downPayment": 1000,
                          "outstanding": 500, "remark": remark}]
                    )

    def test_down_payment_is_required_numeric_and_non_negative(self):
        for bad in (None, "", "abc", -1, "nan"):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    self._resolve([{"rowNumber": 2, "downPayment": bad}])

    def test_negative_outstanding_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "negative"):
            self._resolve(
                [{"rowNumber": 2, "downPayment": 1, "outstanding": -5, "remark": "x"}]
            )

    def test_row_outside_the_sheet_is_rejected(self):
        for row in (1, 5):
            with self.subTest(row=row):
                with self.assertRaisesRegex(ValueError, "outside"):
                    self._resolve([{"rowNumber": row, "downPayment": 1}])

    def test_later_entry_for_a_row_wins_and_output_is_sorted(self):
        writes = self._resolve(
            [
                {"rowNumber": 4, "downPayment": 1},
                {"rowNumber": 2, "downPayment": 2},
                {"rowNumber": 4, "downPayment": 3},
            ]
        )
        self.assertEqual([(w.row_index, w.down_payment) for w in writes], [(2, 2.0), (4, 3.0)])
