import type { WorkbookPreview } from "./workbook";

export const MODEL_HEADER = "Model Name";
export const ACCESSORIES_HEADERS = ["Accesories", "Accessories"];

export type ModelGroup = {
  key: string;
  label: string;
  rowNumbers: number[];
  customerNames: string[];
  existingValues: Array<number | null>;
};

export type AccessoryEntry = {
  rowNumber: number;
  value: number;
};

/** Mirrors normalize_model_key in insurance_rto_updater/domain/accessories.py. */
export function normalizeModelKey(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function findColumnIndex(headerRow: string[], names: string[]): number {
  const targets = names.map((name) => normalizeModelKey(name));
  return headerRow.findIndex((header) => targets.includes(normalizeModelKey(header)));
}

function toAmount(cell: unknown): number | null {
  if (cell === null || cell === undefined || cell === "") {
    return null;
  }
  const parsed = Number(String(cell).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Bucket the preview's rows by model name, largest group first, blank models
 * last. Returns an empty list when the workbook has no model column — the
 * caller shows that as a stage-level error rather than an empty carousel.
 */
export function buildModelGroups(
  preview: WorkbookPreview | null,
): ModelGroup[] {
  if (!preview) {
    return [];
  }

  const modelColumn = findColumnIndex(preview.headerRow, [MODEL_HEADER]);
  if (modelColumn === -1) {
    return [];
  }

  const customerColumn = findColumnIndex(preview.headerRow, ["Contact Name"]);
  const accessoriesColumn = findColumnIndex(preview.headerRow, ACCESSORIES_HEADERS);

  const groups = new Map<string, ModelGroup>();
  preview.rows.forEach((row, index) => {
    const label = String(row[modelColumn] ?? "").trim();
    const key = normalizeModelKey(label);

    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        label,
        rowNumbers: [],
        customerNames: [],
        existingValues: [],
      };
      groups.set(key, group);
    }

    group.rowNumbers.push(index + 2);
    group.customerNames.push(
      customerColumn === -1 ? "" : String(row[customerColumn] ?? "").trim(),
    );
    group.existingValues.push(
      accessoriesColumn === -1 ? null : toAmount(row[accessoriesColumn]),
    );
  });

  return [...groups.values()].sort((left, right) => {
    if ((left.key === "") !== (right.key === "")) {
      return left.key === "" ? 1 : -1;
    }
    return right.rowNumbers.length - left.rowNumbers.length;
  });
}

export function hasModelColumn(preview: WorkbookPreview | null): boolean {
  return Boolean(preview) && findColumnIndex(preview!.headerRow, [MODEL_HEADER]) !== -1;
}

/** Parse a typed amount. Blank means "not entered"; junk means invalid. */
export function parseAmount(raw: string): number | null {
  const trimmed = raw.trim().replace(/,/g, "");
  if (trimmed === "") {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return Number.NaN;
  }
  return parsed;
}

/**
 * Flatten typed group amounts and per-row overrides into the payload the API
 * takes. Groups left blank contribute nothing, so skipping a model leaves its
 * cells untouched; an override wins over its group's amount.
 */
export function resolveEntries(
  groups: ModelGroup[],
  groupValues: Record<string, string>,
  overrides: Record<number, string>,
): AccessoryEntry[] {
  const entries = new Map<number, number>();

  groups.forEach((group) => {
    const groupAmount = parseAmount(groupValues[group.key] ?? "");
    group.rowNumbers.forEach((rowNumber) => {
      const override = parseAmount(overrides[rowNumber] ?? "");
      const amount = override !== null ? override : groupAmount;
      if (amount !== null && Number.isFinite(amount)) {
        entries.set(rowNumber, amount);
      }
    });
  });

  return [...entries.entries()]
    .map(([rowNumber, value]) => ({ rowNumber, value }))
    .sort((left, right) => left.rowNumber - right.rowNumber);
}

export function groupTotal(
  group: ModelGroup,
  groupValues: Record<string, string>,
  overrides: Record<number, string>,
): number {
  return resolveEntries([group], groupValues, overrides).reduce(
    (total, entry) => total + entry.value,
    0,
  );
}

export function formatAmount(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}
