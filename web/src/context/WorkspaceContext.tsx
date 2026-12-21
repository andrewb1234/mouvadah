import { ApiError, getProject } from "@/lib/api";
import { useAsync, clearAsyncCache } from "@/hooks/useAsync";
import type { Project } from "@/types";
import {
  createContext,
  startTransition,
  useCallback,
  useEffect,
  useContext,
  useMemo,
  useState,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

export type WorkspaceView = "control" | "subproject" | "knowledge" | "people";

interface WorkspaceState {
  project: Project | null;
  projectLoading: boolean;
  projectError: Error | null;
  accessRevision: number;
  refreshAccess: () => void;
  revalidateAccess: () => Promise<void>;
  activeProjectId: number | null;
  activeSubprojectId: number | null;
  activeProjectName: string | null;
  activeSubprojectName: string | null;
  setActiveProjectId: (id: number | null, name?: string | null) => void;
  setActiveSubprojectId: (id: number | null, name?: string | null) => void;
  activeTicketId: number | null;
  openTicket: (id: number | null) => void;
  view: WorkspaceView;
  setView: (view: WorkspaceView) => void;
  knowledgeDraft: RefObject<boolean>;
  confirmLeaveKnowledge: () => boolean;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [activeProjectId, setActiveProjectIdRaw] = useState<number | null>(
    Number(new URLSearchParams(window.location.search).get("project")) || null,
  );
  const [activeSubprojectId, setActiveSubprojectIdRaw] = useState<
    number | null
  >(null);
  const [activeProjectName, setActiveProjectName] = useState<string | null>(
    null,
  );
  const [activeSubprojectName, setActiveSubprojectName] = useState<
    string | null
  >(null);
  const [activeTicketId, setActiveTicketId] = useState<number | null>(null);
  const [view, setViewRaw] = useState<WorkspaceView>("control");
  // Only the mounted editor owns this flag. Never block access revocation,
  // remote deletion, or clearing a subproject that leaves the editor in place.
  const knowledgeDraft = useRef(false);
  const position = useRef(historyPosition());
  const confirmLeaveKnowledge = useCallback(() => {
    return (
      !knowledgeDraft.current ||
      window.confirm("Discard unsaved knowledge changes?")
    );
  }, []);
  const setView = useCallback(
    (next: WorkspaceView) => {
      if (next !== "knowledge" && !confirmLeaveKnowledge()) return;
      startTransition(() => setViewRaw(next));
    },
    [confirmLeaveKnowledge],
  );

  const [accessRevision, setAccessRevision] = useState(0);
  const current = useAsync(
    () =>
      activeProjectId == null
        ? Promise.resolve(null)
        : getProject(activeProjectId),
    [activeProjectId, accessRevision],
  );
  const refreshAccess = useCallback(() => {
    clearAsyncCache();
    setActiveTicketId(null);
    setAccessRevision((n) => n + 1);
  }, []);

  const liveProjectId = useRef(activeProjectId);
  liveProjectId.current = activeProjectId;
  const validationRun = useRef(0);
  const revalidateAccess = useCallback(async () => {
    if (activeProjectId == null || !current.data) return;
    const run = ++validationRun.current;
    const stillCurrent = () =>
      run === validationRun.current &&
      liveProjectId.current === activeProjectId;
    try {
      const latest = await getProject(activeProjectId);
      if (
        stillCurrent() &&
        JSON.stringify(latest) !== JSON.stringify(current.data)
      )
        refreshAccess();
    } catch (error) {
      if (
        stillCurrent() &&
        error instanceof ApiError &&
        [401, 403, 404].includes(error.status)
      )
        refreshAccess();
      // A transient network failure does not discard drafts or one-time secrets.
    }
  }, [activeProjectId, current.data, refreshAccess]);

  const setActiveProjectId = useCallback(
    (id: number | null, name: string | null = null) => {
      if (id != null && !confirmLeaveKnowledge()) return;
      const url = new URL(window.location.href);
      if (id == null) url.searchParams.delete("project");
      else url.searchParams.set("project", String(id));
      const workspacePosition = position.current + 1;
      window.history.pushState({ workspacePosition }, "", url);
      position.current = historyPosition();
      setActiveProjectIdRaw(id);
      setActiveProjectName(id == null ? null : name);
      // Switching project invalidates subproject/ticket context.
      setActiveSubprojectIdRaw(null);
      setActiveSubprojectName(null);
      setActiveTicketId(null);
      setViewRaw("control");
    },
    [confirmLeaveKnowledge],
  );

  const setActiveSubprojectId = useCallback(
    (id: number | null, name: string | null = null) => {
      if (id != null && !confirmLeaveKnowledge()) return;
      setActiveSubprojectIdRaw(id);
      setActiveSubprojectName(id == null ? null : name);
      setActiveTicketId(null);
      if (id != null) setViewRaw("subproject");
    },
    [confirmLeaveKnowledge],
  );

  const openTicket = useCallback((id: number | null) => {
    if (id == null) setActiveTicketId(null);
    else startTransition(() => setActiveTicketId(id));
  }, []);

  useEffect(() => {
    const onPop = () => {
      const next = historyPosition();
      const projectId = Number(new URLSearchParams(window.location.search).get("project")) || null;
      // Hash-only jumps and a cancelled traversal returning to the editor.
      if (projectId === liveProjectId.current && knowledgeDraft.current) {
        position.current = next;
        return;
      }
      // popstate fires after traversal. Undo a cancelled project change
      // without overwriting the target entry or pruning Forward history.
      if (!confirmLeaveKnowledge()) {
        const delta = position.current - next;
        if (delta) window.history.go(delta);
        return;
      }
      position.current = next;
      setActiveProjectIdRaw(projectId);
      setActiveSubprojectIdRaw(null);
      setActiveTicketId(null);
      setViewRaw("control");
      refreshAccess();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [refreshAccess, confirmLeaveKnowledge]);

  const value = useMemo(
    () => ({
      project:
        current.loading || current.error || current.data?.id !== activeProjectId
          ? null
          : current.data,
      projectLoading: current.loading,
      projectError: current.error,
      accessRevision,
      refreshAccess,
      revalidateAccess,
      activeProjectId,
      activeSubprojectId,
      activeProjectName,
      activeSubprojectName,
      setActiveProjectId,
      setActiveSubprojectId,
      activeTicketId,
      openTicket,
      view,
      setView,
      knowledgeDraft,
      confirmLeaveKnowledge,
    }),
    [
      current.data,
      current.loading,
      current.error,
      accessRevision,
      refreshAccess,
      revalidateAccess,
      activeProjectId,
      activeSubprojectId,
      activeProjectName,
      activeSubprojectName,
      activeTicketId,
      setActiveProjectId,
      setActiveSubprojectId,
      openTicket,
      view,
      setView,
      confirmLeaveKnowledge,
    ],
  );

  return (
    <WorkspaceContext.Provider value={value}>
      {children}
    </WorkspaceContext.Provider>
  );
}

// Prefer actual history indices (including fragment jumps). Older browsers
// can use the position recorded on project navigation instead.
function historyPosition(): number {
  const navigation = (window as Window & {
    navigation?: { currentEntry?: { index: number } };
  }).navigation;
  return navigation?.currentEntry?.index ?? window.history.state?.workspacePosition ?? 0;
}

export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  }
  return ctx;
}
