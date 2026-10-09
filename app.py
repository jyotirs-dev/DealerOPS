"""
app.py – Flask API + React SPA host
===================================
Serves the built React frontend and exposes the local-workbook processing API.
The core extraction and matching logic remains in ``dealerops``.
"""
from __future__ import annotations

import json
import os
import re
import uuid
from dataclasses import asdict
from pathlib import Path
from typing import Any

from flask import Flask, abort, jsonify, request, send_file, send_from_directory
from werkzeug.exceptions import NotFound
from werkzeug.utils import secure_filename

from dealerops.domain.accessories import (
    FIXED_ACCESSORIES_HEADERS,
    group_rows_by_model,
    match_price_list,
    resolve_accessory_writes,
)
from dealerops.domain.payments import (
    FIXED_DOWN_PAYMENT_HEADERS,
    FIXED_OUTSTANDING_HEADERS,
    FIXED_REMARKS_HEADERS,
    resolve_payment_writes,
)
from dealerops.extraction.file_router import extract_text_from_file
from dealerops.extraction.text_parser import extract_price_list_rows
from dealerops.workbook import (
    FIXED_CUSTOMER_HEADER,
    FIXED_INSURANCE_HEADER,
    FIXED_RTO_HEADER,
    LocalWorkbookAdapter,
)
from dealerops.models import ProcessingConfig, ProcessingResult
from dealerops.pipeline import run_processing_pipeline
from dealerops.sales_register import generate_sales_register

# ---------------------------------------------------------------------------
# Application constants
# ---------------------------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"
UPLOAD_ROOT = BASE_DIR / "uploads"
OUTPUT_ROOT = BASE_DIR / "outputs"
WORKBOOK_EXTENSIONS = {".xlsx", ".xlsm"}
ALLOWED_BILL_EXTENSIONS = {
    ".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp"
}
DEFAULT_CUSTOMER_LABELS = ["Insured", "Insured Name", "Received From"]
DEFAULT_AMOUNT_LABELS = [
    "Received with Thanks Rs",
    "Grand Total (in Rs)",
    "Grand Total",
    "Final Amount",
    "Amount Payable",
    "Net Payable",
]


# ---------------------------------------------------------------------------
# Pure helper functions
# ---------------------------------------------------------------------------

def _ensure_dirs() -> None:
    UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
    OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)


def _save_uploaded_files(
    files: list[Any],
    target_dir: Path,
    allowed_extensions: set[str],
) -> list[Path]:
    saved: list[Path] = []
    target_dir.mkdir(parents=True, exist_ok=True)

    for file_storage in files:
        if not file_storage or not file_storage.filename:
            continue
        safe_name = secure_filename(file_storage.filename)
        suffix = Path(safe_name).suffix.lower()
        if suffix not in allowed_extensions:
            raise ValueError(f"Unsupported file type: {safe_name}")
        destination = target_dir / safe_name
        file_storage.save(destination)
        saved.append(destination)

    return saved


def _save_uploaded_workbook(file_storage: Any, target_dir: Path) -> Path:
    if not file_storage or not file_storage.filename:
        raise ValueError("Upload an Excel workbook before processing.")

    saved = _save_uploaded_files(
        [file_storage],
        target_dir=target_dir,
        allowed_extensions=WORKBOOK_EXTENSIONS,
    )
    if not saved:
        raise ValueError("Upload an Excel workbook before processing.")
    return saved[0]


def _parse_csv_labels(field_name: str, default: list[str]) -> list[str]:
    raw = request.form.get(field_name, "").strip()
    if not raw:
        return default
    values = [item.strip() for item in raw.split(",") if item.strip()]
    return values or default


