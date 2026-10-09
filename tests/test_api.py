from __future__ import annotations

import io
import pandas as pd
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook

import app as app_module
from dealerops.domain.accessories import FIXED_ACCESSORIES_HEADERS
from dealerops.workbook import (
    FIXED_CUSTOMER_HEADER,
    FIXED_INSURANCE_HEADER,
    FIXED_RTO_HEADER,
)

INSURANCE_REPORT_TEXT = """MIS BUSINESS REPORT USER WISE

S.No.
User Name
Policy
Type
Policy Number
Customer
Name
Start
Date
OD
Premium
NCB
ND
Cover
RTI
Cover
RSA
addons
Gross
Premium
1.
MAHENDRA61835
N
993792623750035786
VIRENDRA
VALIYA
2/2/2026
8:00:28
PM
851
0
YES
NO
NO
5548
2.
MAHENDRA61835
N
993792623750039494 IMAM SHAH
2/6/2026
5:12:13
PM
802
0
YES
NO
NO
5491
Total
1653
0
11039
"""


class ApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.upload_root = Path(self.temp_dir.name) / "uploads"
        self.output_root = Path(self.temp_dir.name) / "outputs"
        self.upload_patch = patch.object(app_module, "UPLOAD_ROOT", self.upload_root)
        self.output_patch = patch.object(app_module, "OUTPUT_ROOT", self.output_root)
        self.upload_patch.start()
        self.output_patch.start()
        self.addCleanup(self.upload_patch.stop)
        self.addCleanup(self.output_patch.stop)
        app_module._ensure_dirs()
        app_module.app.config["TESTING"] = True
        self.client = app_module.app.test_client()

    def _workbook_bytes(
        self,
        existing_insurance: int | str = "",
        existing_rto: int | str = "",
        customer_rows: list[list[str | int]] | None = None,
    ) -> bytes:
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.title = "Vehicle Sales Register"
        worksheet.append(
            [
                FIXED_CUSTOMER_HEADER,
                FIXED_INSURANCE_HEADER,
                FIXED_RTO_HEADER,
            ]
        )
        rows = customer_rows or [
            ["Ramesh Kumar", existing_insurance, ""],
            ["Suresh Sharma", "", existing_rto],
        ]
        for row in rows:
            worksheet.append(row)
        buffer = io.BytesIO()
        workbook.save(buffer)
        return buffer.getvalue()

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_updates_and_returns_workbook(
        self,
        mocked_extract,
    ) -> None:
        def fake_extract(path: Path) -> str:
            if "insurance" in path.name:
                return "Insured: Ramesh Kumar\nGrand Total: 5400"
            return "Received From: Suresh Sharma\nGrand Total: 3200"

        mocked_extract.side_effect = fake_extract

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(self._workbook_bytes()),
                    "sales.xlsx",
                ),
                "insurance_files": (
                    io.BytesIO(b"insurance"),
                    "insurance-one.pdf",
                ),
                "rto_files": (
                    io.BytesIO(b"rto"),
                    "rto-one.pdf",
                ),
                "clear_existing": "1",
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["sheetTitle"], "Vehicle Sales Register")
        self.assertEqual(payload["summary"]["billsProcessed"], 2)
        self.assertEqual(payload["summary"]["billsUpdated"], 2)
        self.assertEqual(payload["reviewRows"], [])
        self.assertTrue(payload["downloadUrl"].endswith("sales.xlsx"))
        self.assertTrue(payload["reviewCsvUrl"].endswith("review_conflicts.csv"))
        self.assertEqual(payload["rows"][0][1], 5400.0)
        self.assertEqual(payload["rows"][1][2], 3700.0)

        review_response = self.client.get(payload["reviewCsvUrl"])
        self.assertEqual(review_response.status_code, 200)

        download_response = self.client.get(payload["downloadUrl"])
        self.assertEqual(download_response.status_code, 200)

        workbook = load_workbook(io.BytesIO(download_response.data))
        worksheet = workbook[payload["sheetTitle"]]
        self.assertEqual(worksheet.cell(row=2, column=2).value, 5400.0)
        self.assertEqual(worksheet.cell(row=3, column=3).value, 3700.0)

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_updates_multiple_rows_from_insurance_report(
        self,
        mocked_extract,
    ) -> None:
        def fake_extract(path: Path) -> str:
            if "insurance" in path.name:
                return INSURANCE_REPORT_TEXT
            return "Received From: Suresh Sharma\nGrand Total: 3200"

        mocked_extract.side_effect = fake_extract

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(
                        self._workbook_bytes(
                            customer_rows=[
                                ["VIRENDRA VALIYA", "", ""],
                                ["IMAM SHAH", "", ""],
                                ["Suresh Sharma", "", ""],
                            ]
                        )
                    ),
                    "sales.xlsx",
                ),
                "insurance_files": (
                    io.BytesIO(b"insurance-report"),
                    "insurance-report.pdf",
                ),
                "rto_files": (
                    io.BytesIO(b"rto"),
                    "rto-one.pdf",
                ),
                "clear_existing": "1",
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["summary"]["billsProcessed"], 3)
        self.assertEqual(payload["summary"]["billsUpdated"], 3)
        self.assertEqual(payload["summary"]["rowsUpdated"], 3)
        self.assertEqual(payload["reviewRows"], [])
        self.assertEqual(payload["rows"][0][1], 5548.0)
        self.assertEqual(payload["rows"][1][1], 5491.0)
        self.assertEqual(payload["rows"][2][2], 3700.0)

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_returns_review_rows_with_reason(
        self,
        mocked_extract,
    ) -> None:
        mocked_extract.return_value = "Insured: Unknown Person\nGrand Total: 5400"

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(self._workbook_bytes()),
                    "sales.xlsx",
                ),
                "insurance_files": (
                    io.BytesIO(b"insurance"),
                    "insurance-one.pdf",
                ),
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["summary"]["billsUpdated"], 0)
        self.assertEqual(payload["summary"]["billsReview"], 1)
        self.assertEqual(len(payload["reviewRows"]), 1)
        self.assertEqual(payload["reviewRows"][0]["billFile"], "insurance-one.pdf")
        self.assertEqual(payload["reviewRows"][0]["reason"], "NO_MATCH")

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_preserves_existing_rto_values_when_clear_disabled(
        self,
        mocked_extract,
    ) -> None:
        mocked_extract.return_value = "Received From: Suresh Sharma\nGrand Total: 3200"

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(self._workbook_bytes(existing_rto=1800)),
                    "sales.xlsx",
                ),
                "rto_files": (
                    io.BytesIO(b"rto"),
                    "rto-one.pdf",
                ),
                "clear_existing": "0",
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["summary"]["billsUpdated"], 0)
        self.assertEqual(payload["summary"]["rowsUpdated"], 0)
        self.assertEqual(payload["summary"]["billsReview"], 1)
        self.assertEqual(payload["reviewRows"][0]["reason"], "EXISTING_TARGET_VALUE")
        self.assertEqual(payload["reviewRows"][0]["extractedAmount"], "3700")
        self.assertEqual(payload["rows"][1][2], 1800)

        download_response = self.client.get(payload["downloadUrl"])
        self.assertEqual(download_response.status_code, 200)

        workbook = load_workbook(io.BytesIO(download_response.data))
        worksheet = workbook[payload["sheetTitle"]]
        self.assertEqual(worksheet.cell(row=3, column=3).value, 1800)

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_clears_only_rto_column_when_requested(
        self,
        mocked_extract,
    ) -> None:
        mocked_extract.return_value = "Received From: Suresh Sharma\nGrand Total: 3200"

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(
                        self._workbook_bytes(
                            existing_insurance=5400,
                            existing_rto=1800,
                        )
                    ),
                    "sales.xlsx",
                ),
                "rto_files": (
                    io.BytesIO(b"rto"),
                    "rto-one.pdf",
                ),
                "clear_existing": "1",
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["rows"][0][1], 5400)
        self.assertEqual(payload["rows"][1][2], 3700.0)

        download_response = self.client.get(payload["downloadUrl"])
        self.assertEqual(download_response.status_code, 200)

        workbook = load_workbook(io.BytesIO(download_response.data))
        worksheet = workbook[payload["sheetTitle"]]
        self.assertEqual(worksheet.cell(row=2, column=2).value, 5400)
        self.assertEqual(worksheet.cell(row=3, column=3).value, 3700.0)

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_clears_only_insurance_column_when_requested(
        self,
        mocked_extract,
    ) -> None:
        mocked_extract.return_value = "Insured: Ramesh Kumar\nGrand Total: 5400"

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(
                        self._workbook_bytes(
                            existing_insurance=1000,
                            existing_rto=1800,
                        )
                    ),
                    "sales.xlsx",
                ),
                "insurance_files": (
                    io.BytesIO(b"insurance"),
                    "insurance-one.pdf",
                ),
                "clear_existing": "1",
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["rows"][0][1], 5400.0)
        self.assertEqual(payload["rows"][1][2], 1800)

        download_response = self.client.get(payload["downloadUrl"])
        self.assertEqual(download_response.status_code, 200)

        workbook = load_workbook(io.BytesIO(download_response.data))
        worksheet = workbook[payload["sheetTitle"]]
        self.assertEqual(worksheet.cell(row=2, column=2).value, 5400.0)
        self.assertEqual(worksheet.cell(row=3, column=3).value, 1800)

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_process_endpoint_uses_filename_first_name_fallback(
        self,
        mocked_extract,
    ) -> None:
        mocked_extract.return_value = "Grand Total: 5937"

        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(
                        self._workbook_bytes(
                            customer_rows=[
                                ["VIRENDRA VALIYA S/O GIRDHARI", "", ""],
                                ["OTHER PERSON", "", ""],
                            ]
                        )
                    ),
                    "sales.xlsx",
                ),
                "rto_files": (
                    io.BytesIO(b"rto"),
                    "virendra_valiya_girdhari_2_feb.pdf",
                ),
                "clear_existing": "1",
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        assert payload is not None

        self.assertEqual(payload["summary"]["billsUpdated"], 1)
        self.assertEqual(payload["summary"]["parseFailures"], 0)
        self.assertEqual(payload["reviewRows"], [])
        self.assertEqual(payload["rows"][0][2], 6437.0)

    def test_process_endpoint_requires_receipts(self) -> None:
        response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(self._workbook_bytes()),
                    "sales.xlsx",
                ),
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.get_json()["error"],
            "Upload at least one insurance or RTO bill.",
        )

    def test_generate_sales_register_endpoint_success(self) -> None:
        raw_data = [
            {
                "Invoice Date": "2026-02-14",
                "Invoice Number": "INV-001",
                "Contact Name": "John Doe",
                "Contact Mobile Number": "9999988888",
                "Contact Address": "123 Main St",
                "Model Name": "Model S",
                "Color": "Red",
                "VIN": "1234567890VIN",
                "Total Invoice Amount": 1500000.0,
                "Pre Vat Discount": 10000.0,
                "Financer Name": "HDFC",
                "Invoice Status": "Invoiced",
            }
        ]
        df = pd.DataFrame(raw_data)
        excel_io = io.BytesIO()
        df.to_excel(excel_io, index=False)
        excel_io.seek(0)

        response = self.client.post(
            "/api/generate-sales-register",
            data={
                "raw_file": (excel_io, "raw_invoices.xlsx"),
            },
            content_type="multipart/form-data",
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertIsNotNone(payload)
        self.assertEqual(payload["rowsWritten"], 1)
        self.assertEqual(payload["monthYear"], "Feb2026")
        self.assertIn("downloadUrl", payload)
        self.assertIn("manualColumns", payload)

    @patch("dealerops.pipeline.extract_text_from_file")
    def test_edit_cell_endpoint_writes_flagged_value_into_workbook(
        self,
        mocked_extract,
    ) -> None:
        mocked_extract.return_value = "Insured: Unknown Person\nGrand Total: 5400"

        process_response = self.client.post(
            "/api/process",
            data={
                "workbook": (
                    io.BytesIO(self._workbook_bytes()),
                    "sales.xlsx",
                ),
                "insurance_files": (
                    io.BytesIO(b"insurance"),
                    "insurance-one.pdf",
                ),
            },
            content_type="multipart/form-data",
        )
        process_payload = process_response.get_json()
        job_id = process_payload["jobId"]
        workbook_filename = Path(process_payload["downloadUrl"]).name

        edit_response = self.client.post(
            f"/api/jobs/{job_id}/edit-cell",
            json={
                "workbookFileName": workbook_filename,
                "rowNumber": 2,
                "field": "insurance",
                "value": 5400,
            },
        )

        self.assertEqual(edit_response.status_code, 200)
        edit_payload = edit_response.get_json()
        self.assertEqual(edit_payload["rows"][0][1], 5400.0)

        download_response = self.client.get(process_payload["downloadUrl"])
        workbook = load_workbook(io.BytesIO(download_response.data))
        worksheet = workbook[process_payload["sheetTitle"]]
        self.assertEqual(worksheet.cell(row=2, column=2).value, 5400.0)

    def test_edit_cell_endpoint_rejects_unknown_job(self) -> None:
        response = self.client.post(
            "/api/jobs/does-not-exist/edit-cell",
            json={
                "workbookFileName": "sales.xlsx",
                "rowNumber": 2,
                "field": "insurance",
                "value": 5400,
            },
        )
        self.assertEqual(response.status_code, 404)

    def test_generate_sales_register_endpoint_requires_file(self) -> None:
        response = self.client.post(
            "/api/generate-sales-register",
            data={},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("error", response.get_json())


class _JobDirsTestCase(unittest.TestCase):
    """Shared fixture: patched upload/output roots and a Flask test client."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.upload_root = Path(self.temp_dir.name) / "uploads"
        self.output_root = Path(self.temp_dir.name) / "outputs"
        self.upload_patch = patch.object(app_module, "UPLOAD_ROOT", self.upload_root)
        self.output_patch = patch.object(app_module, "OUTPUT_ROOT", self.output_root)
        self.upload_patch.start()
        self.output_patch.start()
        self.addCleanup(self.upload_patch.stop)
        self.addCleanup(self.output_patch.stop)
        app_module._ensure_dirs()
        app_module.app.config["TESTING"] = True
        self.client = app_module.app.test_client()


class AccessoriesApiTests(_JobDirsTestCase):
    def _register_bytes(self) -> bytes:
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.title = "Vehicle Sales Register"
        worksheet.append(
            [
                FIXED_CUSTOMER_HEADER,
                "Model Name",
                FIXED_INSURANCE_HEADER,
                FIXED_RTO_HEADER,
                FIXED_ACCESSORIES_HEADERS[0],
            ]
        )
        worksheet.append(["Ramesh Kumar", "Splendor Plus", "", "", ""])
        worksheet.append(["Suresh Sharma", "Splendor Plus", "", "", ""])
        worksheet.append(["Meena Sharma", "Passion Pro", "", "", ""])
        buffer = io.BytesIO()
        workbook.save(buffer)
        return buffer.getvalue()

    def _post(self, entries: str):
        return self.client.post(
            "/api/accessories",
            data={
                "workbook": (io.BytesIO(self._register_bytes()), "sales.xlsx"),
                "entries": entries,
            },
            content_type="multipart/form-data",
        )

    def test_accessories_endpoint_writes_every_row_of_a_group(self) -> None:
        response = self._post(
            '[{"rowNumber": 2, "value": 3250}, {"rowNumber": 3, "value": 3250}]'
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["rowsUpdated"], 2)
        self.assertEqual(payload["modelsUpdated"], 1)
        self.assertEqual(payload["rows"][0][4], 3250.0)
        self.assertEqual(payload["rows"][1][4], 3250.0)
        self.assertEqual(payload["rows"][2][4], "")

        download = self.client.get(payload["downloadUrl"])
        worksheet = load_workbook(io.BytesIO(download.data))[payload["sheetTitle"]]
        self.assertEqual(worksheet.cell(row=2, column=5).value, 3250.0)
        self.assertEqual(worksheet.cell(row=3, column=5).value, 3250.0)
        self.assertIsNone(worksheet.cell(row=4, column=5).value)

    def test_accessories_endpoint_rejects_a_row_outside_the_sheet(self) -> None:
        response = self._post('[{"rowNumber": 99, "value": 3250}]')
        self.assertEqual(response.status_code, 400)
        self.assertIn("outside", response.get_json()["error"])

    def test_accessories_endpoint_rejects_a_non_numeric_amount(self) -> None:
        response = self._post('[{"rowNumber": 2, "value": "abc"}]')
        self.assertEqual(response.status_code, 400)
        self.assertIn("numeric", response.get_json()["error"])

    def test_accessories_endpoint_requires_at_least_one_entry(self) -> None:
        response = self._post("[]")
        self.assertEqual(response.status_code, 400)

    def test_accessories_endpoint_requires_a_workbook(self) -> None:
        response = self.client.post(
            "/api/accessories",
            data={"entries": '[{"rowNumber": 2, "value": 100}]'},
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 400)


    @patch("app.extract_text_from_file")
    def test_price_list_endpoint_matches_each_model(self, mock_extract) -> None:
        mock_extract.return_value = (
            "Splendor+ Cast self \n78309\n5727\n6989\n1775 93550\n94450\n"
        )
        response = self.client.post(
            "/api/accessories/price-list",
            data={
                "priceList": (io.BytesIO(b"%PDF"), "prices.pdf"),
                "models": '["Splendor Plus", "Passion Pro"]',
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 200)
        matches = response.get_json()["matches"]
        self.assertEqual(matches[0]["amount"], 1775.0)
        self.assertEqual(matches[0]["source"], "Splendor+ Cast self")
        self.assertIsNone(matches[1]["amount"])

    def test_price_list_endpoint_rejects_a_non_pdf(self) -> None:
        response = self.client.post(
            "/api/accessories/price-list",
            data={
                "priceList": (io.BytesIO(b"x"), "prices.xlsx"),
                "models": '["Splendor Plus"]',
            },
            content_type="multipart/form-data",
        )
        self.assertEqual(response.status_code, 400)


if __name__ == "__main__":
    unittest.main()


class PaymentsApiTests(_JobDirsTestCase):
    def _register_bytes(self) -> bytes:
        workbook = Workbook()
        worksheet = workbook.active
        worksheet.title = "Vehicle Sales Register"
        worksheet.append(
            [
                FIXED_CUSTOMER_HEADER,
                FIXED_INSURANCE_HEADER,
                FIXED_RTO_HEADER,
                "Down \nPayment",
                "Outstanding",
                "Remarks",
            ]
        )
        worksheet.append(["Ramesh Kumar", "", "", "", "", ""])
        worksheet.append(["Suresh Sharma", "", "", "", "", ""])
        worksheet.append(["Meena Sharma", "", "", "", "", "keep me"])
        buffer = io.BytesIO()
        workbook.save(buffer)
        return buffer.getvalue()

    def _post(self, entries: str):
        return self.client.post(
            "/api/payments",
            data={
                "workbook": (io.BytesIO(self._register_bytes()), "sales.xlsx"),
                "entries": entries,
            },
            content_type="multipart/form-data",
        )

    def test_payments_endpoint_writes_down_payment_outstanding_and_remark(self) -> None:
        response = self._post(
            '[{"rowNumber": 2, "downPayment": 60000, "outstanding": 24500,'
            ' "remark": "Cheque on the 15th"},'
            ' {"rowNumber": 3, "downPayment": 80000}]'
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["salesUpdated"], 2)

        download = self.client.get(payload["downloadUrl"])
        sheet = load_workbook(io.BytesIO(download.data))[payload["sheetTitle"]]
        self.assertEqual(
            [sheet.cell(row=2, column=c).value for c in (4, 5, 6)],
            [60000.0, 24500.0, "Cheque on the 15th"],
        )
        self.assertEqual(sheet.cell(row=3, column=4).value, 80000.0)
        self.assertIsNone(sheet.cell(row=3, column=5).value)
        self.assertIsNone(sheet.cell(row=3, column=6).value)
        # An untouched sale keeps what it had.
        self.assertIsNone(sheet.cell(row=4, column=4).value)
        self.assertEqual(sheet.cell(row=4, column=6).value, "keep me")

    def test_payments_endpoint_requires_a_remark_with_outstanding(self) -> None:
        response = self._post(
            '[{"rowNumber": 2, "downPayment": 1000, "outstanding": 500}]'
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("remark", response.get_json()["error"])

    def test_payments_endpoint_rejects_bad_input(self) -> None:
        for body in ("[]", "{}", "not json", '[{"rowNumber": 99, "downPayment": 1}]'):
            with self.subTest(body=body):
                self.assertEqual(self._post(body).status_code, 400)

    def test_payments_endpoint_rejects_a_missing_workbook(self) -> None:
        response = self.client.post(
            "/api/payments", data={}, content_type="multipart/form-data"
        )
        self.assertEqual(response.status_code, 400)
