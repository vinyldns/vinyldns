/*
 * Copyright 2018 Comcast Cable Communications Management, LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import React, {
  useState,
  useMemo,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { useParams, Link, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { dnsChangeService } from "../services/dnsChangeService";
import { LoadingSpinner } from "../components/common/LoadingSpinner";
import { CancelDnsChangeModal } from "../components/modals/CancelDnsChangeModal";
import { formatDateTime } from "../utils/dateUtils";
import { copyToClipboard } from "../utils/dateUtils";
import { useDnsChanges } from "../hooks/useDnsChanges";
import { useProfile } from "../contexts/ProfileContext";
import { useBreadcrumbs } from "../contexts/BreadcrumbContext";
import { Pagination } from "../components/common/Pagination";
import type { SingleChange, ValidationError } from "../types/dnsChange";
import { SortArrow } from "../components/zones/ZonesTable";

type SortCol =
  "changeType" | "inputName" | "recordName" | "zoneName" | "type" | "status";

const sortableThStyle: React.CSSProperties = {
  position: "sticky",
  top: 0,
  zIndex: 2,
  cursor: "pointer",
  userSelect: "none",
  whiteSpace: "nowrap",
};

/**
 * Maps a batch change status string from the API to the corresponding VDS
 * badge modifier class. Used wherever the batch-level status is displayed.
 */
export function batchStatusClass(status: string): string {
  switch (status) {
    case "Complete":
      return "vds-status-badge--success";
    case "Failed":
      return "vds-status-badge--danger";
    case "PartialFailure":
      return "vds-status-badge--warning";
    case "PendingProcessing":
      return "vds-status-badge--info";
    case "PendingReview":
      return "vds-status-badge--warning";
    case "Rejected":
      return "vds-status-badge--danger";
    case "Scheduled":
      return "vds-status-badge--info";
    case "Cancelled":
      return "vds-status-badge--secondary";
    default:
      return "vds-status-badge--secondary";
  }
}

/** Returns a display-friendly label for batch statuses whose API values are not human-readable. */
export function batchStatusLabel(status: string): string {
  const map: Record<string, string> = {
    PartialFailure: "Partial Failure",
    PendingProcessing: "Pending Processing",
    PendingReview: "Pending Review",
  };
  return map[status] ?? status;
}

/**
 * Maps the batch approval workflow status to a VDS badge modifier class.
 * Approval status is separate from the overall batch execution status and
 * only applies to changes that require manual review.
 */
export function approvalStatusClass(status: string): string {
  switch (status) {
    case "PendingReview":
      return "vds-status-badge--warning";
    case "ManuallyApproved":
      return "vds-status-badge--success";
    case "ManuallyRejected":
      return "vds-status-badge--danger";
    case "Cancelled":
      return "vds-status-badge--secondary";
    default:
      return "vds-status-badge--secondary";
  }
}

/** Converts approval status API values to human-readable labels. */
export function approvalStatusLabel(status: string): string {
  const map: Record<string, string> = {
    PendingReview: "Pending Review",
    ManuallyApproved: "Approved",
    ManuallyRejected: "Rejected",
  };
  return map[status] ?? status;
}

/**
 * Maps the per-row SingleChange status to a VDS badge modifier class.
 * Each row in a batch tracks its own processing status independently.
 */
function changeStatusClass(status: string): string {
  switch (status) {
    case "Complete":
      return "vds-status-badge--success";
    case "Pending":
      return "vds-status-badge--info";
    case "NeedsReview":
      return "vds-status-badge--warning";
    case "Failed":
      return "vds-status-badge--danger";
    case "Rejected":
      return "vds-status-badge--danger";
    case "Cancelled":
      return "vds-status-badge--secondary";
    default:
      return "vds-status-badge--secondary";
  }
}

/** Returns display labels for per-change statuses that differ from their API representation. */
function changeStatusLabel(status: string): string {
  const map: Record<string, string> = { NeedsReview: "Needs Review" };
  return map[status] ?? status;
}

/**
 * Renders the record data portion of a SingleChange in a type-aware format.
 * Each DNS record type carries different fields, so the cell switches on
 * `change.type` to display the relevant values. Multi-field types (MX, SRV,
 * NAPTR) render as a compact list; scalar types render as a monospace span.
 */