def _parse_processing_config() -> ProcessingConfig:
    threshold_raw = request.form.get("name_threshold", "95").strip()
    try:
        name_threshold = float(threshold_raw)
    except ValueError as exc:
        raise ValueError("Name threshold must be numeric.") from exc
    if name_threshold < 0 or name_threshold > 100:
        raise ValueError("Name threshold must be between 0 and 100.")

    amount_position = request.form.get("amount_position", "same_line").strip()
    if amount_position not in {"same_line", "next_line"}:
        raise ValueError("Amount position must be either same_line or next_line.")

    return ProcessingConfig(
        sheet_name=None,
        customer_header=FIXED_CUSTOMER_HEADER,
        insurance_header=FIXED_INSURANCE_HEADER,
        rto_header=FIXED_RTO_HEADER,
        customer_labels=_parse_csv_labels(
            "customer_labels", DEFAULT_CUSTOMER_LABELS
        ),
        amount_labels=_parse_csv_labels(
            "amount_labels", DEFAULT_AMOUNT_LABELS
        ),
        amount_position=amount_position,
        name_threshold=name_threshold,
        clear_existing=request.form.get("clear_existing", "").strip() == "1",
    )


def _summary_payload(result: ProcessingResult) -> dict[str, Any]:
    return {
        "billsProcessed": result.bills_processed,
        "billsUpdated": result.bills_updated,
        "rowsUpdated": result.rows_updated,
        "billsReview": result.bills_review,
        "parseFailures": result.parse_failures,
        "noMatch": result.no_match,
        "multiMatch": result.multi_match,
        "rowConflicts": result.row_conflicts,
    }


def _review_rows_payload(result: ProcessingResult) -> list[dict[str, Any]]:
    return [
        {
            "billType": row["bill_type"],
            "billFile": row["bill_file"],
            "extractedCustomer": row["extracted_customer"],
            "extractedAmount": row["extracted_amount"],
            "bestScore": row["best_score"],
            "candidateSalesRows": row["candidate_sales_rows"],
            "reason": row["reason"],
        }
        for row in (asdict(review_row) for review_row in result.review_rows)
    ]


def _frontend_index_response():
    index_path = FRONTEND_DIST / "index.html"
    if index_path.exists():
        return send_file(index_path)
    return (
        "<h1>Frontend build not found.</h1>"
        "<p>Run <code>npm install</code> and <code>npm run build</code> in "
        "<code>frontend/</code> to serve the React app.</p>",
        503,
        {"Content-Type": "text/html; charset=utf-8"},
    )


# ---------------------------------------------------------------------------
# Flask application
# ---------------------------------------------------------------------------

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024 * 1024
_ensure_dirs()


@app.get("/")
def index():  # type: ignore[no-untyped-def]
    return _frontend_index_response()


@app.get("/assets/<path:filename>")
def frontend_assets(filename: str):  # type: ignore[no-untyped-def]
    assets_dir = FRONTEND_DIST / "assets"
    if not assets_dir.exists():
        abort(404)
    return send_from_directory(assets_dir, filename)


@app.get("/<path:path>")
def spa_fallback(path: str):  # type: ignore[no-untyped-def]
    if path.startswith("api/") or path.startswith("download/"):
        abort(404)
    return _frontend_index_response()


def _files_by_either_field_name(primary_field: str, legacy_field: str) -> list[Any]:
    """
    Look up an uploaded file list under either field-name spelling.

    The frontend sends array-style field names (``insurance_files[]``), but
    older/manual multipart submissions may omit the brackets — both must be
    accepted so neither client shape silently loses uploads.
    """
    uploads = request.files.getlist(primary_field)
    if not uploads:
        uploads = request.files.getlist(legacy_field)
    return uploads


def _persist_process_job_uploads(
    job_id: str,
    workbook_upload: Any,
    insurance_uploads: list[Any],
    rto_uploads: list[Any],
) -> tuple[Path, list[Path], list[Path]]:
    """Save the workbook and all bill uploads for one /api/process job to disk."""
    upload_dir = UPLOAD_ROOT / job_id

    workbook_path = _save_uploaded_workbook(
        workbook_upload,
        upload_dir / "workbook",
    )
    insurance_paths = _save_uploaded_files(
        insurance_uploads,
        upload_dir / "insurance",
        ALLOWED_BILL_EXTENSIONS,
    )
    rto_paths = _save_uploaded_files(
        rto_uploads,
        upload_dir / "rto",
        ALLOWED_BILL_EXTENSIONS,
    )
    return workbook_path, insurance_paths, rto_paths


