import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

const { readWorkbookPreviewMock } = vi.hoisted(() => ({
  readWorkbookPreviewMock: vi.fn(),
}));

vi.mock("ag-grid-react", () => ({
  AgGridReact: ({
    rowData,
    columnDefs,
  }: {
    rowData: unknown[];
    columnDefs: unknown[];
  }) => (
    <div data-testid="mock-grid">
      <span>{JSON.stringify(columnDefs)}</span>
      <span>{JSON.stringify(rowData)}</span>
    </div>
  ),
}));

vi.mock("./lib/workbook", () => ({
  FIXED_HEADERS: {
    customer: "Contact Name",
    insurance: "Insurance",
    rto: "(RTO+ Agent fee 500)",
  },
  readWorkbookPreview: readWorkbookPreviewMock,
}));

import App from "./App";

function buildWorkbookFile(name = "sales.xlsx") {
  return new File(["mock workbook"], name, {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

function processResponse(overrides: Record<string, unknown> = {}) {
  return {
    jobId: "job-1",
    sheetTitle: "Vehicle Sales Register",
    headerRow: [
      "Invoice No.",
      "Contact Name",
      "Insurance",
      "(RTO+ Agent fee 500)",
    ],
    rows: [
      ["INV-1", "Ramesh Kumar", "", 3200],
      ["INV-2", "Suresh Sharma", "", ""],
    ],
    summary: {
      billsProcessed: 2,
      billsUpdated: 1,
      rowsUpdated: 1,
      billsReview: 0,
      parseFailures: 0,
      noMatch: 0,
      multiMatch: 0,
      rowConflicts: 0,
    },
    reviewRows: [],
    downloadUrl: "/download/job-1/rto_updated.xlsx",
    reviewCsvUrl: "/download/job-1/review_conflicts.csv",
    ...overrides,
  };
}

/** jsdom's Blob has no .text(), so read uploaded files the long way. */
function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function flaggedRtoRow() {
  return {
    billType: "rto",
    billFile: "rto.pdf",
    extractedCustomer: "Suresh Sharma",
    extractedAmount: "3700",
    bestScore: "",
    candidateSalesRows: "",
    reason: "NO_MATCH",
  };
}

function editCellResponse() {
  return {
    headerRow: [
      "Invoice No.",
      "Contact Name",
      "Insurance",
      "(RTO+ Agent fee 500)",
    ],
    rows: [
      ["INV-1", "Ramesh Kumar", "", 3200],
      ["INV-2", "Suresh Sharma", "", 3700],
    ],
  };
}

/** Uploads a workbook on the RTO stage, which is the resume-mid-workflow path. */
async function startAtRtoStage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /stage 2/i }));
  await user.upload(
    screen.getByLabelText(/upload a workbook/i),
    buildWorkbookFile(),
  );
  await waitFor(() =>
    expect(screen.getByLabelText(/upload rto receipts/i)).toBeInTheDocument(),
  );
}

/** Runs the RTO stage end to end and waits for its result panel. */
async function runRtoStage(user: ReturnType<typeof userEvent.setup>) {
  await startAtRtoStage(user);
  await user.upload(
    screen.getByLabelText(/upload rto receipts/i),
    new File(["rto"], "rto.pdf", { type: "application/pdf" }),
  );
  await user.click(screen.getByRole("button", { name: /update rto amounts/i }));
  await waitFor(() =>
    expect(screen.getByText(/last run result/i)).toBeInTheDocument(),
  );
}

/** Preview shaped like a real register: a model column with a repeated model. */
function registerPreviewWithModels() {
  return {
    fileName: "sales.xlsx",
    sheetTitle: "Vehicle Sales Register",
    headerRow: ["Contact Name", "Model Name", "Accesories"],
    rows: [
      ["Ramesh Kumar", "Splendor Plus", ""],
      ["Suresh Sharma", "splendor  plus", ""],
      ["Meena Sharma", "Passion Pro", ""],
    ],
  };
}