/** Returns a plain-text summary of a SingleChange's record data for the hover tooltip. */
export function singleChangeRecordText(change: SingleChange): string {
  const rec = change.record ?? {};
  switch (change.type) {
    case "A":
    case "AAAA":
    case "A+PTR":
    case "AAAA+PTR":
      return String(rec.address ?? "—");
    case "CNAME":
      return String(rec.cname ?? "—");
    case "PTR":
      return String(rec.ptrdname ?? "—");
    case "TXT":
    case "SPF":
      return String(rec.text ?? "—");
    case "NS":
      return String(rec.nsdname ?? "—");
    case "MX":
      return `Preference: ${String(rec.preference ?? "")}  ·  Exchange: ${String(rec.exchange ?? "")}`;
    case "NAPTR":
      return [
        `Order: ${String(rec.order ?? "")}`,
        `Preference: ${String(rec.preference ?? "")}`,
        `Flags: ${String(rec.flags ?? "")}`,
        `Service: ${String(rec.service ?? "")}`,
        `Regexp: ${String(rec.regexp ?? "")}`,
        `Replacement: ${String(rec.replacement ?? "")}`,
      ].join("  ·  ");
    case "SRV":
      return `Priority: ${String(rec.priority ?? "")}  ·  Weight: ${String(rec.weight ?? "")}  ·  Port: ${String(rec.port ?? "")}  ·  Target: ${String(rec.target ?? "")}`;
    default:
      return "—";
  }
}

function RecordDataCell({ change }: { change: SingleChange }) {
  const rec = change.record ?? {};

  let content: React.ReactNode;
  switch (change.type) {
    case "A":
    case "AAAA":
    case "A+PTR":
    case "AAAA+PTR":
      content = (
        <span className="vds-table-secondary small">
          {String(rec.address ?? "—")}
        </span>
      );
      break;
    case "CNAME":
      content = (
        <span className="vds-table-secondary small">
          {String(rec.cname ?? "—")}
        </span>
      );
      break;
    case "PTR":
      content = (
        <span className="vds-table-secondary small">
          {String(rec.ptrdname ?? "—")}
        </span>
      );
      break;
    case "TXT":
    case "SPF":
      content = (
        <span className="vds-table-secondary small">
          {String(rec.text ?? "—")}
        </span>
      );
      break;
    case "MX":
      content = (
        <ul className="mb-0 ps-3 small">
          <li>Preference: {String(rec.preference ?? "")}</li>
          <li>Exchange: {String(rec.exchange ?? "")}</li>
        </ul>
      );
      break;
    case "NS":
      content = (
        <span className="vds-table-secondary small">
          {String(rec.nsdname ?? "—")}
        </span>
      );
      break;
    case "NAPTR":
      content = (
        <ul className="mb-0 ps-3 small">
          <li>Order: {String(rec.order ?? "")}</li>
          <li>Preference: {String(rec.preference ?? "")}</li>
          <li>Flags: {String(rec.flags ?? "")}</li>
          <li>Service: {String(rec.service ?? "")}</li>
          <li>Regexp: {String(rec.regexp ?? "")}</li>
          <li>Replacement: {String(rec.replacement ?? "")}</li>
        </ul>
      );
      break;
    case "SRV":
      content = (
        <ul className="mb-0 ps-3 small">
          <li>Priority: {String(rec.priority ?? "")}</li>
          <li>Weight: {String(rec.weight ?? "")}</li>
          <li>Port: {String(rec.port ?? "")}</li>
          <li>Target: {String(rec.target ?? "")}</li>
        </ul>
      );
      break;
    default:
      content = <span className="small vds-table-secondary">{"\u2014"}</span>;
  }

  return (
    <div style={{ wordBreak: "break-all", overflowWrap: "break-word" }}>
      {content}
    </div>
  );
}

/** Builds the display text and error flag for the Additional Info cell.
 * Extracted so it can be reused outside the component (e.g. for column-width
 * estimation in the parent). */
function buildAdditionalInfoText(
  change: SingleChange,
  batchApprovalStatus?: string,
): { text: string; isError: boolean } {
  const errors: string[] = [];
  if (
    batchApprovalStatus !== "AutoApproved" &&
    change.status !== "Rejected" &&
    change.status !== "Cancelled"
  ) {
    if (change.validationErrors && change.validationErrors.length > 0) {
      change.validationErrors.forEach((e) => {
        const errObj = e as ValidationError;
        errors.push(errObj.message ? errObj.message : String(e));
      });
    }
    if (change.systemMessage) errors.push(change.systemMessage);
  }

  if (
    batchApprovalStatus === "AutoApproved" &&
    change.status === "Complete" &&
    !change.systemMessage
  )
    return { text: "No further action is required.", isError: false };

  if (
    batchApprovalStatus === "AutoApproved" &&
    change.status === "Complete" &&
    change.systemMessage
  )
    return { text: `\u2139\ufe0f ${change.systemMessage}`, isError: false };

  if (change.systemMessage && change.status === "Failed")
    return { text: change.systemMessage, isError: true };

  if (errors.length > 0) return { text: errors.join("; "), isError: true };

  return { text: "\u2014", isError: false };
}

/**
 * Renders validation errors, system messages, or informational text for a
 * single change row.
 */
