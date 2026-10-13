import { useEffect, useState } from "react";

import { readWorkbookPreview } from "./lib/workbook";
import type { WorkbookPreview } from "./lib/workbook";
import { ReviewWorkspace } from "./components/ReviewWorkspace";
import { RunResultPanel } from "./components/RunResultPanel";
import { WorkflowStepper } from "./components/WorkflowStepper";
import type { StepperStage } from "./components/WorkflowStepper";
import {
  ConvertStagePanel,
  EntryStagePanel,
  PriorStageBar,
  StageHeader,
  UpdateStagePanel,
} from "./components/StagePanels";
import { AccessoriesCarousel } from "./components/AccessoriesCarousel";
import { PriceListUpload } from "./components/PriceListUpload";
import { PaymentsForm } from "./components/PaymentsForm";
import { buildModelGroups, resolveEntries } from "./lib/accessories";
import {
  buildSaleRows,
  hasPaymentColumns,
  summarizePayments,
} from "./lib/payments";
import type { PaymentEdits } from "./lib/payments";
import {
  canPersistSession,
  clearSession,
  loadSession,
  saveSession,
} from "./lib/session";
import {
  DEFAULT_SETTINGS,
  ExtractionSettingsDrawer,
} from "./components/ExtractionSettingsDrawer";
import type {
  AccessoriesResponse,
  PriceListMatch,
  PaymentsResponse,
  ProcessResponse,
  ReviewRow,
  SalesRegisterResponse,
  Settings,
  UpdateStageId,
  WorkflowArtifact,
  WorkflowStageId,
  WorkflowTabId,
  WorkingFile,
} from "./workflowTypes";

const STAGE_COPY: Record<
  WorkflowTabId,
  { eyebrow: string; title: string; description: string; railLabel: string }
> = {
  convert: {
    eyebrow: "Stage 1 of 5",
    title: "Convert raw export",
    description:
      "Upload the OEM / DMS raw invoice export and generate the styled Vehicle Sales Register workbook with formulas.",
    railLabel: "Stage 1 · Convert",
  },
  rto: {
    eyebrow: "Stage 2 of 5",
    title: "Update RTO amounts",
    description:
      "Match RTO receipts to sales rows and write the confirmed amounts into the working file. Nothing here changes insurance data.",
    railLabel: "Stage 2 · Update RTO",
  },
  insurance: {
    eyebrow: "Stage 3 of 5",
    title: "Update insurance amounts",
    description:
      "Match insurance bills to sales rows and write the confirmed amounts into the working file. Nothing here changes RTO data.",
    railLabel: "Stage 3 · Update Insurance",
  },
  accessories: {
    eyebrow: "Stage 4 of 5",
    title: "Enter accessories",
    description:
      "Accessories are priced per model, so one amount fills every bike sharing that model name. Skip a model to leave its cells untouched.",
    railLabel: "Stage 4 · Accessories",
  },
  payments: {
    eyebrow: "Stage 5 of 5",
    title: "Record down payments",
    description:
      "Enter what each customer paid up front and what is still outstanding. A remark is required whenever money is outstanding. Leave a sale blank to keep its cells as they are.",
    railLabel: "Stage 5 · Down Payment",
  },
  review: {
    eyebrow: "All outputs",
    title: "Review & export",
    description:
      "The finished workbook, ready to download. Flagged bills are handled in the stage that produced them, so there is nothing left to resolve here.",
    railLabel: "Review & Export",
  },
};

const STAGE_NEXT_TAB: Record<WorkflowStageId, WorkflowTabId> = {
  convert: "rto",
  rto: "insurance",
  insurance: "accessories",
  accessories: "payments",
  payments: "review",
};

const CONTINUE_LABELS: Record<WorkflowStageId, string> = {
  convert: "Continue to Stage 2",
  rto: "Continue to Stage 3",
  insurance: "Continue to Stage 4",
  accessories: "Continue to Stage 5",
  payments: "Continue to review",
};

function previewFromProcessResponse(
  result: ProcessResponse,
  fileName: string,
): WorkbookPreview {
  return {
    fileName,
    sheetTitle: result.sheetTitle,
    headerRow: result.headerRow,
    rows: result.rows,
  };
}

function extractDownloadFileName(url: string, fallbackName: string): string {
  const cleaned = url.split("?")[0] ?? "";
  const parts = cleaned.split("/").filter(Boolean);
  const fileName = parts[parts.length - 1];
  return fileName || fallbackName;
}

