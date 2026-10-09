"""
DealerOPS
=========
Backend for the dealership sales workbook stages:
  1. Converts a raw invoice export into the Vehicle Sales Register.
  2. Matches RTO and insurance bills (OCR + fuzzy names) to sales rows
     and writes their amounts, with a review CSV for unclear cases.
  3. Writes per-model accessory amounts.
  4. Records down payment, outstanding and remarks per sale.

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