function AdditionalInfoCell({
  change,
  batchApprovalStatus,
}: {
  change: SingleChange;
  batchApprovalStatus?: string;
}) {
  // ── Build the display text ───────────────────────────────────────────────
  const errors: string[] = [];
  if (
    batchApprovalStatus !== "AutoApproved" &&
    change.status !== "Rejected" &&
    change.status !== "Cancelled"
  ) {
    if (change.validationErrors && change.validationErrors.length > 0) {
      change.validationErrors.forEach((e) => {
        const errObj = e as ValidationError;
        errors.push(errObj.message ? errObj.message : String(e));
      });
    }
    if (change.systemMessage) {
      errors.push(change.systemMessage);
    }
  }

  let text = "\u2014";
  let isError = false;

  if (
    batchApprovalStatus === "AutoApproved" &&
    change.status === "Complete" &&
    !change.systemMessage
  ) {
    text = "No further action is required.";
  } else if (
    batchApprovalStatus === "AutoApproved" &&
    change.status === "Complete" &&
    change.systemMessage
  ) {
    text = `\u2139\ufe0f ${change.systemMessage}`;
  } else if (change.systemMessage && change.status === "Failed") {
    text = change.systemMessage;
    isError = true;
  } else if (errors.length > 0) {
    text = errors.join("; ");
    isError = true;
  }

  return (
    <span
      className={`small ${isError ? "text-danger" : "vds-table-secondary"}`}
      style={{ wordBreak: "break-word", overflowWrap: "break-word" }}
    >
      {text}
    </span>
  );
}

/**
 * Colored text (not a badge) indicating whether a row is an Add, Update, or
 * Delete operation. Semantic color lets operators scan the table at a glance.
 */
function ChangeTypeBadge({ changeType }: { changeType: string }) {
  let mod = "vds-status-text--secondary";
  if (changeType === "Add") mod = "vds-status-text--success";
  else if (changeType === "DeleteRecordSet") mod = "vds-status-text--danger";
  else if (changeType === "UpdateRecord") mod = "vds-status-text--info";
  return <span className={`vds-status-text ${mod}`}>{changeType}</span>;
}

const REVIEW_SHORTCUT_MIN_ROWS = 10;
/**
 * Detail view for a single batch DNS change identified by the `id` URL param.
 * The page covers four responsibilities:
 *  1. Fetching and displaying the full batch metadata and per-row change list.
 *  2. Inline row filtering so operators can quickly locate specific changes.
 *  3. Review actions (approve/reject) gated to super/support users, with a
 *     two-step confirm flow to prevent accidental submissions.
 *  4. Cancellation initiated by the original submitter while the batch is
 *     still in PendingReview state.
 */
