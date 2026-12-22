import type { GuestStatusRow, GuestStatusView } from "@openchamber/sdk";
import type { MergeRequest } from "./gitlab.ts";

export type DisplayScope = "current" | "running" | "recent" | "all";

export type StatusProjectInput = {
  project: string;
  mrs: MergeRequest[];
  total: number | null;
  directories?: string[];
};

export type StatusViewInput =
  | { kind: "config"; message: string }
  | { kind: "error"; message: string; tone?: "warning" | "error" }
  | {
      kind: "ok";
      scope?: DisplayScope;
      projects: StatusProjectInput[];
      warnings?: string[];
      checked?: number;
    };

const ROWS_SHOWN = 15;
const MAX_ROWS = 16;
const LABEL_MAX = 60;
const TITLE_MAX = 200;
const NOTE_MAX = 300;
const SUMMARY_MAX = 60;
const TOOLTIP_MAX = 200;

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function note(
  id: string,
  text: string,
  tone: "muted" | "info" | "warning" | "error",
): GuestStatusRow {
  return { kind: "note", id, text: clip(text, NOTE_MAX), tone };
}

function projectHash(project: string): string {
  let hash = 5381;
  for (let i = 0; i < project.length; i += 1)
    hash = ((hash * 33) ^ project.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

function shortProject(project: string): string {
  const parts = project.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? project;
}

function timestampOf(value: string): number {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function mrRow(
  mr: MergeRequest,
  project: string,
  multi: boolean,
): GuestStatusRow {
  const title = clip(mr.title, TITLE_MAX);
  const token = projectHash(project);
  const branch = mr.source_branch ? ` · ${mr.source_branch}` : "";
  const context = multi ? ` · ${shortProject(project)}` : branch;
  const author = mr.author ? `@${mr.author}` : "";
  return {
    kind: "line",
    id: multi ? `mr-${mr.iid}-${token}` : `mr-${mr.iid}`,
    label: clip(`!${mr.iid}${context}`, LABEL_MAX),
    icon: "git-merge-line",
    dot: mr.draft ? "muted" : "success",
    content: {
      kind: "chips",
      chips: [
        {
          id: multi ? `open-${mr.iid}-${token}` : `open-${mr.iid}`,
          label: clip(title, LABEL_MAX),
          tone: mr.draft ? "muted" : "accent",
          url: mr.web_url,
        },
      ],
    },
    ...(mr.draft
      ? { badge: { label: "Draft", tone: "warning" as const } }
      : {}),
    tooltip: clip(
      `${multi ? `${project} — ` : ""}${title} — ${[author, `${mr.source_branch} → ${mr.target_branch}`].filter(Boolean).join(" · ")}`,
      TOOLTIP_MAX,
    ),
  };
}

function emptyText(
  scope: DisplayScope | undefined,
  projectCount: number,
): string {
  if (projectCount === 0) {
    if (scope === "running") return "No GitLab projects with running sessions.";
    if (scope === "recent") return "No GitLab projects with recent sessions.";
    if (scope === "all") return "No GitLab projects registered.";
    return "No open merge requests in this project.";
  }
  if (projectCount === 1 && (!scope || scope === "current")) {
    return "No open merge requests in this project.";
  }
  return "No open merge requests in the selected projects.";
}

/** Build the native Work Status section the app draws from GET /status. */
export function buildStatusView(input: StatusViewInput): GuestStatusView {
  const controls = [
    { kind: "button" as const, id: "refresh", label: "Refresh" },
  ];

  if (input.kind === "config") {
    return { rows: [note("config", input.message, "warning")], controls };
  }
  if (input.kind === "error") {
    return {
      rows: [note("api-error", input.message, input.tone ?? "warning")],
      controls,
    };
  }

  const scope = input.scope ?? "current";
  const multi = input.projects.length > 1;
  const entries = input.projects.flatMap((group) =>
    group.mrs.map((mr) => ({ project: group.project, mr })),
  );
  if (multi) {
    entries.sort(
      (a, b) =>
        timestampOf(b.mr.updated_at) - timestampOf(a.mr.updated_at) ||
        b.mr.iid - a.mr.iid,
    );
  }

  const rows: GuestStatusRow[] = [];
  const shown = entries.slice(0, ROWS_SHOWN);
  for (const entry of shown) rows.push(mrRow(entry.mr, entry.project, multi));

  const count = input.projects.reduce(
    (sum, group) => sum + (group.total ?? group.mrs.length),
    0,
  );
  if (entries.length === 0) {
    rows.push(note("empty", emptyText(scope, input.projects.length), "muted"));
  } else {
    const hidden = count - shown.length;
    if (hidden > 0 && rows.length < MAX_ROWS) {
      rows.push(
        note("more", `+${hidden} more open merge requests in GitLab.`, "muted"),
      );
    }
  }

  for (const [index, warning] of (input.warnings ?? []).entries()) {
    if (rows.length >= MAX_ROWS) break;
    rows.push(note(`warning-${index}`, warning, "warning"));
  }

  const projectCount = input.projects.length;
  const scopeSummary =
    scope === "current"
      ? projectCount > 0
        ? input.projects[0]!.project
        : ""
      : projectCount > 0
        ? `${projectCount} project${projectCount === 1 ? "" : "s"}`
        : `${scope} sessions`;
  const summary = clip(
    `${count} open${scopeSummary ? ` · ${scopeSummary}` : ""}`,
    SUMMARY_MAX,
  );
  return {
    rows: rows.slice(0, MAX_ROWS),
    controls,
    ...(summary ? { summary } : {}),
  };
}

export const statusViewLimits = {
  ROWS_SHOWN,
  MAX_ROWS,
  LABEL_MAX,
  TITLE_MAX,
  NOTE_MAX,
  SUMMARY_MAX,
  TOOLTIP_MAX,
} as const;
