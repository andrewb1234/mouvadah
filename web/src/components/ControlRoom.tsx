import { affectsSummary } from "@/hooks/liveEvents";
import { useLiveEvent } from "@/hooks/useSSE";
import {
  ArrowRight,
  BookOpenCheck,
  CircleCheck,
  Clock3,
  GitBranch,
  Loader2,
  RefreshCcw,
} from "lucide-react";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useAsync } from "@/hooks/useAsync";
import { getControlRoomSummary } from "@/lib/api";
import type {
  AgentSession,
  ControlRoomSummary,
  TicketAssignee,
  TicketRef,
  TicketStatus,
} from "@/types";
import { ASSIGNEE_LABELS, TICKET_STATUS_LABELS } from "@/types";
import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import {
  AssigneeIndicator,
  TicketStatusIndicator,
} from "@/components/ui/state-indicator";

interface ControlRoomProps {
  projectId: number;
}

const ticketStatuses: TicketStatus[] = [
  "TODO",
  "IN_PROGRESS",
  "BLOCKED",
  "REVIEW",
  "DONE",
];

const statusColors: Record<TicketStatus, string> = {
  TODO: "bg-status-todo-border",
  IN_PROGRESS: "bg-status-progress-border",
  BLOCKED: "bg-status-blocked-border",
  REVIEW: "bg-status-review-border",
  DONE: "bg-status-done-border",
};

const assignees: TicketAssignee[] = ["HUMAN", "AGENT", "UNASSIGNED"];

