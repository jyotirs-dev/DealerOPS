import { describe, expect, it } from "vitest";

import {
  buildModelGroups,
  parseAmount,
  resolveEntries,
} from "./accessories";
import type { WorkbookPreview } from "./workbook";

function preview(
  rows: Array<Array<string | number | null>>,
  headerRow = ["Contact Name", "Model Name", "Accesories"],
): WorkbookPreview {
  return {
    fileName: "sales.xlsx",
    sheetTitle: "Vehicle Sales Register",
    headerRow,
    rows,
  };
}

describe("buildModelGroups", () => {
  it("buckets rows whose model name differs only by case or spacing", () => {
    const groups = buildModelGroups(
      preview([
        ["Ramesh", "Splendor Plus", ""],
        ["Suresh", "splendor  plus", ""],
        ["Meena", "Passion Pro", ""],
      ]),
    );

    expect(groups).toHaveLength(2);
    expect(groups[0].label).toBe("Splendor Plus");
    expect(groups[0].rowNumbers).toEqual([2, 3]);
    expect(groups[0].customerNames).toEqual(["Ramesh", "Suresh"]);
    expect(groups[1].rowNumbers).toEqual([4]);
  });

  it("keeps model variants in separate groups", () => {
    const groups = buildModelGroups(
      preview([
        ["Ramesh", "Splendor Plus", ""],
        ["Suresh", "Splendor Plus Xtec", ""],
      ]),
    );
    expect(groups.map((group) => group.label)).toEqual([
      "Splendor Plus",
      "Splendor Plus Xtec",
    ]);
  });

  it("puts blank models last and carries existing amounts", () => {
    const groups = buildModelGroups(
      preview([
        ["Ramesh", "", ""],
        ["Suresh", "Passion Pro", 1500],
      ]),
    );

    expect(groups[0].label).toBe("Passion Pro");
    expect(groups[0].existingValues).toEqual([1500]);
    expect(groups[1].label).toBe("");
    expect(groups[1].rowNumbers).toEqual([2]);
  });

  it("returns nothing when the workbook has no model column", () => {
    expect(
      buildModelGroups(preview([["Ramesh", 1500]], ["Contact Name", "Insurance"])),
    ).toEqual([]);
  });
});

describe("resolveEntries", () => {
  const groups = buildModelGroups(
    preview([
      ["Ramesh", "Splendor Plus", ""],
      ["Suresh", "Splendor Plus", ""],
      ["Meena", "Passion Pro", ""],
    ]),
  );

  it("spreads one group amount across every row of the group", () => {
    expect(resolveEntries(groups, { "splendor plus": "3250" }, {})).toEqual([
      { rowNumber: 2, value: 3250 },
      { rowNumber: 3, value: 3250 },
    ]);
  });

  it("writes nothing for a skipped model", () => {
    expect(resolveEntries(groups, {}, {})).toEqual([]);
  });

  it("lets a per-row override beat its group amount", () => {
    expect(
      resolveEntries(groups, { "splendor plus": "3250" }, { 3: "4100" }),
    ).toEqual([
      { rowNumber: 2, value: 3250 },
      { rowNumber: 3, value: 4100 },
    ]);
  });

  it("keeps a zero override instead of falling back to the group", () => {
    expect(
      resolveEntries(groups, { "splendor plus": "3250" }, { 2: "0" }),
    ).toEqual([
      { rowNumber: 2, value: 0 },
      { rowNumber: 3, value: 3250 },
    ]);
  });

  it("drops invalid amounts rather than posting them", () => {
    expect(resolveEntries(groups, { "splendor plus": "abc" }, {})).toEqual([]);
  });
});

describe("parseAmount", () => {
  it("reads blanks as not entered and rejects junk", () => {
    expect(parseAmount("  ")).toBeNull();
    expect(parseAmount("3,250")).toBe(3250);
    expect(parseAmount("abc")).toBeNaN();
    expect(parseAmount("-5")).toBeNaN();
  });
});