@app.post("/api/process")
def process_files():  # type: ignore[no-untyped-def]
    try:
        config = _parse_processing_config()

        workbook_upload = request.files.get("workbook")
        insurance_uploads = _files_by_either_field_name(
            "insurance_files[]", "insurance_files"
        )
        rto_uploads = _files_by_either_field_name("rto_files[]", "rto_files")

        if not insurance_uploads and not rto_uploads:
            raise ValueError("Upload at least one insurance or RTO bill.")

        job_id = uuid.uuid4().hex
        output_dir = OUTPUT_ROOT / job_id

        workbook_path, insurance_paths, rto_paths = _persist_process_job_uploads(
            job_id, workbook_upload, insurance_uploads, rto_uploads
        )

        workbook_adapter = LocalWorkbookAdapter(workbook_path)
        sheet_data = workbook_adapter.load_sheet_data()

        result, write_plan = run_processing_pipeline(
            header_row=sheet_data.header_row,
            data_rows=sheet_data.data_rows,
            insurance_paths=insurance_paths,
            rto_paths=rto_paths,
            output_dir=output_dir,
            config=config,
            sheet_reference=sheet_data.spreadsheet_url,
            sheet_title=sheet_data.sheet_title,
        )

        workbook_adapter.apply_write_plan(
            sheet_title=sheet_data.sheet_title,
            write_plan=write_plan,
        )

        base_stem = re.sub(r"(?:_updated)+$", "", workbook_path.stem)
        updated_workbook_name = f"{base_stem}{workbook_path.suffix.lower()}"
        workbook_adapter.save_copy(output_dir / updated_workbook_name)
        header_row, rows = workbook_adapter.sheet_preview(sheet_data.sheet_title)

        response_payload = {
            "jobId": job_id,
            "sheetTitle": sheet_data.sheet_title,
            "headerRow": header_row,
            "rows": rows,
            "summary": _summary_payload(result),
            "reviewRows": _review_rows_payload(result),
            "downloadUrl": f"/download/{job_id}/{updated_workbook_name}",
            "reviewCsvUrl": (
                f"/download/{job_id}/{result.review_csv_path.name}"
            ),
            "settings": {
                "customerHeader": FIXED_CUSTOMER_HEADER,
                "insuranceHeader": FIXED_INSURANCE_HEADER,
                "rtoHeader": FIXED_RTO_HEADER,
            },
        }
        return jsonify(response_payload)

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except RuntimeError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Unexpected server error: {exc}"}), 500


@app.post("/api/generate-sales-register")
def generate_sales_register_endpoint():  # type: ignore[no-untyped-def]
    """Accept a raw OEM/DMS invoice export and produce a Vehicle Sales Register."""
    try:
        raw_upload = request.files.get("raw_file")
        if not raw_upload or not raw_upload.filename:
            raise ValueError("Upload a raw invoice Excel file (.xlsx).")

        job_id = uuid.uuid4().hex
        upload_dir = UPLOAD_ROOT / job_id
        output_dir = OUTPUT_ROOT / job_id

        raw_path = _save_uploaded_files(
            [raw_upload],
            target_dir=upload_dir / "raw",
            allowed_extensions=WORKBOOK_EXTENSIONS,
        )
        if not raw_path:
            raise ValueError("Upload a raw invoice Excel file (.xlsx).")

        output_dir.mkdir(parents=True, exist_ok=True)

        result = generate_sales_register(
            raw_path=raw_path[0],
            output_path=output_dir / f"DurgaDarshanSalesList{job_id[:8]}.xlsx",
        )

        final_name = (
            f"DurgaDarshanSalesList_{result.month_year}.xlsx"
            if result.month_year
            else f"DurgaDarshanSalesList_{job_id[:8]}.xlsx"
        )
        final_path = output_dir / final_name
        if final_path != result.output_path:
            result.output_path.rename(final_path)

        output_name = final_path.name

        return jsonify({
            "jobId": job_id,
            "rowsWritten": result.rows_written,
            "monthYear": result.month_year,
            "manualColumns": result.manual_columns,
            "downloadUrl": f"/download/{job_id}/{output_name}",
        })

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Unexpected server error: {exc}"}), 500