export function ControlRoom({ projectId }: ControlRoomProps) {
  const { openTicket, setActiveSubprojectId, setView } = useWorkspace();
  const summary = useAsync<ControlRoomSummary>(
    () => getControlRoomSummary(projectId),
    [projectId],
    { cacheKey: `control-room:${projectId}` },
  );
  const data = summary.data;
  const subprojectCounts = new Map(
    data?.subproject_ticket_counts.map((count) => [count.subproject_id, count]),
  );
  useLiveEvent((event) => {
    if (affectsSummary(event, projectId)) summary.refetch();
  });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-7 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
        <section aria-labelledby="control-room-title">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2
                id="control-room-title"
                className="text-xl font-semibold tracking-tight sm:text-2xl"
              >
                Control Room
              </h2>
            </div>
            <Button variant="outline" size="sm" onClick={summary.refetch}>
              <RefreshCcw
                className={summary.loading ? "h-4 w-4 animate-spin" : "h-4 w-4"}
                aria-hidden
              />
              {summary.loading && data && (
                <span className="sr-only" role="status">
                  Refreshing
                </span>
              )}
              Refresh
            </Button>
          </div>
          {data && (
            <p className="mt-2 line-clamp-2 max-w-3xl break-words text-sm leading-relaxed text-muted-foreground">
              {data.project.description?.trim() || data.project.name}
            </p>
          )}
        </section>

        {summary.error ? (
          <Surface role="alert">
            <p className="text-sm font-semibold">
              Could not load project state
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {summary.error.message}
            </p>
            <Button
              className="mt-4"
              variant="outline"
              size="sm"
              onClick={summary.refetch}
            >
              Try again
            </Button>
          </Surface>
        ) : !data ? (
          <p
            role="status"
            className="flex items-center gap-2 text-sm text-muted-foreground"
          >
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Loading project state…
          </p>
        ) : (
          <>
            <section aria-label="Project state">
              <div
                className="flex h-2 overflow-hidden rounded-sm bg-muted"
                aria-hidden
              >
                {ticketStatuses.map((status) => (
                  <div
                    key={status}
                    className={statusColors[status]}
                    style={{ flex: data.ticket_status_counts[status] }}
                  />
                ))}
              </div>
              <dl
                className="mt-3 flex flex-wrap gap-x-6 gap-y-2"
                aria-label="Ticket status summary"
              >
                {ticketStatuses.map((status) => (
                  <div key={status} className="flex items-center gap-2">
                    <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span
                        className={`h-2 w-2 rounded-sm ${statusColors[status]}`}
                        aria-hidden
                      />
                      {TICKET_STATUS_LABELS[status]}
                    </dt>
                    <dd className="text-sm font-semibold tabular-nums">
                      {data.ticket_status_counts[status]}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-6 xl:gap-8">
              <section className="min-w-0">
                <div className="flex items-baseline justify-between gap-2 border-b pb-2">
                  <h3 className="font-semibold">Needs your attention</h3>
                  <span className="text-sm font-medium tabular-nums text-status-review-foreground">
                    {data.attention_total}
                  </span>
                </div>
                <p className="sr-only" role="status" aria-live="polite">
                  {data.attention_total}{" "}
                  {data.attention_total === 1
                    ? "ticket requires"
                    : "tickets require"}{" "}
                  human attention.
                </p>
                <TicketSummaryList
                  tickets={data.attention_tickets}
                  total={data.attention_total}
                  emptyIcon={CircleCheck}
                  emptyTitle="Nothing needs attention"
                  emptyBody="No tickets are blocked or awaiting review."
                  indicator="status"
                  onOpen={openTicket}
                />
              </section>
              <section className="min-w-0">
                <div className="flex items-baseline justify-between gap-2 border-b pb-2">
                  <h3 className="font-semibold">Work in flight</h3>
                  <span className="text-sm tabular-nums text-muted-foreground">
                    {data.in_flight_total}
                  </span>
                </div>
                <TicketSummaryList
                  tickets={data.in_flight_tickets}
                  total={data.in_flight_total}
                  emptyIcon={CircleCheck}
                  emptyTitle="No work in flight"
                  emptyBody="No tickets are currently in progress."
                  indicator="assignee"
                  onOpen={openTicket}
                />
              </section>
            </div>

            <section aria-labelledby="control-room-subprojects">
              <h3
                id="control-room-subprojects"
                className="border-b pb-2 font-semibold"
              >
                Subproject map
              </h3>
              {data.subprojects.length === 0 ? (
                <EmptyState
                  icon={GitBranch}
                  title="No subprojects yet"
                  body="Create a subproject from workspace navigation to start tracking tickets."
                />
              ) : (
                <div className="divide-y">
                  {data.subprojects.map((subproject) => {
                    const scoped = subprojectCounts.get(subproject.id);
                    return (
                      <button
                        key={subproject.id}
                        type="button"
                        className="focus-ring group flex min-h-14 w-full items-center gap-4 py-3 text-left transition-colors hover:bg-accent/40"
                        onClick={() =>
                          setActiveSubprojectId(subproject.id, subproject.name)
                        }
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-2 xl:flex-row xl:items-center xl:gap-6">
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-baseline gap-x-3">
                              <span className="text-sm font-semibold [overflow-wrap:anywhere]">
                                {subproject.name}
                              </span>
                              <span className="text-xs capitalize text-muted-foreground">
                                {subproject.status.toLowerCase()}
                              </span>
                            </span>
                            {subproject.context_preview && (
                              <span className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground">
                                {subproject.context_preview}
                              </span>
                            )}
                          </span>
                          <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground xl:grid xl:grid-cols-3 xl:text-right">
                            <span>{scoped?.total ?? 0} total</span>
                            <span>{scoped?.moving ?? 0} moving</span>
                            <span
                              className={
                                scoped?.attention
                                  ? "text-status-review-foreground"
                                  : undefined
                              }
                            >
                              {scoped?.attention ?? 0} attention
                            </span>
                          </span>
                        </span>
                        <ArrowRight
                          className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground"
                          aria-hidden
                        />
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {data &&
          (data.pending_proposal_count > 0 ||
            data.stale_knowledge_count > 0) && (
            <section aria-labelledby="control-room-knowledge-review">
              <h3
                id="control-room-knowledge-review"
                className="mb-3 font-semibold"
              >
                Knowledge review
              </h3>
              <Surface
                radius="none"
                padding="md"
                className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center"
              >
                <div>
                  <p className="text-sm font-semibold">
                    {data.pending_proposal_count} pending{" "}
                    {data.pending_proposal_count === 1
                      ? "proposal"
                      : "proposals"}{" "}
                    · {data.stale_knowledge_count} stale{" "}
                    {data.stale_knowledge_count === 1 ? "node" : "nodes"}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    Review proposed changes and context that may no longer be
                    current.
                  </p>
                </div>
                <Button variant="outline" onClick={() => setView("knowledge")}>
                  Review Knowledge
                  <ArrowRight className="h-4 w-4" aria-hidden />
                </Button>
              </Surface>
            </section>
          )}

        {data && data.resumable_sessions.length > 0 && (
          <section aria-labelledby="control-room-handoffs">
            <h3 id="control-room-handoffs" className="mb-3 font-semibold">
              Handoffs ready to resume
            </h3>
            <Surface radius="none" padding="md">
              <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
                Explicit handoff notes from recorded agent sessions. Active
                ticket work appears under Work in flight.
              </p>
              <SessionList sessions={data.resumable_sessions} />
            </Surface>
          </section>
        )}

        {data && (
          <details className="group border-y">
            <summary className="focus-ring flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold marker:content-none">
              Project details
              <span className="text-xs font-normal text-muted-foreground group-open:hidden">
                Brief and ownership
              </span>
              <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">
                Hide
              </span>
            </summary>
            <div className="grid gap-6 border-t border-border p-4 xl:grid-cols-[minmax(0,1fr)_auto]">
              <div>
                <p className="break-words text-sm font-semibold">
                  {data.project.name}
                </p>
                <p className="mt-2 max-w-3xl whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
                  {data.project.description?.trim() ||
                    "No project brief has been recorded yet."}
                </p>
              </div>
              <dl className="grid grid-cols-3 gap-px border border-border bg-border lg:min-w-72">
                {assignees.map((assignee) => (
                  <div
                    key={assignee}
                    className="min-w-0 bg-surface-subtle p-3 text-center"
                  >
                    <dt className="truncate text-xs text-muted-foreground">
                      {ASSIGNEE_LABELS[assignee]}
                    </dt>
                    <dd className="mt-2 font-mono text-lg font-semibold">
                      {data.ticket_assignee_counts[assignee]}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

function EmptyState({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof BookOpenCheck;
  title: string;
  body: string;
}) {
  return (
    <div className="flex items-start gap-3 py-4">
      <Icon
        className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div>
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {body}
        </p>
      </div>
    </div>
  );
}

function TicketSummaryList({
  tickets,
  total,
  emptyIcon,
  emptyTitle,
  emptyBody,
  indicator,
  onOpen,
}: {
  tickets: TicketRef[];
  total: number;
  emptyIcon: typeof BookOpenCheck;
  emptyTitle: string;
  emptyBody: string;
  indicator: "status" | "assignee";
  onOpen: (ticketId: number) => void;
}) {
  if (tickets.length === 0) {
    return <EmptyState icon={emptyIcon} title={emptyTitle} body={emptyBody} />;
  }

  return (
    <>
      <ul className="divide-y divide-border">
        {tickets.map((ticket) => (
          <li key={ticket.id}>
            <button
              type="button"
              className="focus-ring flex min-h-12 w-full items-center gap-x-2 py-3 text-left hover:bg-accent/40 sm:gap-x-3"
              onClick={() => onOpen(ticket.id)}
            >
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                #{ticket.id}
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words text-sm font-medium">
                  {ticket.title}
                </span>
                <span className="mt-1 block truncate text-xs text-muted-foreground">
                  {ticket.subproject_name ??
                    `Subproject #${ticket.subproject_id}`}
                </span>
              </span>
              {indicator === "status" ? (
                <TicketStatusIndicator
                  status={ticket.status}
                  className="max-w-full shrink-0"
                />
              ) : (
                <AssigneeIndicator
                  assignee={ticket.assignee}
                  className="max-w-full shrink-0"
                />
              )}
            </button>
          </li>
        ))}
      </ul>
      {total > tickets.length && (
        <p className="mt-2 text-xs text-muted-foreground">
          Showing {tickets.length} of {total} tickets.
        </p>
      )}
    </>
  );
}

function SessionList({ sessions }: { sessions: AgentSession[] }) {
  return (
    <div>
      <ul className="divide-y divide-border border-y border-border">
        {sessions.map((session) => (
          <li key={session.id} className="py-3">
            <div className="flex flex-wrap items-start gap-3">
              <Clock3
                className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm font-medium">
                  {session.intent}
                </p>
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  {session.handoff_note}
                </p>
              </div>
              <span className="font-mono text-[0.6875rem] text-muted-foreground">
                Recorded handoff
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