/** Uploads a workbook on the accessories stage and waits for the carousel. */
async function startAtAccessoriesStage(
  user: ReturnType<typeof userEvent.setup>,
) {
  readWorkbookPreviewMock.mockResolvedValue(registerPreviewWithModels());
  await user.click(screen.getByRole("button", { name: /stage 4/i }));
  await user.upload(
    screen.getByLabelText(/upload a workbook/i),
    buildWorkbookFile(),
  );
  await waitFor(() =>
    expect(screen.getByLabelText(/accessories/i)).toBeInTheDocument(),
  );
}

/** Register shaped for Stage 5: the three payment columns, one already filled. */
function registerPreviewWithPayments() {
  return {
    fileName: "sales.xlsx",
    sheetTitle: "Vehicle Sales Register",
    headerRow: ["Contact Name", "Model Name", "Down \nPayment", "Outstanding", "Remarks"],
    rows: [
      ["Ramesh Kumar", "Splendor Plus", "", "", ""],
      ["Suresh Sharma", "Passion Pro", "", "", ""],
    ],
  };
}

/** Uploads a workbook on the payments stage and waits for the form. */
async function startAtPaymentsStage(
  user: ReturnType<typeof userEvent.setup>,
) {
  readWorkbookPreviewMock.mockResolvedValue(registerPreviewWithPayments());
  await user.click(screen.getByRole("button", { name: /stage 5/i }));
  await user.upload(
    screen.getByLabelText(/upload a workbook/i),
    buildWorkbookFile(),
  );
  await waitFor(() =>
    expect(screen.getByLabelText(/down payment, row 2/i)).toBeInTheDocument(),
  );
}

