import { lazy, Suspense } from "react";
import { Gauge, KanbanSquare, Loader2, Network, Users } from "lucide-react";
import { useLiveEvent } from "@/hooks/useSSE";
import { useAsync } from "@/hooks/useAsync";
import { useWorkspace } from "@/context/WorkspaceContext";
import { getSubproject } from "@/lib/api";
import type { SubprojectDetail } from "@/types";
import { SubprojectHeader } from "@/components/SubprojectHeader";
import { KanbanBoard } from "@/components/KanbanBoard";
import { ControlRoom } from "@/components/ControlRoom";
import { ResizableSplit } from "@/components/ui/resizable-split";
import { cn } from "@/lib/utils";

const KnowledgePanel = lazy(() =>
  import("@/components/KnowledgePanel").then(({ KnowledgePanel }) => ({
    default: KnowledgePanel,
  })),
);
const PeoplePage = lazy(() =>
  import("@/components/PeoplePage").then(({ PeoplePage }) => ({
    default: PeoplePage,
  })),
);

export function Workspace() {
  const {
    project,
    projectLoading,
    projectError,
    accessRevision,
    activeProjectId,
    activeSubprojectId,
    activeProjectName,
    activeSubprojectName,
    view,
    setView,
  } = useWorkspace();
  const projectName =
    activeProjectId == null
      ? "No project selected"
      : (project?.name ?? activeProjectName ?? `Project #${activeProjectId}`);

  return (
    <main
      id="workspace-main"
      tabIndex={-1}
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
    >
      <header className="shrink-0 border-b bg-card px-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1 pt-3 sm:pt-4">
          <div className="flex min-w-0 flex-auto items-center gap-2">
            <span className="shrink-0 text-xs text-muted-foreground">
              Active context
            </span>
            <span
              className="truncate text-sm font-semibold sm:text-base"
              title={projectName}
            >
              {projectName}
            </span>
            {activeSubprojectId != null && (
              <>
                <span className="text-muted-foreground" aria-hidden>
                  /
                </span>
                <span
                  className="truncate text-sm text-muted-foreground"
                  title={activeSubprojectName ?? undefined}
                >
                  {activeSubprojectName ?? `Subproject #${activeSubprojectId}`}
                </span>
              </>
            )}
          </div>
          {project && (
            <p className="flex min-w-0 gap-1 text-xs text-muted-foreground">
              <span className="truncate" title={project.workspace_name}>
                Owned by {project.workspace_name}
              </span>
              {!project.can_edit && (
                <span className="shrink-0 text-status-review-foreground">
                  · View only
                </span>
              )}
            </p>
          )}
        </div>
        <nav
          className="mt-1 flex items-stretch justify-between gap-1 sm:justify-start sm:gap-4 lg:gap-6"
          aria-label="Workspace views"
        >
          <ViewTab
            active={view === "control"}
            onClick={() => setView("control")}
            icon={<Gauge className="h-4 w-4" />}
            label="Control Room"
            description="Project state and attention"
          />
          <ViewTab
            active={view === "knowledge"}
            onClick={() => setView("knowledge")}
            icon={<Network className="h-4 w-4" />}
            label="Knowledge"
            description="Plan and review evidence"
          />
          <ViewTab
            active={view === "subproject"}
            onClick={() => setView("subproject")}
            icon={<KanbanSquare className="h-4 w-4" />}
            label="Kanban"
            description={
              activeSubprojectId == null
                ? "Choose a subproject"
                : "Execute and hand off work"
            }
          />
          <ViewTab
            active={view === "people"}
            onClick={() => setView("people")}
            icon={<Users className="h-4 w-4" />}
            label="People"
            description="Project access and invitations"
          />
        </nav>
      </header>
      <Suspense fallback={<LoadingView />}>
        {activeProjectId == null ? (
          <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
            Open workspace navigation and select a project to get started.
          </div>
        ) : projectLoading ? (
          <p role="status" className="p-6 text-sm text-muted-foreground">
            Checking project access…
          </p>
        ) : projectError || !project ? (
          <div role="alert" className="p-6">
            <h2 className="text-lg font-semibold">Project unavailable</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              This project may have been removed, or your access has changed.
              Choose another project from navigation or ask its owner for
              access.
            </p>
          </div>
        ) : view === "people" ? (
          <PeoplePage
            key={`${activeProjectId}:${accessRevision}`}
            project={project}
          />
        ) : view === "control" ? (
          <ControlRoom
            key={`${activeProjectId}:${accessRevision}`}
            projectId={activeProjectId}
          />
        ) : view === "knowledge" ? (
          <KnowledgePanel
            key={`${activeProjectId}:${accessRevision}`}
            projectId={activeProjectId}
          />
        ) : activeSubprojectId == null ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Select a subproject from the sidebar to open the Kanban board.
          </div>
        ) : (
          <BoardView
            key={`${activeProjectId}:${activeSubprojectId}:${accessRevision}`}
            projectId={activeProjectId}
            subprojectId={activeSubprojectId}
          />
        )}
      </Suspense>
    </main>
  );
}

function LoadingView() {
  return (
    <div
      className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground"
      role="status"
    >
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      Loading…
    </div>
  );
}

function BoardView({
  projectId,
  subprojectId,
}: {
  projectId: number;
  subprojectId: number;
}) {
  const { openTicket } = useWorkspace();
  const subproject = useAsync<SubprojectDetail>(
    async () => {
      const board = await getSubproject(subprojectId);
      if (board.project_id !== projectId || board.id !== subprojectId)
        throw new Error("This board no longer belongs to the selected project.");
      return board;
    },
    [projectId, subprojectId],
    { cacheKey: `board:${projectId}:${subprojectId}` },
  );

  // Events received while the board was hidden already invalidated its cache.
  const { refetch } = subproject;
  useLiveEvent((lastEvent) => {
    const sameProject =
      lastEvent.project_id == null || lastEvent.project_id === projectId;
    const concernsBoard =
      (lastEvent.entity === "ticket" && lastEvent.parent_id === subprojectId) ||
      (lastEvent.entity === "subproject" &&
        lastEvent.entity_id === subprojectId);
    if (
      lastEvent.action === "SYNC_REQUIRED" ||
      (sameProject && concernsBoard)
    ) {
      refetch();
    }
  });

  if (subproject.error) {
    return (
      <p className="p-6 text-sm text-destructive" role="alert">
        {subproject.error.message}{" "}
        <button type="button" className="underline" onClick={refetch}>
          Retry
        </button>
      </p>
    );
  }
  if (!subproject.data) return <LoadingView />;

  return (
    <ResizableSplit
      direction="vertical"
      defaultSize={160}
      minSize={72}
      maxSize={480}
      storageKey="taskable.kanban.headerHeight"
      separatorLabel="Resize Kanban context"
      first={
        <SubprojectHeader
          subproject={subproject.data}
          onSaved={refetch}
          onDeleted={refetch}
        />
      }
      second={
        <KanbanBoard
          subproject={subproject.data}
          onTicketClick={openTicket}
          onSubprojectRefetch={refetch}
        />
      }
    />
  );
}

interface ViewTabProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  description: string;
}

function ViewTab({ active, onClick, icon, label, description }: ViewTabProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 min-w-0 items-center justify-center gap-2 border-b-2 py-2 text-xs font-medium transition-colors sm:text-sm",
        active
          ? "border-brand-brass text-foreground"
          : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn("hidden shrink-0 lg:block", active && "text-brand-brass")}
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block [overflow-wrap:anywhere]">{label}</span>
        <span className="hidden sm:sr-only sm:block">{description}</span>
      </span>
    </button>
  );
}