async function hydrateDownloadedWorkbook(
  downloadUrl: string,
  fallbackName: string,
  previewFallback: WorkbookPreview | null = null,
): Promise<{ file: File; preview: WorkbookPreview | null; fileName: string }> {
  const workbookResponse = await fetch(downloadUrl);
  if (!workbookResponse.ok) {
    throw new Error("Failed to load generated workbook.");
  }

  const workbookBlob = await workbookResponse.blob();
  const fileName = extractDownloadFileName(downloadUrl, fallbackName);
  const file = new File([workbookBlob], fileName, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

  try {
    const preview = await readWorkbookPreview(file);
    return { file, preview, fileName };
  } catch {
    return { file, preview: previewFallback, fileName };
  }
}

function nextCompletedOrder(artifacts: WorkflowArtifact[]): number {
  return (
    artifacts.reduce(
      (currentMax, artifact) => Math.max(currentMax, artifact.completedOrder),
      0,
    ) + 1
  );
}

function mergeArtifacts(
  artifacts: WorkflowArtifact[],
  artifact: WorkflowArtifact,
  invalidatedStages: WorkflowStageId[] = [],
): WorkflowArtifact[] {
  return [
    ...artifacts.filter(
      (entry) =>
        entry.stage !== artifact.stage
        && !invalidatedStages.includes(entry.stage),
    ),
    artifact,
  ].sort((left, right) => left.completedOrder - right.completedOrder);
}

function describeArtifact(artifact: WorkflowArtifact): string {
  if (artifact.summary) {
    return `${artifact.summary.billsUpdated} values updated · ${artifact.summary.billsReview} flagged for review`;
  }
  if (artifact.stage === "accessories") {
    const rows = artifact.rowsUpdated ?? 0;
    const models = artifact.modelsUpdated ?? 0;
    return `${rows} row${rows === 1 ? "" : "s"} written across ${models} model${models === 1 ? "" : "s"}`;
  }
  if (artifact.stage === "payments") {
    const sales = artifact.salesUpdated ?? 0;
    return `${sales} sale${sales === 1 ? "" : "s"} recorded`;
  }
  return `${artifact.rowsWritten ?? 0} rows written · detected month ${artifact.monthYear || "unknown"}`;
}

/**
 * Everything worth resuming after a reload. Errors and in-flight flags are
 * left out: a request cut off by sleep or navigation is simply re-run.
 */
type SavedSession = {
  activeStage: WorkflowTabId;
  settings: Settings;
  artifacts: WorkflowArtifact[];
  workingFile: WorkingFile | null;
  selectedArtifactId: string | null;
  rawInvoiceFile: File | null;
  rtoFiles: File[];
  insuranceFiles: File[];
  accessoryValues: Record<string, string>;
  accessoryOverrides: Record<number, string>;
  priceListMatches: Record<string, PriceListMatch>;
  paymentEdits: PaymentEdits;
  cashbookVerified: Set<number>;
};

export default function App() {
  const [activeStage, setActiveStage] = useState<WorkflowTabId>("convert");
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<WorkflowArtifact[]>([]);
  const [workingFile, setWorkingFile] = useState<WorkingFile | null>(null);
  const [workingFileError, setWorkingFileError] = useState<string | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(
    null,
  );

  const [rawInvoiceFile, setRawInvoiceFile] = useState<File | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [isGeneratingWorkbook, setIsGeneratingWorkbook] = useState(false);

  const [rtoFiles, setRtoFiles] = useState<File[]>([]);
  const [rtoError, setRtoError] = useState<string | null>(null);
  const [isProcessingRto, setIsProcessingRto] = useState(false);

  const [insuranceFiles, setInsuranceFiles] = useState<File[]>([]);
  const [insuranceError, setInsuranceError] = useState<string | null>(null);
  const [isProcessingInsurance, setIsProcessingInsurance] = useState(false);

  // Typed accessory amounts live here rather than in the carousel so they
  // survive leaving the stage — and a re-run of an earlier stage, which drops
  // the accessories artifact but leaves the numbers ready to re-apply.
  const [accessoryValues, setAccessoryValues] = useState<
    Record<string, string>
  >({});
  const [accessoryOverrides, setAccessoryOverrides] = useState<
    Record<number, string>
  >({});
  const [priceListMatches, setPriceListMatches] = useState<
    Record<string, PriceListMatch>
  >({});
  const [accessoriesError, setAccessoriesError] = useState<string | null>(null);
  const [isApplyingAccessories, setIsApplyingAccessories] = useState(false);

  // Like the accessory amounts, edits live here so they survive leaving the
  // stage. Only touched fields are stored; the rest come from the workbook.
  const [paymentEdits, setPaymentEdits] = useState<PaymentEdits>({});
  const [cashbookVerified, setCashbookVerified] = useState<Set<number>>(new Set());
  const [paymentsError, setPaymentsError] = useState<string | null>(null);
  const [isApplyingPayments, setIsApplyingPayments] = useState(false);

  // Hold the UI until the saved session is back, so an empty first render
  // never overwrites it.
  const [isRestoring, setIsRestoring] = useState(canPersistSession);

  useEffect(() => {
    if (!canPersistSession) {
      return;
    }
    void loadSession<SavedSession>().then((saved) => {
      if (saved) {
        setActiveStage(saved.activeStage);
        setSettings({ ...DEFAULT_SETTINGS, ...saved.settings });
        setArtifacts(saved.artifacts);
        setWorkingFile(saved.workingFile);
        setSelectedArtifactId(saved.selectedArtifactId);
        setRawInvoiceFile(saved.rawInvoiceFile);
        setRtoFiles(saved.rtoFiles);
        setInsuranceFiles(saved.insuranceFiles);
        setAccessoryValues(saved.accessoryValues);
        setAccessoryOverrides(saved.accessoryOverrides);
        setPriceListMatches(saved.priceListMatches);
        setPaymentEdits(saved.paymentEdits);
        setCashbookVerified(saved.cashbookVerified);
      }
      setIsRestoring(false);
    });
  }, []);

  useEffect(() => {
    if (isRestoring) {
      return;
    }
    // A short debounce so a burst of keystrokes is one write, not twenty.
    const timer = window.setTimeout(() => {
      void saveSession<SavedSession>({
        activeStage,
        settings,
        artifacts,
        workingFile,
        selectedArtifactId,
        rawInvoiceFile,
        rtoFiles,
        insuranceFiles,
        accessoryValues,
        accessoryOverrides,
        priceListMatches,
        paymentEdits,
        cashbookVerified,
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    isRestoring,
    activeStage,
    settings,
    artifacts,
    workingFile,
    selectedArtifactId,
    rawInvoiceFile,
    rtoFiles,
    insuranceFiles,
    accessoryValues,
    accessoryOverrides,
    priceListMatches,
    paymentEdits,
    cashbookVerified,
  ]);

  async function handleStartOver() {
    if (!window.confirm("Start over? This clears every stage, uploaded file and typed value.")) {
      return;
    }
    await clearSession();
    window.location.reload();
  }

  const convertArtifact =
    artifacts.find((artifact) => artifact.stage === "convert") ?? null;
  const rtoArtifact =
    artifacts.find((artifact) => artifact.stage === "rto") ?? null;
  const insuranceArtifact =
    artifacts.find((artifact) => artifact.stage === "insurance") ?? null;
  const accessoriesArtifact =
    artifacts.find((artifact) => artifact.stage === "accessories") ?? null;
  const paymentsArtifact =
    artifacts.find((artifact) => artifact.stage === "payments") ?? null;
  const modelGroups = buildModelGroups(workingFile?.preview ?? null);
  const saleRows = buildSaleRows(workingFile?.preview ?? null);

  function handleSettingsChange(
    key: keyof Settings,
    value: string | boolean,
  ) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  async function handleReplaceWorkingFile(file: File | null) {
    if (!file) {
      return;
    }

    setWorkingFileError(null);
    try {
      const preview = await readWorkbookPreview(file);
      setWorkingFile({
        file,
        preview,
        fileName: file.name,
        origin: "upload",
      });
    } catch (error) {
      setWorkingFileError(
        error instanceof Error ? error.message : "Failed to read workbook.",
      );
    }
  }

  async function handleGenerateSalesRegister() {
    if (!rawInvoiceFile || isGeneratingWorkbook) {
      return;
    }

    const formData = new FormData();
    formData.append("raw_file", rawInvoiceFile);

    setIsGeneratingWorkbook(true);
    setConvertError(null);

    try {
      const response = await fetch("/api/generate-sales-register", {
        method: "POST",
        body: formData,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error ?? "Generation failed.");
      }

      const result = payload as SalesRegisterResponse;
      const fallbackFileName = `SalesRegister_${result.monthYear || "generated"}.xlsx`;
      const workbook = await hydrateDownloadedWorkbook(
        result.downloadUrl,
        fallbackFileName,
      );

      const completedOrder = nextCompletedOrder(artifacts);
      const artifact: WorkflowArtifact = {
        id: `convert-${completedOrder}`,
        jobId: result.jobId,
        stage: "convert",
        displayLabel: "Generated workbook",
        workbookDownloadUrl: result.downloadUrl,
        workbookFile: workbook.file,
        workbookPreview: workbook.preview,
        workbookFileName: workbook.fileName,
        sourceWorkbookFileName: rawInvoiceFile.name,
        reviewRows: [],
        monthYear: result.monthYear,
        rowsWritten: result.rowsWritten,
        manualColumns: result.manualColumns,
        completedOrder,
      };

      setArtifacts(
        mergeArtifacts(artifacts, artifact, [
          "rto",
          "insurance",
          "accessories",
          "payments",
        ]),
      );
      setWorkingFile({
        file: workbook.file,
        preview: workbook.preview,
        fileName: workbook.fileName,
        origin: "convert",
        downloadUrl: result.downloadUrl,
      });
      setSelectedArtifactId(artifact.id);
      setWorkingFileError(null);
      setRtoFiles([]);
      setInsuranceFiles([]);
      setRtoError(null);
      setInsuranceError(null);
    } catch (error) {
      setConvertError(
        error instanceof Error ? error.message : "Generation failed.",
      );
    } finally {
      setIsGeneratingWorkbook(false);
    }
  }

  async function handleProcessStage(stageId: UpdateStageId) {
    const isRto = stageId === "rto";
    const receiptFiles = isRto ? rtoFiles : insuranceFiles;
    const setError = isRto ? setRtoError : setInsuranceError;
    const setProcessing = isRto ? setIsProcessingRto : setIsProcessingInsurance;

    if (!workingFile || receiptFiles.length === 0) {
      return;
    }

    const formData = new FormData();
    formData.append("workbook", workingFile.file);
    receiptFiles.forEach((file) =>
      formData.append(isRto ? "rto_files[]" : "insurance_files[]", file),
    );
    formData.append("customer_labels", settings.customerLabels);
    formData.append("amount_labels", settings.amountLabels);
    formData.append("amount_position", settings.amountPosition);
    formData.append("name_threshold", settings.nameThreshold);
    formData.append("clear_existing", settings.clearExisting ? "1" : "0");

    setProcessing(true);
    setError(null);

    try {
      const response = await fetch("/api/process", {
        method: "POST",
        body: formData,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error ?? "Processing failed.");
      }

      const result = {
        ...((payload ?? {}) as Omit<ProcessResponse, "reviewRows">),
        reviewRows: Array.isArray(payload?.reviewRows) ? payload.reviewRows : [],
      } as ProcessResponse;
      const fallbackFileName = extractDownloadFileName(
        result.downloadUrl,
        `${stageId}_updated.xlsx`,
      );
      const workbook = await hydrateDownloadedWorkbook(
        result.downloadUrl,
        fallbackFileName,
        previewFromProcessResponse(result, fallbackFileName),
      );

      const completedOrder = nextCompletedOrder(artifacts);
      const artifact: WorkflowArtifact = {
        id: `${stageId}-${completedOrder}`,
        jobId: result.jobId,
        stage: stageId,
        displayLabel: isRto
          ? "RTO updated workbook"
          : "Insurance updated workbook",
        workbookDownloadUrl: result.downloadUrl,
        workbookFile: workbook.file,
        workbookPreview: workbook.preview,
        workbookFileName: workbook.fileName,
        sourceWorkbookFileName: workingFile.fileName,
        reviewCsvUrl: result.reviewCsvUrl,
        summary: result.summary,
        reviewRows: result.reviewRows,
        completedOrder,
      };

      const invalidatedStages: WorkflowStageId[] = isRto
        ? ["insurance", "accessories", "payments"]
        : ["accessories", "payments"];
      setArtifacts(mergeArtifacts(artifacts, artifact, invalidatedStages));
      setWorkingFile({
        file: workbook.file,
        preview: workbook.preview,
        fileName: workbook.fileName,
        origin: stageId,
        downloadUrl: result.downloadUrl,
      });
      setSelectedArtifactId(artifact.id);

      if (isRto) {
        setRtoFiles([]);
        setInsuranceFiles([]);
        setInsuranceError(null);
      } else {
        setInsuranceFiles([]);
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Processing failed.");
    } finally {
      setProcessing(false);
    }
  }

  async function handleApplyAccessories() {
    if (!workingFile) {
      return;
    }

    const entries = resolveEntries(
      modelGroups,
      accessoryValues,
      accessoryOverrides,
    );
    if (entries.length === 0) {
      return;
    }

    const formData = new FormData();
    formData.append("workbook", workingFile.file);
    formData.append("entries", JSON.stringify(entries));

    setIsApplyingAccessories(true);
    setAccessoriesError(null);

    try {
      const response = await fetch("/api/accessories", {
        method: "POST",
        body: formData,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error ?? "Writing accessories failed.");
      }

      const result = payload as AccessoriesResponse;
      const fallbackFileName = extractDownloadFileName(
        result.downloadUrl,
        "accessories_updated.xlsx",
      );
      const workbook = await hydrateDownloadedWorkbook(
        result.downloadUrl,
        fallbackFileName,
        {
          fileName: fallbackFileName,
          sheetTitle: result.sheetTitle,
          headerRow: result.headerRow,
          rows: result.rows,
        },
      );

      const completedOrder = nextCompletedOrder(artifacts);
      const artifact: WorkflowArtifact = {
        id: `accessories-${completedOrder}`,
        jobId: result.jobId,
        stage: "accessories",
        displayLabel: "Accessories updated workbook",
        workbookDownloadUrl: result.downloadUrl,
        workbookFile: workbook.file,
        workbookPreview: workbook.preview,
        workbookFileName: workbook.fileName,
        sourceWorkbookFileName: workingFile.fileName,
        rowsUpdated: result.rowsUpdated,
        modelsUpdated: result.modelsUpdated,
        completedOrder,
      };

      setArtifacts(mergeArtifacts(artifacts, artifact, ["payments"]));
      setWorkingFile({
        file: workbook.file,
        preview: workbook.preview,
        fileName: workbook.fileName,
        origin: "accessories",
        downloadUrl: result.downloadUrl,
      });
      setSelectedArtifactId(artifact.id);
    } catch (error) {
      setAccessoriesError(
        error instanceof Error ? error.message : "Writing accessories failed.",
      );
    } finally {
      setIsApplyingAccessories(false);
    }
  }

  async function handleApplyPayments() {
    if (!workingFile) {
      return;
    }

    const { entries, errors } = summarizePayments(saleRows, paymentEdits);
    if (entries.length === 0 || errors > 0) {
      return;
    }

    const formData = new FormData();
    formData.append("workbook", workingFile.file);
    formData.append("entries", JSON.stringify(entries));

    setIsApplyingPayments(true);
    setPaymentsError(null);

    try {
      const response = await fetch("/api/payments", {
        method: "POST",
        body: formData,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error ?? "Recording payments failed.");
      }

      const result = payload as PaymentsResponse;
      const fallbackFileName = extractDownloadFileName(
        result.downloadUrl,
        "payments_updated.xlsx",
      );
      const workbook = await hydrateDownloadedWorkbook(
        result.downloadUrl,
        fallbackFileName,
        {
          fileName: fallbackFileName,
          sheetTitle: result.sheetTitle,
          headerRow: result.headerRow,
          rows: result.rows,
        },
      );

      const completedOrder = nextCompletedOrder(artifacts);
      const artifact: WorkflowArtifact = {
        id: `payments-${completedOrder}`,
        jobId: result.jobId,
        stage: "payments",
        displayLabel: "Down payments recorded workbook",
        workbookDownloadUrl: result.downloadUrl,
        workbookFile: workbook.file,
        workbookPreview: workbook.preview,
        workbookFileName: workbook.fileName,
        sourceWorkbookFileName: workingFile.fileName,
        salesUpdated: result.salesUpdated,
        completedOrder,
      };

      setArtifacts(mergeArtifacts(artifacts, artifact));
      setWorkingFile({
        file: workbook.file,
        preview: workbook.preview,
        fileName: workbook.fileName,
        origin: "payments",
        downloadUrl: result.downloadUrl,
      });
      setSelectedArtifactId(artifact.id);
      // The workbook now holds what was typed, so drop the edits and let the
      // form read the written values back as its starting point.
      setPaymentEdits({});
    } catch (error) {
      setPaymentsError(
        error instanceof Error ? error.message : "Recording payments failed.",
      );
    } finally {
      setIsApplyingPayments(false);
    }
  }

  async function handleApplyManualEdit(
    artifactId: string,
    reviewRow: ReviewRow,
    rowNumber: number,
    value: number,
  ) {
    const artifact = artifacts.find((entry) => entry.id === artifactId);
    if (!artifact) {
      return;
    }

    const response = await fetch(
      `/api/jobs/${artifact.jobId}/edit-cell`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workbookFileName: artifact.workbookFileName,
          rowNumber,
          field: reviewRow.billType,
          value,
        }),
      },
    );
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.error ?? "Failed to apply the edit.");
    }

    // Later stages upload the working file, so it has to be re-pulled here or
    // the fix just made would be overwritten by the pre-edit copy.
    const refreshed = await hydrateDownloadedWorkbook(
      `${artifact.workbookDownloadUrl}?edited=${Date.now()}`,
      artifact.workbookFileName,
      {
        fileName: artifact.workbookFileName,
        sheetTitle: artifact.workbookPreview?.sheetTitle ?? "",
        headerRow: payload.headerRow,
        rows: payload.rows,
      },
    );

    setArtifacts((current) =>
      current.map((entry) =>
        entry.id === artifactId
          ? {
              ...entry,
              workbookFile: refreshed.file,
              workbookPreview: refreshed.preview,
              reviewRows: (entry.reviewRows ?? []).filter(
                (row) => row !== reviewRow,
              ),
            }
          : entry,
      ),
    );

    setWorkingFile((current) =>
      current && current.downloadUrl === artifact.workbookDownloadUrl
        ? { ...current, file: refreshed.file, preview: refreshed.preview }
        : current,
    );
  }

  function handleDismissReviewRow(artifactId: string, reviewRow: ReviewRow) {
    setArtifacts((current) =>
      current.map((entry) =>
        entry.id === artifactId
          ? {
              ...entry,
              reviewRows: (entry.reviewRows ?? []).filter(
                (row) => row !== reviewRow,
              ),
              dismissedReviewRows: [
                ...(entry.dismissedReviewRows ?? []),
                reviewRow,
              ],
            }
          : entry,
      ),
    );
  }

  function handleUndoDismiss(artifactId: string) {
    setArtifacts((current) =>
      current.map((entry) => {
        if (entry.id !== artifactId) {
          return entry;
        }
        const dismissed = entry.dismissedReviewRows ?? [];
        const restored = dismissed[dismissed.length - 1];
        if (!restored) {
          return entry;
        }
        return {
          ...entry,
          reviewRows: [...(entry.reviewRows ?? []), restored],
          dismissedReviewRows: dismissed.slice(0, -1),
        };
      }),
    );
  }

  function buildUpdateStage(stageId: UpdateStageId): StepperStage {
    const artifact = stageId === "rto" ? rtoArtifact : insuranceArtifact;
    const isProcessing =
      stageId === "rto" ? isProcessingRto : isProcessingInsurance;
    const receiptFiles = stageId === "rto" ? rtoFiles : insuranceFiles;

    if (isProcessing) {
      return {
        id: stageId,
        label: STAGE_COPY[stageId].railLabel,
        state: "working",
        statusText: "Working…",
      };
    }
    if (artifact) {
      return {
        id: stageId,
        label: STAGE_COPY[stageId].railLabel,
        state: "completed",
        statusText: artifact.reviewRows?.length
          ? `Completed · ${artifact.reviewRows.length} flagged`
          : "Completed",
      };
    }
    if (!workingFile) {
      return {
        id: stageId,
        label: STAGE_COPY[stageId].railLabel,
        state: "attention",
        statusText: "Needs a working file",
      };
    }
    return {
      id: stageId,
      label: STAGE_COPY[stageId].railLabel,
      state: "ready",
      statusText:
        receiptFiles.length > 0
          ? `${receiptFiles.length} file${receiptFiles.length === 1 ? "" : "s"} ready`
          : "Ready for files",
    };
  }

  function buildAccessoriesStage(): StepperStage {
    const filledModels = modelGroups.filter((group) =>
      resolveEntries([group], accessoryValues, accessoryOverrides).length > 0,
    ).length;

    if (isApplyingAccessories) {
      return {
        id: "accessories",
        label: STAGE_COPY.accessories.railLabel,
        state: "working",
        statusText: "Working…",
      };
    }
    if (accessoriesArtifact) {
      return {
        id: "accessories",
        label: STAGE_COPY.accessories.railLabel,
        state: "completed",
        statusText: "Completed",
      };
    }
    if (!workingFile || workingFileError) {
      return {
        id: "accessories",
        label: STAGE_COPY.accessories.railLabel,
        state: "attention",
        statusText: "Needs a working file",
      };
    }
    if (modelGroups.length === 0) {
      return {
        id: "accessories",
        label: STAGE_COPY.accessories.railLabel,
        state: "attention",
        statusText: "No model column",
      };
    }
    return {
      id: "accessories",
      label: STAGE_COPY.accessories.railLabel,
      state: filledModels > 0 ? "ready" : "waiting",
      statusText:
        filledModels > 0
          ? `${filledModels} of ${modelGroups.length} models filled`
          : `${modelGroups.length} models to price`,
    };
  }

  function renderPriorStageBar(artifact: WorkflowArtifact | null) {
    return artifact ? (
      <PriorStageBar
        artifact={artifact}
        detail={describeArtifact(artifact)}
        onOpen={() => setActiveStage(artifact.stage)}
      />
    ) : null;
  }

  function buildPaymentsStage(): StepperStage {
    const label = STAGE_COPY.payments.railLabel;
    const { complete, total } = summarizePayments(saleRows, paymentEdits);

    if (isApplyingPayments) {
      return { id: "payments", label, state: "working", statusText: "Working…" };
    }
    if (paymentsArtifact) {
      return { id: "payments", label, state: "completed", statusText: "Completed" };
    }
    if (!workingFile || workingFileError) {
      return {
        id: "payments",
        label,
        state: "attention",
        statusText: "Needs a working file",
      };
    }
    if (!hasPaymentColumns(workingFile.preview)) {
      return {
        id: "payments",
        label,
        state: "attention",
        statusText: "Missing payment columns",
      };
    }
    return {
      id: "payments",
      label,
      state: complete > 0 ? "ready" : "waiting",
      statusText:
        complete > 0
          ? `${complete} of ${total} sales filled`
          : `${total} sales to record`,
    };
  }

  const stages: StepperStage[] = [
    {
      id: "convert",
      label: STAGE_COPY.convert.railLabel,
      state: isGeneratingWorkbook
        ? "working"
        : convertArtifact
          ? "completed"
          : rawInvoiceFile
            ? "ready"
            : "waiting",
      statusText: isGeneratingWorkbook
        ? "Working…"
        : convertArtifact
          ? "Completed"
          : rawInvoiceFile
            ? "Ready to run"
            : "Not started",
    },
    buildUpdateStage("rto"),
    buildUpdateStage("insurance"),
    buildAccessoriesStage(),
    buildPaymentsStage(),
    {
      id: "review",
      label: STAGE_COPY.review.railLabel,
      state: artifacts.length > 0 ? "completed" : "waiting",
      statusText:
        artifacts.length > 0
          ? `${artifacts.length} output${artifacts.length === 1 ? "" : "s"}`
          : "Awaiting output",
    },
  ];

  function buildReadinessMessage(stageId: UpdateStageId): string {
    const isProcessing =
      stageId === "rto" ? isProcessingRto : isProcessingInsurance;
    const receiptFiles = stageId === "rto" ? rtoFiles : insuranceFiles;
    const noun = stageId === "rto" ? "RTO receipt" : "insurance bill";

    if (isProcessing) {
      return "Processing workbook…";
    }
    if (!workingFile) {
      return `Generate Stage 1 first, or upload a workbook to resume at ${stageId === "rto" ? "RTO" : "insurance"}.`;
    }
    if (workingFileError) {
      return "Clear or replace the invalid workbook before running this stage.";
    }
    if (receiptFiles.length === 0) {
      return `Upload at least one ${noun} to continue.`;
    }

    const rowCount = workingFile.preview?.rows.length;
    return rowCount
      ? `Ready to match ${receiptFiles.length} file${receiptFiles.length === 1 ? "" : "s"} against ${rowCount} sales rows.`
      : `Ready to match ${receiptFiles.length} file${receiptFiles.length === 1 ? "" : "s"}.`;
  }

  function renderUpdateStage(stageId: UpdateStageId) {
    const artifact = stageId === "rto" ? rtoArtifact : insuranceArtifact;
    const priorArtifact =
      stageId === "rto" ? convertArtifact : (rtoArtifact ?? convertArtifact);
    const receiptFiles = stageId === "rto" ? rtoFiles : insuranceFiles;
    const isProcessing =
      stageId === "rto" ? isProcessingRto : isProcessingInsurance;
    const canRun =
      Boolean(workingFile) &&
      !workingFileError &&
      receiptFiles.length > 0 &&
      !isProcessing;

    return (
      <>
        {renderPriorStageBar(priorArtifact)}

        <UpdateStagePanel
          stageId={stageId}
          workingFile={workingFile}
          workingFileError={workingFileError}
          receiptFiles={receiptFiles}
          isProcessing={isProcessing}
          error={stageId === "rto" ? rtoError : insuranceError}
          readinessMessage={buildReadinessMessage(stageId)}
          canRun={canRun}
          onReplaceWorkingFile={(file) => {
            void handleReplaceWorkingFile(file);
          }}
          onReceiptFilesChange={(files) => {
            if (stageId === "rto") {
              setRtoFiles(files);
              setRtoError(null);
            } else {
              setInsuranceFiles(files);
              setInsuranceError(null);
            }
          }}
          onRun={() => {
            void handleProcessStage(stageId);
          }}
        />

        {artifact ? (
          <RunResultPanel
            key={artifact.id}
            artifact={artifact}
            title="Last run result"
            compact
            continueLabel={CONTINUE_LABELS[stageId]}
            onContinue={() => setActiveStage(STAGE_NEXT_TAB[stageId])}
            onApplyManualEdit={handleApplyManualEdit}
            onDismissReviewRow={handleDismissReviewRow}
            onUndoDismiss={handleUndoDismiss}
          />
        ) : null}
      </>
    );
  }

  const copy = STAGE_COPY[activeStage];

  if (isRestoring) {
    return (
      <div className="app-shell">
        <p className="session-restoring">Restoring your last session…</p>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <WorkflowStepper
        stages={stages}
        activeStage={activeStage}
        workingFile={workingFile}
        onSelectStage={setActiveStage}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onStartOver={() => {
          void handleStartOver();
        }}
      />

      <main className="stage-region">
        <StageHeader
          eyebrow={copy.eyebrow}
          title={copy.title}
          description={copy.description}
        />

        {activeStage === "convert" ? (
          <>
            <ConvertStagePanel
              rawFile={rawInvoiceFile}
              isProcessing={isGeneratingWorkbook}
              error={convertError}
              onRawFileChange={(file) => {
                setRawInvoiceFile(file);
                setConvertError(null);
              }}
              onRun={() => {
                void handleGenerateSalesRegister();
              }}
            />
            {convertArtifact ? (
              <RunResultPanel
                key={convertArtifact.id}
                artifact={convertArtifact}
                title="Last run result"
                compact
                continueLabel={CONTINUE_LABELS.convert}
                onContinue={() => setActiveStage(STAGE_NEXT_TAB.convert)}
              />
            ) : null}
          </>
        ) : null}

        {activeStage === "rto" ? renderUpdateStage("rto") : null}
        {activeStage === "insurance" ? renderUpdateStage("insurance") : null}

        {activeStage === "accessories" ? (
          <>
            {renderPriorStageBar(insuranceArtifact ?? rtoArtifact ?? convertArtifact)}

            <EntryStagePanel
              stageId="accessories"
              workingFile={workingFile}
              workingFileError={workingFileError}
              onReplaceWorkingFile={(file) => {
                void handleReplaceWorkingFile(file);
              }}
            >
              <PriceListUpload
                groups={modelGroups}
                onMatched={(matches) => {
                  setPriceListMatches(matches);
                  // Only blank models take the price-list amount; typed ones win.
                  setAccessoryValues((current) => {
                    const next = { ...current };
                    Object.entries(matches).forEach(([key, match]) => {
                      if (match.amount !== null && !(next[key] ?? "").trim()) {
                        next[key] = String(match.amount);
                      }
                    });
                    return next;
                  });
                }}
              />
              <AccessoriesCarousel
                groups={modelGroups}
                priceListMatches={priceListMatches}
                groupValues={accessoryValues}
                overrides={accessoryOverrides}
                isApplying={isApplyingAccessories}
                error={accessoriesError}
                onGroupValueChange={(key, value) => {
                  setAccessoryValues((current) => ({ ...current, [key]: value }));
                  setAccessoriesError(null);
                }}
                onOverrideChange={(rowNumber, value) => {
                  setAccessoryOverrides((current) => ({
                    ...current,
                    [rowNumber]: value,
                  }));
                  setAccessoriesError(null);
                }}
                onApply={() => {
                  void handleApplyAccessories();
                }}
              />
            </EntryStagePanel>

            {accessoriesArtifact ? (
              <RunResultPanel
                key={accessoriesArtifact.id}
                artifact={accessoriesArtifact}
                title="Last run result"
                compact
                continueLabel={CONTINUE_LABELS.accessories}
                onContinue={() => setActiveStage(STAGE_NEXT_TAB.accessories)}
              />
            ) : null}
          </>
        ) : null}

        {activeStage === "payments" ? (
          <>
            {renderPriorStageBar(
              accessoriesArtifact ?? insuranceArtifact ?? rtoArtifact ?? convertArtifact,
            )}

            <EntryStagePanel
              stageId="payments"
              workingFile={workingFile}
              workingFileError={workingFileError}
              onReplaceWorkingFile={(file) => {
                void handleReplaceWorkingFile(file);
              }}
            >
              {hasPaymentColumns(workingFile?.preview ?? null) ? (
                <PaymentsForm
                  sales={saleRows}
                  edits={paymentEdits}
                  cashbookVerified={cashbookVerified}
                  isApplying={isApplyingPayments}
                  error={paymentsError}
                  onFieldChange={(rowNumber, field, value) => {
                    setPaymentEdits((current) => ({
                      ...current,
                      [rowNumber]: { ...current[rowNumber], [field]: value },
                    }));
                    setPaymentsError(null);
                  }}
                  onCashbookChange={(rowNumber, verified) => {
                    setCashbookVerified((current) => {
                      const next = new Set(current);
                      if (verified) {
                        next.add(rowNumber);
                      } else {
                        next.delete(rowNumber);
                      }
                      return next;
                    });
                  }}
                  onApply={() => {
                    void handleApplyPayments();
                  }}
                />
              ) : (
                <p className="empty-grid">
                  Load a workbook with Down Payment, Outstanding and Remarks
                  columns to record payments.
                </p>
              )}
            </EntryStagePanel>

            {paymentsArtifact ? (
              <RunResultPanel
                key={paymentsArtifact.id}
                artifact={paymentsArtifact}
                title="Last run result"
                compact
                continueLabel={CONTINUE_LABELS.payments}
                onContinue={() => setActiveStage(STAGE_NEXT_TAB.payments)}
              />
            ) : null}
          </>
        ) : null}

        {activeStage === "review" ? (
          <ReviewWorkspace
            artifacts={artifacts}
            selectedArtifactId={selectedArtifactId}
            onSelectArtifact={setSelectedArtifactId}
            onOpenStage={setActiveStage}
          />
        ) : null}
      </main>

      <ExtractionSettingsDrawer
        isOpen={isSettingsOpen}
        settings={settings}
        onSettingsChange={handleSettingsChange}
        onReset={() => setSettings(DEFAULT_SETTINGS)}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}
