import type { WorkbookPreview } from "./lib/workbook";

export type WorkflowStageId =
  | "convert"
  | "rto"
  | "insurance"
  | "accessories"
  | "payments";
export type WorkflowTabId = WorkflowStageId | "review";
export type UpdateStageId = "rto" | "insurance";
export type PreviewMode = "worksheet" | "review";

export type StageState =
  | "waiting"
  | "ready"
  | "working"
  | "completed"
  | "attention";

export type Settings = {
  customerLabels: string;
  amountLabels: string;
  amountPosition: "same_line" | "next_line";
  nameThreshold: string;
  clearExisting: boolean;
};

export type ProcessSummary = {
  billsProcessed: number;
  billsUpdated: number;
  rowsUpdated: number;
  billsReview: number;
  parseFailures: number;
  noMatch: number;
  multiMatch: number;
  rowConflicts: number;
};

export type ReviewRow = {
  billType: string;
  billFile: string;
  extractedCustomer: string;
  extractedAmount: string;
  bestScore: string;
  candidateSalesRows: string;
  reason: string;
};

export type ProcessResponse = {
  jobId: string;
  sheetTitle: string;
  headerRow: string[];
  rows: Array<Array<string | number | boolean | null>>;
  summary: ProcessSummary;
  reviewRows: ReviewRow[];
  downloadUrl: string;
  reviewCsvUrl: string;
};

export type AccessoriesResponse = {
  jobId: string;
  sheetTitle: string;
  headerRow: string[];
  rows: Array<Array<string | number | boolean | null>>;
  rowsUpdated: number;
  modelsUpdated: number;
  downloadUrl: string;
};

/** Mirrors PriceListMatch in dealerops/models.py. */
export type PriceListMatch = {
  amount: number | null;
  source: string | null;
  options: Array<{ model: string; accessories: number }>;
};

export type PaymentsResponse = {
  jobId: string;
  sheetTitle: string;
  headerRow: string[];
  rows: Array<Array<string | number | boolean | null>>;
  salesUpdated: number;
  downloadUrl: string;
};

export type SalesRegisterResponse = {
  jobId: string;
  rowsWritten: number;
  monthYear: string;
  manualColumns: string[];
  downloadUrl: string;
};

export type WorkflowArtifact = {
  id: string;
  jobId: string;
  stage: WorkflowStageId;
  displayLabel: string;
  workbookDownloadUrl: string;
  workbookFile: File;
  workbookPreview: WorkbookPreview | null;
  workbookFileName: string;
  sourceWorkbookFileName: string;
  reviewCsvUrl?: string;
  summary?: ProcessSummary;
  reviewRows?: ReviewRow[];
  dismissedReviewRows?: ReviewRow[];
  monthYear?: string;
  rowsWritten?: number;
  rowsUpdated?: number;
  modelsUpdated?: number;
  salesUpdated?: number;
  manualColumns?: string[];
  completedOrder: number;
};

export type WorkingFileOrigin = WorkflowStageId | "upload";

export type WorkingFile = {
  file: File;
  preview: WorkbookPreview | null;
  fileName: string;
  origin: WorkingFileOrigin;
  downloadUrl?: string;
};

export const WORKING_FILE_ORIGIN_LABELS: Record<WorkingFileOrigin, string> = {
  convert: "Carried forward from Stage 1",
  rto: "Carried forward from Stage 2",
  insurance: "Carried forward from Stage 3",
  accessories: "Carried forward from Stage 4",
  payments: "Carried forward from Stage 5",
  upload: "Uploaded manually",
};