describe("App", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    readWorkbookPreviewMock.mockResolvedValue({
      fileName: "sales.xlsx",
      sheetTitle: "Vehicle Sales Register",
      headerRow: [
        "Invoice No.",
        "Contact Name",
        "Insurance",
        "(RTO+ Agent fee 500)",
      ],
      rows: [
        ["INV-1", "Ramesh Kumar", "", ""],
        ["INV-2", "Suresh Sharma", "", ""],
      ],
    });
  });

  it("opens on stage 1 with every stage visible in the rail", () => {
    render(<App />);

    expect(
      screen.getByRole("heading", { name: /convert raw export/i }),
    ).toBeInTheDocument();

    const rail = screen.getByRole("navigation", { name: /workflow stages/i });
    expect(within(rail).getByText(/stage 1 · convert/i)).toBeInTheDocument();
    expect(within(rail).getByText(/stage 2 · update rto/i)).toBeInTheDocument();
    expect(
      within(rail).getByText(/stage 3 · update insurance/i),
    ).toBeInTheDocument();
    expect(
      within(rail).getByText(/stage 4 · accessories/i),
    ).toBeInTheDocument();
    expect(within(rail).getByText(/review & export/i)).toBeInTheDocument();
    expect(within(rail).getByText(/not started/i)).toBeInTheDocument();
  });

  it("flags update stages that have no working file yet", async () => {
    const user = userEvent.setup();
    render(<App />);

    const rail = screen.getByRole("navigation", { name: /workflow stages/i });
    expect(within(rail).getAllByText(/needs a working file/i)).toHaveLength(4);

    await user.click(screen.getByRole("button", { name: /stage 2/i }));
    expect(
      screen.getByText(/generate stage 1 first, or upload a workbook/i),
    ).toBeInTheDocument();
  });

  it("shows the generated result inline without leaving stage 1", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobId: "job-9",
          rowsWritten: 42,
          monthYear: "Aug 2026",
          manualColumns: ["Payment Mode"],
          downloadUrl: "/download/job-9/SalesRegister_Aug2026.xlsx",
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["generated workbook"]),
      } as Response);

    render(<App />);

    await user.upload(
      screen.getByLabelText(/upload raw invoice export/i),
      buildWorkbookFile("raw-export.xlsx"),
    );
    await user.click(
      screen.getByRole("button", { name: /generate styled workbook/i }),
    );

    await waitFor(() =>
      expect(screen.getByText(/last run result/i)).toBeInTheDocument(),
    );

    // The result renders in place — stage 1 is still the active stage.
    expect(
      screen.getByRole("heading", { name: /convert raw export/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("Aug 2026")).toBeInTheDocument();
    expect(screen.getByText("Payment Mode")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /continue to stage 2/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("SalesRegister_Aug2026.xlsx"),
    ).toBeInTheDocument();
  });

  it("carries the working file into a stage started from an uploaded workbook", async () => {
    const user = userEvent.setup();
    render(<App />);

    await startAtRtoStage(user);

    const rail = screen.getByRole("complementary", {
      name: /workflow overview/i,
    });
    expect(within(rail).getByText("sales.xlsx")).toBeInTheDocument();
    expect(within(rail).getByText(/uploaded manually/i)).toBeInTheDocument();
    expect(
      screen.getByText(/upload at least one rto receipt/i),
    ).toBeInTheDocument();
  });

  it("keeps RTO and insurance uploads separate", async () => {
    const user = userEvent.setup();
    render(<App />);

    await startAtRtoStage(user);
    await user.upload(
      screen.getByLabelText(/upload rto receipts/i),
      new File(["rto"], "rto-one.pdf", { type: "application/pdf" }),
    );
    expect(screen.getByText("rto-one.pdf")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /stage 3/i }));
    await user.upload(
      screen.getByLabelText(/upload insurance bills/i),
      new File(["ins"], "insurance-a.pdf", { type: "application/pdf" }),
    );
    expect(screen.getByText("insurance-a.pdf")).toBeInTheDocument();
    expect(screen.queryByText("rto-one.pdf")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /stage 2/i }));
    expect(screen.getByText("rto-one.pdf")).toBeInTheDocument();
    expect(screen.queryByText("insurance-a.pdf")).not.toBeInTheDocument();
  });

  it("processes a stage and shows the summary and downloads inline", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["updated workbook"]),
      } as Response);

    render(<App />);

    await startAtRtoStage(user);
    await user.upload(
      screen.getByLabelText(/upload rto receipts/i),
      new File(["rto"], "rto.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: /update rto amounts/i }));

    await waitFor(() =>
      expect(screen.getByText(/last run result/i)).toBeInTheDocument(),
    );
    expect(screen.getByText("Bills processed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /workbook/i })).toHaveAttribute(
      "href",
      "/download/job-1/rto_updated.xlsx",
    );
    // Review rows are actionable in-stage now, so the CSV button is redundant.
    expect(
      screen.queryByRole("link", { name: /review csv/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /continue to stage 3/i }),
    ).toBeInTheDocument();
  });

  it("surfaces review rows with a readable reason", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () =>
          processResponse({
            summary: {
              billsProcessed: 1,
              billsUpdated: 0,
              rowsUpdated: 0,
              billsReview: 1,
              parseFailures: 0,
              noMatch: 1,
              multiMatch: 0,
              rowConflicts: 0,
            },
            reviewRows: [
              {
                billType: "rto",
                billFile: "rto-review.pdf",
                extractedCustomer: "Unknown Person",
                extractedAmount: "5400",
                bestScore: "72.10",
                candidateSalesRows: "row=2 score=72.10",
                reason: "NO_MATCH",
              },
            ],
          }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["updated workbook"]),
      } as Response);

    render(<App />);

    await startAtRtoStage(user);
    await user.upload(
      screen.getByLabelText(/upload rto receipts/i),
      new File(["rto"], "rto-review.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: /update rto amounts/i }));

    await waitFor(() =>
      expect(
        screen.getByRole("tab", { name: /needs attention/i }),
      ).toHaveAttribute("aria-selected", "true"),
    );
    expect(screen.getByText("rto-review.pdf")).toBeInTheDocument();
    expect(
      screen.getByText("No matching sales row cleared the configured threshold."),
    ).toBeInTheDocument();
    // The known candidate row is pre-selected so the common fix is one click.
    expect(screen.getByLabelText(/sales row/i)).toHaveValue("2");

    await user.click(screen.getByRole("tab", { name: /worksheet/i }));
    expect(screen.getByTestId("mock-grid")).toHaveTextContent("Ramesh Kumar");
  });

  it("edits extraction settings once for every stage", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(
      screen.getByRole("button", { name: /extraction settings/i }),
    );

    const drawer = screen.getByRole("dialog", { name: /extraction settings/i });
    const customerLabels = within(drawer).getByLabelText(/customer labels/i);
    await user.clear(customerLabels);
    await user.type(customerLabels, "Policy Holder");
    await user.click(within(drawer).getByRole("button", { name: /next line/i }));
    await user.click(within(drawer).getByRole("button", { name: /done/i }));

    expect(
      screen.queryByRole("dialog", { name: /extraction settings/i }),
    ).not.toBeInTheDocument();

    // The same settings are still there from a different stage.
    await user.click(screen.getByRole("button", { name: /stage 3/i }));
    await user.click(
      screen.getByRole("button", { name: /extraction settings/i }),
    );
    const reopened = screen.getByRole("dialog", {
      name: /extraction settings/i,
    });
    expect(within(reopened).getByLabelText(/customer labels/i)).toHaveValue(
      "Policy Holder",
    );
    expect(
      within(reopened).getByRole("button", { name: /next line/i }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("sends the shared settings with a processing request", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["updated workbook"]),
      } as Response);

    render(<App />);

    await user.click(
      screen.getByRole("button", { name: /extraction settings/i }),
    );
    const drawer = screen.getByRole("dialog", { name: /extraction settings/i });
    await user.click(within(drawer).getByRole("button", { name: /next line/i }));
    await user.click(within(drawer).getByRole("button", { name: /done/i }));

    await startAtRtoStage(user);
    await user.upload(
      screen.getByLabelText(/upload rto receipts/i),
      new File(["rto"], "rto.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: /update rto amounts/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = fetchMock.mock.calls[0][1]?.body as FormData;
    expect(body.get("amount_position")).toBe("next_line");
    expect(body.get("clear_existing")).toBe("0");
  });

  it("shows the latest completed output by default in the review stage", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["updated workbook"]),
      } as Response);

    render(<App />);

    await user.click(screen.getByRole("button", { name: /review & export/i }));
    expect(screen.getByText(/no completed stages yet/i)).toBeInTheDocument();

    await startAtRtoStage(user);
    await user.upload(
      screen.getByLabelText(/upload rto receipts/i),
      new File(["rto"], "rto.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: /update rto amounts/i }));
    await waitFor(() =>
      expect(screen.getByText(/last run result/i)).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: /review & export/i }));
    expect(
      screen.getByRole("link", { name: /download workbook/i }),
    ).toHaveAttribute("href", "/download/job-1/rto_updated.xlsx");
    expect(
      screen.getByRole("heading", { name: /rto updated workbook/i }),
    ).toBeInTheDocument();
    // A single completed output shouldn't surface any stage-history clutter.
    expect(
      screen.queryByText(/view earlier stage/i),
    ).not.toBeInTheDocument();
  });

  it("fixes a flagged bill in the stage that produced it", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse({ reviewRows: [flaggedRtoRow()] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["pre-edit workbook"]),
      } as Response);

    render(<App />);
    await runRtoStage(user);

    // The flagged bill is the stage's own business — no navigation to review.
    expect(screen.getByText("rto.pdf")).toBeInTheDocument();

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => editCellResponse(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["post-edit workbook"]),
      } as Response);

    await user.selectOptions(
      screen.getByLabelText(/sales row/i),
      screen.getByRole("option", { name: /row 3 — suresh sharma/i }),
    );
    await user.click(screen.getByRole("button", { name: /^apply$/i }));

    const editCall = await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        (entry) => entry[0] === "/api/jobs/job-1/edit-cell",
      );
      expect(call).toBeDefined();
      return call;
    });
    expect(JSON.parse(editCall?.[1]?.body as string)).toEqual({
      workbookFileName: "rto_updated.xlsx",
      rowNumber: 3,
      field: "rto",
      value: 3700,
    });

    await waitFor(() =>
      expect(screen.getByText(/nothing left to review/i)).toBeInTheDocument(),
    );
    expect(screen.queryByText("rto.pdf")).not.toBeInTheDocument();
  });

  it("deletes a flagged bill and restores it with undo", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse({ reviewRows: [flaggedRtoRow()] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["updated workbook"]),
      } as Response);

    render(<App />);
    await runRtoStage(user);

    await user.click(screen.getByRole("button", { name: /delete/i }));
    expect(screen.queryByText("rto.pdf")).not.toBeInTheDocument();
    expect(screen.getByText(/1 deleted/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /undo/i }));
    expect(screen.getByText("rto.pdf")).toBeInTheDocument();
    expect(screen.queryByText(/1 deleted/i)).not.toBeInTheDocument();
  });

  it("carries a stage fix into the workbook the next stage uploads", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse({ reviewRows: [flaggedRtoRow()] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["pre-edit workbook"]),
      } as Response);

    render(<App />);
    await runRtoStage(user);

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => editCellResponse(),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["post-edit workbook"]),
      } as Response);

    await user.selectOptions(
      screen.getByLabelText(/sales row/i),
      screen.getByRole("option", { name: /row 3 — suresh sharma/i }),
    );
    await user.click(screen.getByRole("button", { name: /^apply$/i }));
    await waitFor(() =>
      expect(screen.getByText(/nothing left to review/i)).toBeInTheDocument(),
    );

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => processResponse({ jobId: "job-2" }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["insurance workbook"]),
      } as Response);

    await user.click(screen.getByRole("button", { name: /continue to stage 3/i }));
    await user.upload(
      screen.getByLabelText(/upload insurance bills/i),
      new File(["insurance"], "insurance.pdf", { type: "application/pdf" }),
    );
    await user.click(
      screen.getByRole("button", { name: /update insurance amounts/i }),
    );

    const insuranceCall = await waitFor(() => {
      const processCalls = fetchMock.mock.calls.filter(
        (entry) => entry[0] === "/api/process",
      );
      expect(processCalls).toHaveLength(2);
      return processCalls[1];
    });
    const uploaded = (insuranceCall?.[1]?.body as FormData).get(
      "workbook",
    ) as File;
    expect(await readFileText(uploaded)).toBe("post-edit workbook");
  });

  it("spreads one accessories amount across every bike of that model", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobId: "job-acc",
          sheetTitle: "Vehicle Sales Register",
          headerRow: ["Contact Name", "Model Name", "Accesories"],
          rows: [
            ["Ramesh Kumar", "Splendor Plus", 3250],
            ["Suresh Sharma", "splendor  plus", 3250],
            ["Meena Sharma", "Passion Pro", ""],
          ],
          rowsUpdated: 2,
          modelsUpdated: 1,
          downloadUrl: "/download/job-acc/sales.xlsx",
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["accessories workbook"]),
      } as Response);

    render(<App />);
    await startAtAccessoriesStage(user);

    // Largest group comes first, so the repeated model is the opening card.
    expect(screen.getByText("Splendor Plus")).toBeInTheDocument();
    expect(screen.getByText(/rows 2, 3/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/accessories/i), "3250");
    expect(screen.getByText(/applies to all 2 bikes/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /write to workbook/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, request] = fetchMock.mock.calls[0];
    const body = (request as RequestInit).body as FormData;
    expect(JSON.parse(String(body.get("entries")))).toEqual([
      { rowNumber: 2, value: 3250 },
      { rowNumber: 3, value: 3250 },
    ]);

    await waitFor(() =>
      expect(screen.getByText(/last run result/i)).toBeInTheDocument(),
    );
    const resultPanel = screen.getByText(/last run result/i).closest("section")!;
    expect(within(resultPanel).getByText(/models priced/i)).toBeInTheDocument();
    expect(within(resultPanel).getByText("2")).toBeInTheDocument();
  });

  it("keeps a skipped model out of the accessories payload", async () => {
    const user = userEvent.setup();
    render(<App />);
    await startAtAccessoriesStage(user);

    expect(
      screen.getByRole("button", { name: /write to workbook/i }),
    ).toBeDisabled();
    expect(screen.getByText(/2 models still blank/i)).toBeInTheDocument();
  });

  it("rejects a non-numeric accessories amount before sending it", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    render(<App />);
    await startAtAccessoriesStage(user);

    await user.type(screen.getByLabelText(/accessories/i), "abc");

    expect(screen.getByRole("alert")).toHaveTextContent(/enter a number/i);
    expect(
      screen.getByRole("button", { name: /write to workbook/i }),
    ).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records down payment, outstanding and a required remark per sale", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          jobId: "job-pay",
          sheetTitle: "Vehicle Sales Register",
          headerRow: ["Contact Name", "Model Name", "Down \nPayment", "Outstanding", "Remarks"],
          rows: [
            ["Ramesh Kumar", "Splendor Plus", 60000, 24500, "Cheque on the 15th"],
            ["Suresh Sharma", "Passion Pro", 80000, "", ""],
          ],
          salesUpdated: 2,
          downloadUrl: "/download/job-pay/sales.xlsx",
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(["payments workbook"]),
      } as Response);

    render(<App />);
    await startAtPaymentsStage(user);

    const write = screen.getByRole("button", { name: /write to workbook/i });
    expect(write).toBeDisabled();

    await user.type(screen.getByLabelText(/down payment, row 2/i), "60000");
    await user.type(screen.getByLabelText(/outstanding, row 2/i), "24500");

    // Outstanding money reveals a required remark and blocks writing until set.
    expect(screen.getByLabelText(/remark, row 2/i)).toBeInTheDocument();
    expect(screen.getByText(/required while money is outstanding/i)).toBeInTheDocument();
    expect(write).toBeDisabled();

    await user.type(screen.getByLabelText(/remark, row 2/i), "Cheque on the 15th");
    await user.type(screen.getByLabelText(/down payment, row 3/i), "80000");
    expect(screen.queryByLabelText(/remark, row 3/i)).not.toBeInTheDocument();
    expect(write).toBeEnabled();

    await user.click(write);

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/payments");
    const body = (request as RequestInit).body as FormData;
    expect(JSON.parse(String(body.get("entries")))).toEqual([
      { rowNumber: 2, downPayment: 60000, outstanding: 24500, remark: "Cheque on the 15th" },
      { rowNumber: 3, downPayment: 80000 },
    ]);

    await waitFor(() =>
      expect(screen.getByText(/last run result/i)).toBeInTheDocument(),
    );
    const resultPanel = screen.getByText(/last run result/i).closest("section")!;
    expect(within(resultPanel).getByText(/sales recorded/i)).toBeInTheDocument();
  });

  it("skips blank sales and filters the form to incomplete ones", async () => {
    const user = userEvent.setup();
    render(<App />);
    await startAtPaymentsStage(user);

    await user.type(screen.getByLabelText(/down payment, row 2/i), "1000");
    expect(screen.getByText(/1 sale still blank/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^incomplete$/i }));
    expect(screen.queryByLabelText(/down payment, row 2/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/down payment, row 3/i)).toBeInTheDocument();
  });

  it("rejects a non-numeric down payment before sending it", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    render(<App />);
    await startAtPaymentsStage(user);

    await user.type(screen.getByLabelText(/down payment, row 2/i), "abc");

    expect(screen.getByText(/enter a valid amount/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /write to workbook/i }),
    ).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renders API errors", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Processing failed on the server." }),
    } as Response);

    render(<App />);

    await startAtRtoStage(user);
    await user.upload(
      screen.getByLabelText(/upload rto receipts/i),
      new File(["rto"], "rto.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: /update rto amounts/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Processing failed on the server.",
      ),
    );
  });

  it("reports a workbook that cannot be read", async () => {
    const user = userEvent.setup();
    readWorkbookPreviewMock.mockRejectedValue(
      new Error("Workbook must contain a worksheet with headers."),
    );
    render(<App />);

    await user.click(screen.getByRole("button", { name: /stage 2/i }));
    await user.upload(
      screen.getByLabelText(/upload a workbook/i),
      buildWorkbookFile("broken.xlsx"),
    );

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Workbook must contain a worksheet with headers.",
      ),
    );
  });
});