export function DnsChangeDetailPage() {
  const { id = "" } = useParams<{ id: string }>();
  const location = useLocation();
  const fromTab = (
    location.state as { fromTab?: "my" | "all"; paging?: unknown } | null
  )?.fromTab;
  const fromPaging = (
    location.state as { fromTab?: "my" | "all"; paging?: unknown } | null
  )?.paging;
  const backState =
    fromTab || fromPaging ? { tab: fromTab, paging: fromPaging } : undefined;
  const { profile } = useProfile();
  const { approveBatchChange, rejectBatchChange, cancelBatchChange } =
    useDnsChanges();
  const { setCrumbs } = useBreadcrumbs();

  // Review actions are restricted to super-admins and support users.
  const canReview = Boolean(profile?.isSuper || profile?.isSupport);
  // Compare user IDs (UUIDs) for reliable ownership checks.
  const currentUserId = profile?.id ?? "";

  // Breadcrumb trail updates whenever the batch ID changes; cleaned up on unmount.
  useEffect(() => {
    setCrumbs([
      {
        label: "DNS Changes",
        to: "/dnschanges",
        state: backState,
      },
      { label: "Detail" },
    ]);
    return () => setCrumbs(null);
  }, [id, fromTab, fromPaging, setCrumbs]);

  // Single search box that filters changes across all visible columns. Empty
  // string means "show all rows" and is also the trigger that CSV export uses
  // to decide whether to export every row or only the visible (filtered) ones.
  const [searchQuery, setSearchQuery] = useState("");
  const [reviewComment, setReviewComment] = useState("");
  const [reviewType, setReviewType] = useState<"approve" | "reject" | null>(
    null,
  );
  const [showCancelModal, setShowCancelModal] = useState(false);
  // Anchor for the review panel so reviewers can jump straight to Approve/Reject
  // without scrolling past the full changes table.
  const reviewPanelRef = useRef<HTMLDivElement>(null);
  // Shows a brief "Copied!" confirmation on the Batch ID copy button.
  const [idCopied, setIdCopied] = useState(false);
  const [pageSize, setPageSize] = useState(100);
  const [pageNum, setPageNum] = useState(1);
  const [sortState, setSortState] = useState<{
    col: SortCol;
    dir: "asc" | "desc";
  } | null>(null);
  const toggleSort = (col: SortCol) => {
    setSortState((prev) =>
      prev?.col === col
        ? { col, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { col, dir: "asc" },
    );
    setPageNum(1);
  };
  const sortDir = (col: SortCol) =>
    sortState?.col === col ? sortState.dir : null;

  const handleCopyId = () => {
    if (!change) return;
    void copyToClipboard(change.id).then((ok) => {
      setIdCopied(true);
      setTimeout(() => setIdCopied(false), 2000);
    });
  };

  const {
    data: change,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["dnschange", id],
    queryFn: async () => {
      const res = await dnsChangeService.getBatchChange(id);
      return res.data;
    },
    refetchOnWindowFocus: false, // don't refetch when switching tabs
    enabled: Boolean(id),
  });

  // Two-phase confirm: the first click sets reviewType to "approve", revealing
  // a confirm button; the second click triggers the mutation. This prevents
  // accidental approvals from a single misclick.
  const handleApprove = useCallback(() => {
    if (!change) return;
    if (reviewType === "approve") {
      approveBatchChange(
        { id: change.id, comment: reviewComment || undefined },
        {
          onSuccess: () => {
            void refetch();
            setReviewType(null);
            setReviewComment("");
          },
        },
      );
    } else {
      setReviewType("approve");
    }
  }, [reviewType, change, reviewComment, approveBatchChange, refetch]);

  // Same two-phase pattern as handleApprove — guards against accidental rejection.
  // A comment is required to reject, so the mutation is blocked until one is entered.
  const handleReject = useCallback(() => {
    if (!change) return;
    if (reviewType === "reject") {
      if (!reviewComment.trim()) return;
      rejectBatchChange(
        { id: change.id, comment: reviewComment || undefined },
        {
          onSuccess: () => {
            void refetch();
            setReviewType(null);
            setReviewComment("");
          },
        },
      );
    } else {
      setReviewType("reject");
    }
  }, [reviewType, change, reviewComment, rejectBatchChange, refetch]);

  const handleCancelReview = useCallback(() => {
    setReviewType(null);
    setReviewComment("");
  }, []);

  const handleCancelChange = useCallback(() => {
    if (!change) return;
    cancelBatchChange(change.id, {
      onSuccess: () => {
        setShowCancelModal(false);
        void refetch();
      },
    });
  }, [change, cancelBatchChange, refetch]);

  // Single global search across every visible column — case-insensitive
  // substring match against any field shown in the row.
  const filteredChanges = useMemo(() => {
    const all = change?.changes ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter((c) => {
      const recStr = Object.values(c.record ?? {})
        .map(String)
        .join(" ");
      const errStr = (c.validationErrors ?? [])
        .map((e) =>
          e && typeof e === "object" && "message" in (e as object)
            ? String((e as { message: unknown }).message)
            : String(e),
        )
        .join(" ");
      const haystack = [
        c.changeType,
        c.inputName,
        c.recordName,
        c.zoneName,
        c.type,
        recStr,
        c.ttl != null ? String(c.ttl) : "",
        c.status,
        c.systemMessage,
        errStr,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [searchQuery, change]);

  // Sorting is applied after filtering and before pagination.
  const sortedChanges = useMemo(() => {
    if (!sortState) return filteredChanges;
    const dir = sortState.dir === "asc" ? 1 : -1;
    return [...filteredChanges].sort(
      (a, b) =>
        dir * (a[sortState.col] ?? "").localeCompare(b[sortState.col] ?? ""),
    );
  }, [filteredChanges, sortState]);

  // Reset to page 1 whenever the search query changes.
  useEffect(() => {
    setPageNum(1);
  }, [searchQuery]);

  const hasActiveSearch = searchQuery.trim().length > 0;

  // Client-side pagination over the filtered result set.
  const totalPages = Math.max(1, Math.ceil(filteredChanges.length / pageSize));
  const nextPageEnabled = pageNum < totalPages;
  const prevPageEnabled = pageNum > 1;
  const pageSizes = ([10, 25, 50, 100] as const).filter(
    (s) => s <= pageSize || nextPageEnabled,
  );
  const displayedChanges = sortedChanges.slice(
    (pageNum - 1) * pageSize,
    pageNum * pageSize,
  );

  if (isLoading || isFetching) return <LoadingSpinner />;

  if (!change)
    return (
      <div className="vds-empty-state">
        <i
          className="bi bi-exclamation-triangle fs-1 mb-2 text-danger"
          style={{ opacity: 0.7 }}
        />
        <p className="mb-0 fw-semibold">Batch change not found</p>
        <small className="text-muted mb-3">
          The requested DNS change does not exist or was removed.
        </small>
        <Link
          to="/dnschanges"
          state={backState}
          className="btn btn-sm btn-outline-primary mt-2"
        >
          <i className="bi bi-arrow-left me-1" />
          Back to DNS Changes
        </Link>
      </div>
    );

  // `approvalStatus` is optional in the API response; fall back to `status`
  // (always present) so cancel/review guards work even when the field is absent.
  const approvalStatus = change.approvalStatus ?? change.status ?? "";
  const isPendingReview =
    approvalStatus === "PendingReview" || change.status === "PendingReview";
  // Cancel is owner-only — the API rejects cancel attempts from anyone
  // other than the original submitter, even super users.
  const isOwner = Boolean(currentUserId) && change.userId === currentUserId;
  const canCancelChange = isPendingReview && isOwner;
  const showReviewShortcut =
    (change.changes?.length ?? 0) > REVIEW_SHORTCUT_MIN_ROWS;
  const reviewConfirmationMsg =
    reviewType === "approve"
      ? "Confirm approval of this DNS change?"
      : "Confirm rejection of this DNS change?";
  // Show the review status badge for all states that involve manual review;
  // omit it for AutoApproved batches where the field adds no value.
  const showReviewStatus =
    approvalStatus === "PendingReview" ||
    approvalStatus === "ManuallyApproved" ||
    approvalStatus === "ManuallyRejected" ||
    approvalStatus === "Cancelled" ||
    change.status === "PendingReview";

  return (
    <div>
      <div className="vds-page-header rounded-3 mb-3 d-flex justify-content-between align-items-center flex-wrap gap-3">
        <div className="d-flex align-items-center gap-3">
          <div className="vds-page-header__icon rounded-3 d-flex align-items-center justify-content-center">
            <i className="bi bi-list-ol text-white fs-5" />
          </div>
          <div>
            <div className="d-flex align-items-center gap-2 flex-wrap">
              <h4 className="mb-0 fw-bold vds-page-header__title">
                DNS Change
              </h4>
            </div>
          </div>
        </div>
        <div className="d-flex gap-2 flex-wrap">
          <Link
            to="/dnschanges"
            state={backState}
            className="btn btn-sm vds-btn-flat d-flex align-items-center gap-1"
            title="Back to DNS Changes"
          >
            <i className="bi bi-arrow-left" />
            <span className="vds-btn-flat__label">Back</span>
          </Link>
          <button
            type="button"
            className="btn btn-sm vds-btn-flat d-flex align-items-center gap-1"
            onClick={() =>
              dnsChangeService.exportToCsv(change, {
                rows: hasActiveSearch ? filteredChanges : undefined,
              })
            }
            title={
              hasActiveSearch
                ? `Export ${filteredChanges.length} filtered row${filteredChanges.length === 1 ? "" : "s"}`
                : "Export all rows"
            }
          >
            <i className="bi bi-download" />
            <span className="vds-btn-flat__label">Export CSV</span>
          </button>
        </div>
      </div>

      <div className="vds-info-bar mb-3">
        <div className="vds-info-bar__item vds-info-bar__item--id">
          <div className="vds-info-bar__label">Batch ID</div>
          <div className="d-flex align-items-center gap-2">
            <span
              className="vds-info-bar__value vds-info-bar__value--mono flex-grow-1"
              title={change.id}
            >
              {change.id}
            </span>
            <button
              type="button"
              className="btn btn-sm p-0 border-0 bg-transparent flex-shrink-0"
              title={idCopied ? "Copied!" : "Copy Batch ID"}
              style={{
                color: idCopied ? "#22c55e" : "#94a3b8",
                transition: "color 0.15s",
                lineHeight: 1,
              }}
              onClick={handleCopyId}
            >
              <i className={idCopied ? "bi bi-check2" : "bi bi-clipboard"} />
            </button>
          </div>
        </div>
        <div className="vds-info-bar__item">
          <div className="vds-info-bar__label">Submitted</div>
          <div className="vds-info-bar__value">
            {formatDateTime(change.createdTimestamp)}
          </div>
        </div>
        <div className="vds-info-bar__item">
          <div className="vds-info-bar__label">Status</div>
          <div className="vds-info-bar__value">
            {batchStatusLabel(change.status)}
          </div>
        </div>
        {!isOwner && (
          <div className="vds-info-bar__item">
            <div className="vds-info-bar__label">Submitter</div>
            <div className="vds-info-bar__value" title={change.userName}>
              {change.userName}
            </div>
          </div>
        )}
        {(change.ownerGroupName || change.ownerGroupId) && (
          <div className="vds-info-bar__item">
            <div className="vds-info-bar__label">Owner Group</div>
            <div
              className="vds-info-bar__value"
              title={change.ownerGroupName ?? "Group deleted"}
            >
              {change.ownerGroupName ?? (
                <span className="text-danger">
                  <i className="bi bi-exclamation-triangle-fill me-1" />
                  Group deleted
                </span>
              )}
            </div>
          </div>
        )}
        {change.scheduledTime && (
          <div className="vds-info-bar__item">
            <div className="vds-info-bar__label">Scheduled</div>
            <div className="vds-info-bar__value">
              {formatDateTime(change.scheduledTime)}
            </div>
          </div>
        )}
        {showReviewStatus && (
          <div className="vds-info-bar__item">
            <div className="vds-info-bar__label">Review Status</div>
            <div
              className={`vds-info-bar__value vds-status-text ${approvalStatusClass(
                approvalStatus,
              ).replace("vds-status-badge", "vds-status-text")}`}
            >
              {approvalStatusLabel(approvalStatus)}
            </div>
          </div>
        )}
      </div>

      {change.comments && (
        <div className="vds-pending-review px-3 py-2 rounded-3 mb-3">
          <div className="d-flex align-items-center gap-2 mb-1">
            <i
              className="bi bi-chat-left-text flex-shrink-0"
              style={{ fontSize: "0.9rem", lineHeight: 1, color: "#1e5fa8" }}
            />
            <span className="vds-info-label">Description</span>
          </div>
          <p className="mb-0 vds-description-text">{change.comments}</p>
        </div>
      )}

      {/* Server-configured contextual notices keyed to the batch status.
          Only rendered when the API returns at least one notice. */}
      {change.notices && change.notices.length > 0 && (
        <div
          className="d-flex gap-2 align-items-start p-3 rounded-3 mb-3 vds-notice-panel"
          style={{
            background: "rgba(13,202,240,0.06)",
            border: "1px solid rgba(13,202,240,0.2)",
          }}
          role="alert"
        >
          <i
            className="bi bi-info-circle-fill mt-1 vds-notice-icon"
            style={{ color: "#0dcaf0", flexShrink: 0 }}
          />
          <div>
            {change.notices.map((n, i) => (
              <p key={i} className="mb-0 small">
                {n}
              </p>
            ))}
          </div>
        </div>
      )}

      {isPendingReview && (
        <div
          role="alert"
          className="vds-pending-review d-flex align-items-center gap-2 px-3 py-2 rounded-3 mb-3"
        >
          <i
            className="bi bi-info-circle-fill flex-shrink-0"
            style={{ fontSize: "1rem", color: "#1e5fa8" }}
          />
          <div style={{ lineHeight: 1.45, fontSize: "0.85rem" }}>
            <span className="fw-semibold">
              Your DNS Change requires further review.
            </span>{" "}
            <span style={{ opacity: 0.85 }}>
              It will be reviewed within 24 hours and either approved for
              processing or rejected with an explanation.
            </span>{" "}
            <a
              href="https://www.vinyldns.io/portal/manual-review-scheduling"
              target="_blank"
              rel="noreferrer"
              style={{
                color: "#1e5fa8",
                textDecoration: "underline",
                fontWeight: 600,
              }}
            >
              See the docs for more information.
            </a>
          </div>
        </div>
      )}

      {(approvalStatus === "ManuallyApproved" ||
        approvalStatus === "ManuallyRejected") && (
        <div
          className="d-flex flex-column gap-2 p-3 rounded-3 mb-3"
          style={{
            background:
              approvalStatus === "ManuallyApproved"
                ? "rgba(34,197,94,0.06)"
                : "rgba(239,68,68,0.06)",
            border: `1px solid ${approvalStatus === "ManuallyApproved" ? "rgba(34,197,94,0.18)" : "rgba(239,68,68,0.16)"}`,
          }}
        >
          <div className="d-flex align-items-center gap-2">
            <i
              className={`bi ${approvalStatus === "ManuallyApproved" ? "bi-check-circle-fill text-success" : "bi-x-circle-fill text-danger"}`}
              style={{ fontSize: "0.95rem" }}
            />
            <span className="fw-semibold small">
              {approvalStatus === "ManuallyApproved" ? "Approved" : "Rejected"}{" "}
              by{" "}
              {change.reviewerUserName ?? (
                <span className="text-danger">
                  <i className="bi bi-exclamation-triangle-fill me-1" />
                  deleted reviewer
                </span>
              )}
              {change.reviewTimestamp && (
                <span className="text-muted fw-normal vds-date-wrap">
                  {" "}
                  · {formatDateTime(change.reviewTimestamp)}
                </span>
              )}
            </span>
          </div>
          {change.reviewComment && (
            <p className="mb-0 ms-4 small text-muted">{change.reviewComment}</p>
          )}
        </div>
      )}

      <div>
        <div className="px-3 py-2 d-flex align-items-center justify-content-between flex-wrap gap-2 vds-section-toolbar rounded-3">
          <div className="d-flex align-items-center gap-2">
            <i
              className="bi bi-list-check text-primary"
              style={{ fontSize: "0.9rem" }}
            />
            <span className="vds-section-toolbar__title fw-semibold">
              Changes
            </span>
            <span className="vds-count-badge">
              {filteredChanges.length}
              {hasActiveSearch ? ` / ${change.changes?.length ?? 0}` : ""}
            </span>
          </div>
          <div className="d-flex  align-items-center gap-2 flex-wrap">
            {canReview && isPendingReview && showReviewShortcut && (
              <button
                type="button"
                className="btn btn-sm vds-btn-flat d-flex align-items-center gap-1"
                onClick={() =>
                  reviewPanelRef.current?.scrollIntoView({
                    behavior: "smooth",
                    block: "start",
                  })
                }
              >
                <i className="bi bi-clipboard2-check" />
                <span className="vds-btn-flat__label">
                  Go to Review Actions
                </span>
              </button>
            )}
            {canCancelChange && (
              <button
                type="button"
                className="btn btn-sm vds-btn-flat vds-btn-flat--cancel d-flex align-items-center gap-1"
                onClick={() => setShowCancelModal(true)}
              >
                <i className="bi bi-x-circle-fill" />
                <span className="vds-btn-flat__label">Cancel Changes</span>
              </button>
            )}
            <div
              className="input-group input-group-sm vds-search-group"
              style={{ width: 280 }}
            >
              <span className="input-group-text border-0 bg-transparent pe-1">
                <i className="bi bi-search text-muted" />
              </span>
              <input
                type="text"
                className="form-control border-0 ps-0 shadow-none bg-transparent"
                placeholder="Search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="btn btn-sm border-0 vds-table-secondary"
                  onClick={() => setSearchQuery("")}
                  title="Clear search"
                >
                  <i className="bi bi-x" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Top Pagination */}
        {(prevPageEnabled || nextPageEnabled) && (
          <div className="d-flex align-items-center justify-content-end px-3 py-2 vds-pagination-header">
            <Pagination
              onPrev={() => setPageNum((p) => p - 1)}
              onNext={() => setPageNum((p) => p + 1)}
              prevEnabled={prevPageEnabled}
              nextEnabled={nextPageEnabled}
              rangeLabel={
                filteredChanges.length > 0
                  ? `${(pageNum - 1) * pageSize + 1}–${Math.min(pageNum * pageSize, filteredChanges.length)} of ${filteredChanges.length}`
                  : undefined
              }
            />
          </div>
        )}

        {/* Scrollable Table Container */}
        <div
          className="vds-zones-table-wrap mt-2"
          style={{
            maxHeight: "calc(100vh - 320px)",
            overflowY: "auto",
            overflowX: "auto",
          }}
        >
          <table
            className="vds-zones-table"
            style={{
              width: "100%",
              borderRadius: 0,
              tableLayout: "auto",
            }}
          >
            <thead>
              <tr className="vds-table-header-row">
                <th
                  style={sortableThStyle}
                  onClick={() => toggleSort("changeType")}
                >
                  Change Type <SortArrow dir={sortDir("changeType")} />
                </th>
                <th
                  style={sortableThStyle}
                  onClick={() => toggleSort("inputName")}
                >
                  Input Name <SortArrow dir={sortDir("inputName")} />
                </th>
                <th
                  style={sortableThStyle}
                  onClick={() => toggleSort("recordName")}
                >
                  Recordset Name <SortArrow dir={sortDir("recordName")} />
                </th>
                <th
                  style={sortableThStyle}
                  onClick={() => toggleSort("zoneName")}
                >
                  Zone Name <SortArrow dir={sortDir("zoneName")} />
                </th>
                <th style={sortableThStyle} onClick={() => toggleSort("type")}>
                  Record Type <SortArrow dir={sortDir("type")} />
                </th>
                <th style={{ position: "sticky", top: 0, zIndex: 2 }}>
                  Record Data
                </th>
                <th style={{ position: "sticky", top: 0, zIndex: 2 }}>TTL</th>
                <th
                  style={sortableThStyle}
                  onClick={() => toggleSort("status")}
                >
                  Status <SortArrow dir={sortDir("status")} />
                </th>
                <th style={{ position: "sticky", top: 0, zIndex: 2 }}>
                  Additional Info
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredChanges.length === 0 ? (
                <tr>
                  <td colSpan={9}>
                    <div
                      className="vds-empty-state"
                      style={{
                        border: "none",
                        background: "transparent",
                        padding: "1.5rem",
                      }}
                    >
                      <i
                        className="bi bi-inbox fs-3 mb-2"
                        style={{ opacity: 0.4 }}
                      />
                      <p className="mb-0 fw-semibold small">
                        {hasActiveSearch
                          ? "No changes match your search"
                          : "No changes found"}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                displayedChanges.map((c) => (
                  <tr
                    key={c.id}
                    className={c.outstandingErrors ? "vds-row-error" : ""}
                  >
                    <td>
                      <ChangeTypeBadge changeType={c.changeType} />
                    </td>
                    <td
                      className="vds-table-secondary small"
                      style={{ overflowWrap: "break-word" }}
                    >
                      {c.inputName}
                    </td>
                    <td
                      className="vds-table-secondary small"
                      style={{ overflowWrap: "break-word" }}
                    >
                      {c.recordName || "—"}
                    </td>
                    <td
                      className="vds-table-secondary small"
                      style={{ overflowWrap: "break-word" }}
                    >
                      {c.zoneName || "—"}
                    </td>
                    <td>
                      <span className="fw-semibold vds-table-secondary">
                        {c.type}
                      </span>
                    </td>
                    <td className="vds-table-secondary small">
                      <RecordDataCell change={c} />
                    </td>
                    <td
                      className="vds-table-secondary small"
                      style={{ whiteSpace: "nowrap" }}
                    >
                      {c.ttl != null ? `${c.ttl}s` : "—"}
                    </td>
                    <td>
                      <div className="d-flex align-items-center gap-1">
                        <span
                          className={`vds-status-text ${changeStatusClass(
                            c.status,
                          ).replace("vds-status-badge", "vds-status-text")}`}
                        >
                          {changeStatusLabel(c.status)}
                        </span>
                        {c.outstandingErrors && (
                          <i
                            className="bi bi-exclamation-circle-fill text-danger"
                            style={{ fontSize: "0.78rem" }}
                          />
                        )}
                      </div>
                    </td>
                    <td className="vds-table-secondary small">
                      <AdditionalInfoCell
                        change={c}
                        batchApprovalStatus={approvalStatus}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {(prevPageEnabled || nextPageEnabled) && (
          <div className="card-footer d-flex align-items-center justify-content-end py-2 px-3">
            <Pagination
              onPrev={() => setPageNum((p) => p - 1)}
              onNext={() => setPageNum((p) => p + 1)}
              prevEnabled={prevPageEnabled}
              nextEnabled={nextPageEnabled}
              rangeLabel={
                filteredChanges.length > 0
                  ? `${(pageNum - 1) * pageSize + 1}–${Math.min(pageNum * pageSize, filteredChanges.length)} of ${filteredChanges.length}`
                  : undefined
              }
            />
          </div>
        )}
      </div>

      {canReview && isPendingReview && (
        <div
          ref={reviewPanelRef}
          className="vds-review-dns-change-container mb-3 mt-2"
        >
          <div className="vds-review-dns-change-header">
            <i className="bi bi-clipboard2-check vds-review-dns-change-header-icon" />
            <div className="vds-review-dns-change-header-content">
              <div className="vds-review-dns-change-header-title">
                Review DNS Change
              </div>
              <div className="vds-review-dns-change-header-subtitle">
                {reviewType
                  ? reviewType === "approve"
                    ? "Ready to approve this change?"
                    : "Ready to reject this change?"
                  : "Add a comment and approve or reject this DNS change"}
              </div>
            </div>
          </div>
          {/* Body */}
          <div className="vds-review-dns-change-body">
            <div style={{ marginBottom: 20 }}>
              <label
                htmlFor="review-comment"
                className="vds-review-dns-change-body-label"
              >
                <i
                  className="bi bi-chat-left-text me-2"
                  style={{ fontSize: "0.8rem" }}
                />
                {reviewType === "reject"
                  ? "Comment (required for rejection)"
                  : "Comment (optional)"}
              </label>
              <textarea
                id="review-comment"
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="Add comments"
                rows={3}
                className="vds-review-dns-change-body-text-area"
              />
            </div>

            <div
              style={{
                display: "flex",
                gap: 10,
                justifyContent: "flex-end",
                flexWrap: "wrap",
                alignItems: "center",
              }}
            >
              {!reviewType ? (
                <>
                  <button
                    type="button"
                    className="vds-ubtn vds-ubtn--danger"
                    onClick={handleReject}
                  >
                    <i className="bi bi-x-circle-fill" />
                    Reject
                  </button>
                  <button
                    type="button"
                    className="vds-ubtn vds-ubtn--success"
                    onClick={handleApprove}
                  >
                    <i className="bi bi-check-circle-fill" />
                    Approve
                  </button>
                </>
              ) : (
                <>
                  <div
                    style={{
                      flex: 1,
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      minWidth: 0,
                    }}
                  >
                    <i className="bi bi-exclamation-circle-fill vds-review-warning-icon" />
                    <span className="vds-review-warning-text">
                      {reviewConfirmationMsg}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="vds-ubtn vds-ubtn--secondary"
                    onClick={handleCancelReview}
                  >
                    <i className="bi bi-arrow-counterclockwise" />
                    Go back
                  </button>
                  {reviewType === "approve" && (
                    <button
                      type="button"
                      className="vds-ubtn vds-ubtn--success"
                      onClick={handleApprove}
                    >
                      <i className="bi bi-check-circle-fill" />
                      Confirm Approval
                    </button>
                  )}
                  {reviewType === "reject" && (
                    <button
                      type="button"
                      className="vds-ubtn vds-ubtn--danger"
                      onClick={handleReject}
                      disabled={!reviewComment.trim()}
                      title={
                        !reviewComment.trim()
                          ? "A comment is required to reject a DNS change"
                          : undefined
                      }
                    >
                      <i className="bi bi-x-circle-fill" />
                      Confirm Rejection
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {showCancelModal && (
        <CancelDnsChangeModal
          isOpen={showCancelModal}
          changeId={change.id}
          submittedAt={change.createdTimestamp}
          comments={change.comments}
          onClose={() => setShowCancelModal(false)}
          onConfirm={handleCancelChange}
        />
      )}
    </div>
  );
}
