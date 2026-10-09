"""
Insurance + RTO Sales Updater
=============================
A modular pipeline that:
  1. Extracts text from insurance / RTO bill images and PDFs (OCR).
  2. Parses customer names and amounts from the extracted text.
  3. Fuzzy-matches each bill to sales-sheet rows by customer name.
  4. Writes matched amounts back into a local Excel workbook.
  5. Generates a review CSV for ambiguous / failed cases.

Architecture
------------
- **models**         – Pure data-classes shared across all layers.
- **extraction**     – OCR + text extraction (no business logic).
- **domain**         – Pure business rules (matching, assignment, accessories, payments).
- **write_plan**     – Maps headers to columns and builds the SheetWritePlan.
- **workbook**       – openpyxl read / write adapter for the working workbook.
- **pipeline**       – Thin wiring: extract → match → assign → write plan.
- **review_csv**     – Writes review_conflicts.csv.
- **sales_register** – Generates the styled Vehicle Sales Register workbook.
"""
