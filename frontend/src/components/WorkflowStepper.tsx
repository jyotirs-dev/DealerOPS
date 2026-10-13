import { useState } from "react";

import type { StageState, WorkflowTabId, WorkingFile } from "../workflowTypes";
import { WORKING_FILE_ORIGIN_LABELS } from "../workflowTypes";
import {
  AlertIcon,
  CheckIcon,
  ChevronLeftIcon,
  ResetIcon,
  SettingsIcon,
} from "./icons";

const COLLAPSED_STORAGE_KEY = "dealerops.rail.collapsed";

export type StepperStage = {
  id: WorkflowTabId;
  label: string;
  state: StageState;
  statusText: string;
};

type WorkflowStepperProps = {
  stages: StepperStage[];
  activeStage: WorkflowTabId;
  workingFile: WorkingFile | null;
  onSelectStage: (stage: WorkflowTabId) => void;
  onOpenSettings: () => void;
  onStartOver: () => void;
};

function readStoredCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function storeCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(COLLAPSED_STORAGE_KEY, String(collapsed));
  } catch {
    /* storage unavailable — the rail still collapses for this session */
  }
}

function StepMarker({ state, step }: { state: StageState; step: number }) {
  if (state === "completed") {
    return (
      <span className="step-marker completed">
        <CheckIcon />
      </span>
    );
  }
  if (state === "attention") {
    return (
      <span className="step-marker attention">
        <AlertIcon size={13} />
      </span>
    );
  }
  if (state === "working") {
    return (
      <span className="step-marker working">
        <span className="step-pulse" />
      </span>
    );
  }
  return <span className={`step-marker ${state}`}>{step}</span>;
}

export function WorkflowStepper({
  stages,
  activeStage,
  workingFile,
  onSelectStage,
  onOpenSettings,
  onStartOver,
}: WorkflowStepperProps) {
  const [isCollapsed, setIsCollapsed] = useState(readStoredCollapsed);

  function toggleCollapsed() {
    setIsCollapsed((collapsed) => {
      storeCollapsed(!collapsed);
      return !collapsed;
    });
  }

  return (
    <aside
      className={isCollapsed ? "workflow-rail collapsed" : "workflow-rail"}
      aria-label="Workflow overview"
    >
      <div className="rail-top">
        {isCollapsed ? null : (
          <div className="rail-brand">
            <span className="rail-brand-name">DealerOPS</span>
            <span className="rail-brand-sub">Invoice &amp; bill workflow</span>
          </div>
        )}

        <button
          type="button"
          className="rail-collapse-toggle"
          onClick={toggleCollapsed}
          aria-expanded={!isCollapsed}
          title={isCollapsed ? "Expand sidebar" : "Minimise sidebar"}
        >
          <ChevronLeftIcon />
          <span className="visually-hidden">
            {isCollapsed ? "Expand sidebar" : "Minimise sidebar"}
          </span>
        </button>
      </div>

      {isCollapsed ? null : (
        <div className={workingFile ? "rail-file" : "rail-file empty"}>
          <span className="rail-file-label">Working file</span>
          {workingFile ? (
            <>
              <strong className="rail-file-name">{workingFile.fileName}</strong>
              <span className="rail-file-origin">
                {WORKING_FILE_ORIGIN_LABELS[workingFile.origin]}
              </span>
            </>
          ) : (
            <span className="rail-file-origin">
              Generate one in Stage 1, or upload your own to resume mid-workflow.
            </span>
          )}
        </div>
      )}

      <nav className="rail-steps" aria-label="Workflow stages">
        {stages.map((stage, index) => (
          <button
            key={stage.id}
            type="button"
            className={
              activeStage === stage.id ? "rail-step active" : "rail-step"
            }
            aria-current={activeStage === stage.id ? "step" : undefined}
            title={isCollapsed ? `${stage.label} · ${stage.statusText}` : undefined}
            onClick={() => onSelectStage(stage.id)}
          >
            <span className="rail-step-marker-column">
              <StepMarker state={stage.state} step={index + 1} />
              {index < stages.length - 1 ? (
                <span className="rail-step-connector" />
              ) : null}
            </span>
            {isCollapsed ? (
              <span className="visually-hidden">
                {stage.label} · {stage.statusText}
              </span>
            ) : (
              <span className="rail-step-body">
                <span className="rail-step-label">{stage.label}</span>
                <span className={`rail-step-status ${stage.state}`}>
                  {stage.statusText}
                </span>
              </span>
            )}
          </button>
        ))}
      </nav>

      <button
        type="button"
        className="rail-settings"
        onClick={onOpenSettings}
        title={isCollapsed ? "Extraction settings" : undefined}
      >
        <SettingsIcon />
        {isCollapsed ? (
          <span className="visually-hidden">Extraction settings</span>
        ) : (
          "Extraction settings"
        )}
      </button>
      <button
        type="button"
        className="rail-settings rail-start-over"
        onClick={onStartOver}
        title={isCollapsed ? "Start over" : undefined}
      >
        <ResetIcon />
        {isCollapsed ? (
          <span className="visually-hidden">Start over</span>
        ) : (
          "Start over"
        )}
      </button>
    </aside>
  );
}
