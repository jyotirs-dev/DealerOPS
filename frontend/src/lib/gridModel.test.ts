import { describe, expect, it } from "vitest";

import { buildSalesRowOptions, salesRowOptionLabel } from "./gridModel";
import type { WorkbookPreview } from "./workbook";

function preview(headerRow: string[], rows: unknown[][]): WorkbookPreview {
  return { headerRow, rows } as unknown as WorkbookPreview;
}

describe("sales row options", () => {
  it("labels each sales row with its invoice date and customer", () => {
    const options = buildSalesRowOptions(
      preview(
        ["Invoice Date", "Contact Name"],
        [
          ["2026-10-03 00:00:00", "Ravi Kumar"],
          ["5 Oct 2026", "Asha Devi"],
        ],
      ),
    );

    expect(options.map(salesRowOptionLabel)).toEqual([
      "3 Oct 2026 — Ravi Kumar",
      "5 Oct 2026 — Asha Devi",
    ]);
    expect(options.map((option) => option.rowNumber)).toEqual([2, 3]);
  });

  it("falls back to the row number when there is no date", () => {
    const withBlankDate = buildSalesRowOptions(
      preview(["Invoice Date", "Contact Name"], [["", "Ravi Kumar"]]),
    );
    const withoutDateColumn = buildSalesRowOptions(
      preview(["Contact Name"], [["Asha Devi"]]),
    );

    expect(withBlankDate.map(salesRowOptionLabel)).toEqual([
      "Row 2 — Ravi Kumar",
    ]);
    expect(withoutDateColumn.map(salesRowOptionLabel)).toEqual([
      "Row 2 — Asha Devi",
    ]);
  });
});