@app.post("/api/accessories")
def apply_accessories():  # type: ignore[no-untyped-def]
    """Write one accessories amount per sales row into the working workbook."""
    try:
        workbook_upload = request.files.get("workbook")
        if workbook_upload is None:
            raise ValueError("Upload the working workbook.")

        raw_entries = request.form.get("entries", "")
        try:
            entries = json.loads(raw_entries) if raw_entries else []
        except json.JSONDecodeError as exc:
            raise ValueError("entries must be valid JSON.") from exc
        if not isinstance(entries, list):
            raise ValueError("entries must be a list.")
        if not entries:
            raise ValueError("Enter an accessories amount for at least one model.")

        job_id = uuid.uuid4().hex
        output_dir = OUTPUT_ROOT / job_id
        workbook_path = _save_uploaded_workbook(
            workbook_upload,
            UPLOAD_ROOT / job_id / "workbook",
        )

        workbook_adapter = LocalWorkbookAdapter(workbook_path)
        sheet_data = workbook_adapter.load_sheet_data()
        writes = resolve_accessory_writes(entries, len(sheet_data.data_rows))
        rows_updated = workbook_adapter.write_cells_by_header(
            FIXED_ACCESSORIES_HEADERS, writes
        )

        base_stem = re.sub(r"(?:_updated)+$", "", workbook_path.stem)
        updated_workbook_name = f"{base_stem}{workbook_path.suffix.lower()}"
        workbook_adapter.save_copy(output_dir / updated_workbook_name)
        header_row, rows = workbook_adapter.sheet_preview(sheet_data.sheet_title)

        groups = group_rows_by_model(sheet_data.header_row, sheet_data.data_rows)
        updated_rows = {write.row_index for write in writes}
        models_updated = sum(
            1
            for group in groups
            if updated_rows.intersection(group.row_indexes)
        )

        return jsonify({
            "jobId": job_id,
            "sheetTitle": sheet_data.sheet_title,
            "headerRow": header_row,
            "rows": rows,
            "rowsUpdated": rows_updated,
            "modelsUpdated": models_updated,
            "downloadUrl": f"/download/{job_id}/{updated_workbook_name}",
        })

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Unexpected server error: {exc}"}), 500


@app.post("/api/accessories/price-list")
def match_accessories_price_list():  # type: ignore[no-untyped-def]
    """Read Acc. amounts from a dealer price-list PDF for each register model."""
    try:
        raw_models = request.form.get("models", "")
        try:
            models = json.loads(raw_models) if raw_models else []
        except json.JSONDecodeError as exc:
            raise ValueError("models must be valid JSON.") from exc
        if not isinstance(models, list) or not all(isinstance(m, str) for m in models):
            raise ValueError("models must be a list of model names.")

        saved = _save_uploaded_files(
            [request.files.get("priceList")],
            UPLOAD_ROOT / uuid.uuid4().hex / "price_list",
            {".pdf"},
        )
        if not saved:
            raise ValueError("Upload the price list PDF.")

        rows = extract_price_list_rows(extract_text_from_file(saved[0]))
        if not rows:
            raise ValueError("No model rows with an Acc. column were found in that PDF.")

        return jsonify({
            "matches": [asdict(match_price_list(model, rows)) for model in models],
        })

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Unexpected server error: {exc}"}), 500


@app.post("/api/payments")
def apply_payments():  # type: ignore[no-untyped-def]
    """Write down payment, outstanding and remark per sale into the working workbook."""
    try:
        workbook_upload = request.files.get("workbook")
        if workbook_upload is None:
            raise ValueError("Upload the working workbook.")

        raw_entries = request.form.get("entries", "")
        try:
            entries = json.loads(raw_entries) if raw_entries else []
        except json.JSONDecodeError as exc:
            raise ValueError("entries must be valid JSON.") from exc
        if not isinstance(entries, list):
            raise ValueError("entries must be a list.")
        if not entries:
            raise ValueError("Enter a down payment for at least one sale.")

        job_id = uuid.uuid4().hex
        output_dir = OUTPUT_ROOT / job_id
        workbook_path = _save_uploaded_workbook(
            workbook_upload,
            UPLOAD_ROOT / job_id / "workbook",
        )

        workbook_adapter = LocalWorkbookAdapter(workbook_path)
        sheet_data = workbook_adapter.load_sheet_data()
        writes = resolve_payment_writes(entries, len(sheet_data.data_rows))

        workbook_adapter.write_values_by_header(
            FIXED_DOWN_PAYMENT_HEADERS,
            [(write.row_index, write.down_payment) for write in writes],
        )
        outstanding_writes = [w for w in writes if w.outstanding is not None]
        if outstanding_writes:
            workbook_adapter.write_values_by_header(
                FIXED_OUTSTANDING_HEADERS,
                [(w.row_index, w.outstanding) for w in outstanding_writes],
            )
        remark_writes = [w for w in writes if w.remark]
        if remark_writes:
            workbook_adapter.write_values_by_header(
                FIXED_REMARKS_HEADERS,
                [(w.row_index, w.remark) for w in remark_writes],
            )

        base_stem = re.sub(r"(?:_updated)+$", "", workbook_path.stem)
        updated_workbook_name = f"{base_stem}{workbook_path.suffix.lower()}"
        workbook_adapter.save_copy(output_dir / updated_workbook_name)
        header_row, rows = workbook_adapter.sheet_preview(sheet_data.sheet_title)

        return jsonify({
            "jobId": job_id,
            "sheetTitle": sheet_data.sheet_title,
            "headerRow": header_row,
            "rows": rows,
            "salesUpdated": len(writes),
            "downloadUrl": f"/download/{job_id}/{updated_workbook_name}",
        })

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Unexpected server error: {exc}"}), 500


@app.post("/api/jobs/<job_id>/edit-cell")
def edit_cell(job_id: str):  # type: ignore[no-untyped-def]
    try:
        payload = request.get_json(silent=True) or {}

        workbook_filename = str(payload.get("workbookFileName", "")).strip()
        if not workbook_filename:
            raise ValueError("workbookFileName is required.")

        field = str(payload.get("field", "")).strip()
        if field not in {"insurance", "rto"}:
            raise ValueError("field must be 'insurance' or 'rto'.")

        try:
            row_index = int(payload.get("rowNumber"))
        except (TypeError, ValueError) as exc:
            raise ValueError("rowNumber must be an integer.") from exc

        try:
            value = float(payload.get("value"))
        except (TypeError, ValueError) as exc:
            raise ValueError("value must be numeric.") from exc

        safe_filename = Path(secure_filename(workbook_filename)).name
        workbook_path = OUTPUT_ROOT / job_id / safe_filename
        if not workbook_path.exists():
            abort(404)

        header_name = (
            FIXED_INSURANCE_HEADER if field == "insurance" else FIXED_RTO_HEADER
        )

        workbook_adapter = LocalWorkbookAdapter(workbook_path)
        workbook_adapter.write_cell_by_header(row_index, header_name, value)
        workbook_adapter.save_in_place()
        header_row, rows = workbook_adapter.sheet_preview()

        return jsonify({"headerRow": header_row, "rows": rows})

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except NotFound:
        raise
    except Exception as exc:
        return jsonify({"error": f"Unexpected server error: {exc}"}), 500


@app.get("/download/<job_id>/<filename>")
def download_file(job_id: str, filename: str):  # type: ignore[no-untyped-def]
    safe_filename = Path(filename).name
    target = OUTPUT_ROOT / job_id / safe_filename
    if not target.exists():
        abort(404)
    return send_file(target, as_attachment=True)


@app.get("/api/health")
def healthcheck():  # type: ignore[no-untyped-def]
    return jsonify({"status": "ok"})


if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0").strip() or "0.0.0.0"
    port_raw = os.environ.get("PORT", "5001").strip()
    try:
        port = int(port_raw)
    except ValueError:
        port = 5001
    debug = os.environ.get("FLASK_DEBUG", "1").strip() not in {
        "0", "false", "False"
    }
    app.run(host=host, port=port, debug=debug)
