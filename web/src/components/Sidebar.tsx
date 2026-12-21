import { useLiveEvent } from "@/hooks/useSSE";
import { useEffect, useState } from "react";
import {
  FolderPlus,
  FolderOpen,
  Search,
  Plus,
  Folder,
  FileText,
  Loader2,
  Trash2,
  LogOut,
  Settings,
  Github,
} from "lucide-react";
import { MouvadahLockup } from "@/components/brand/mouvadah-brand";
import {
  createProject,
  createSubproject,
  deleteProject,
  deleteSubproject,
  listProjects,
  listSubprojects,
} from "@/lib/api";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useAuth } from "@/context/AuthContext";
import { useAsync } from "@/hooks/useAsync";
import type { Project, Subproject } from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface SidebarProps {
  onNavigateProfile: () => void;
  onNavigate?: () => void;
}

export function Sidebar({ onNavigateProfile, onNavigate }: SidebarProps) {
  const {
    activeProjectId,
    activeSubprojectId,
    setActiveProjectId,
    setActiveSubprojectId,
    confirmLeaveKnowledge,
  } = useWorkspace();
  const { user, logout } = useAuth();

  const [filter, setFilter] = useState("");
  const projects = useAsync<Project[]>(() => listProjects(), [], {
    cacheKey: "projects",
  });

  useLiveEvent((lastEvent) => {
    if (
      lastEvent.action === "SYNC_REQUIRED" ||
      lastEvent.action === "PROJECT_ACCESS_CHANGED" ||
      lastEvent.action === "PROJECT_CREATED" ||
      lastEvent.action === "PROJECT_DELETED"
    ) {
      projects.refetch();
    }
    // If the active project was deleted elsewhere, clear selection.
    if (
      lastEvent.action === "PROJECT_DELETED" &&
      lastEvent.entity_id === activeProjectId
    ) {
      setActiveProjectId(null);
    }
  });

  async function handleDeleteProject(project: Project) {
    if (
      !window.confirm(
        `Delete "${project.name}" and every subproject, ticket, and knowledge node underneath?`,
      )
    ) {
      return;
    }
    if (activeProjectId === project.id) setActiveProjectId(null);
    try {
      await deleteProject(project.id);
    } catch {
      projects.refetch();
    }
  }

  // Default-select the first project once data arrives.
  useEffect(() => {
    if (activeProjectId == null && projects.data && projects.data.length > 0) {
      setActiveProjectId(projects.data[0].id, projects.data[0].name);
    }
  }, [activeProjectId, projects.data, setActiveProjectId]);

  const query = filter.trim().toLowerCase();
  const matches = (project: Project) =>
    !query || project.name.toLowerCase().includes(query);
  const hasMatches = projects.data?.some(matches);
  const hasShared = projects.data?.some(
    (p) => p.access_source === "project" && matches(p),
  );

  return (
    <aside className="flex h-full w-full min-w-0 flex-col border-r border-border bg-card">
      <header className="flex min-h-16 shrink-0 items-center border-b px-4 max-md:pr-14">
        <h1>
          <MouvadahLockup size="sm" />
        </h1>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
        <section>
          <div className="flex flex-wrap items-center justify-between px-1 pb-2 pt-3">
            <h2 className="text-sm font-semibold">Your projects</h2>
            <NewProjectButton
              onCreated={() => {
                setFilter("");
                projects.refetch();
              }}
            />
          </div>
          {((projects.data?.length ?? 0) >= 8 || filter) && (
            <div className="sticky top-0 z-10 bg-card py-2">
              <Search
                className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                className="h-10 bg-background pl-8 md:h-8 md:text-sm"
                aria-label="Filter projects"
                placeholder="Filter projects"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </div>
          )}
          {projects.loading && !projects.data && (
            <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Loading…
            </div>
          )}
          {projects.error && (
            <p className="px-2 py-2 text-xs text-destructive" role="alert">
              {projects.error.message}{" "}
              <button
                type="button"
                className="underline"
                onClick={projects.refetch}
              >
                Retry
              </button>
            </p>
          )}
          {projects.data?.length === 0 && !projects.loading && (
            <p className="px-2 py-2 text-xs text-muted-foreground">
              No projects yet. Create one to begin.
            </p>
          )}
          {query &&
            projects.data &&
            projects.data.length > 0 &&
            !hasMatches && (
              <p
                className="px-2 py-2 text-sm text-muted-foreground"
                role="status"
              >
                No matching projects.
              </p>
            )}
          {(["workspace", "project"] as const).map((source) => (
            <div key={source}>
              {source === "project" && hasShared && (
                <h2 className="mb-2 mt-5 px-1 text-sm font-semibold">
                  Shared with me
                </h2>
              )}
              <ul className="space-y-1">
                {projects.data
                  ?.filter((project) => project.access_source === source)
                  .map((project) => (
                    <li key={project.id} hidden={!matches(project)}>
                      <div
                        className={cn(
                          "group flex items-center gap-1 rounded-md pr-1 transition-colors",
                          activeProjectId === project.id
                            ? "bg-accent font-semibold text-accent-foreground"
                            : "hover:bg-accent/50",
                        )}
                      >
                        <button
                          aria-current={
                            activeProjectId === project.id ? "true" : undefined
                          }
                          className="flex min-h-11 min-w-0 flex-1 scroll-mt-16 items-center gap-2 px-2 py-2 text-left text-sm md:min-h-0"
                          onClick={() => {
                            setActiveProjectId(project.id, project.name);
                            onNavigate?.();
                          }}
                          title={project.name}
                        >
                          {activeProjectId === project.id ? (
                            <FolderOpen
                              className="h-4 w-4 shrink-0 text-status-review-foreground"
                              aria-hidden
                            />
                          ) : (
                            <Folder
                              className="h-4 w-4 shrink-0 text-muted-foreground"
                              aria-hidden
                            />
                          )}
                          <span className="line-clamp-2 [overflow-wrap:anywhere]">
                            {project.name}
                          </span>
                        </button>
                        {project.can_delete_project && (
                          <button
                            type="button"
                            className="h-11 w-11 shrink-0 rounded text-muted-foreground opacity-60 transition-opacity hover:bg-destructive/20 hover:text-destructive md:h-7 md:w-7 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                            aria-label={`Delete ${project.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteProject(project);
                            }}
                          >
                            <Trash2 className="mx-auto h-3 w-3" />
                          </button>
                        )}
                      </div>
                      {activeProjectId === project.id && (
                        <SubprojectList
                          canEdit={project.can_edit}
                          projectId={project.id}
                          activeSubprojectId={activeSubprojectId}
                          onSelect={setActiveSubprojectId}
                          onNavigate={onNavigate}
                        />
                      )}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </section>
      </div>

      <footer className="shrink-0 border-t px-3 py-3">
        <a
          href="https://github.com/andrewb1234/mouvadah"
          target="_blank"
          rel="noreferrer"
          className="focus-ring mb-2 inline-flex min-h-9 items-center gap-2 rounded-sm px-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Github className="h-3.5 w-3.5" aria-hidden="true" />
          Source code
        </a>
        <div className="flex items-center gap-2">
          {user?.avatar_url ? (
            <img
              src={user.avatar_url}
              alt={user.name}
              className="h-7 w-7 rounded-full"
            />
          ) : (
            <div className="flex h-7 w-7 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-foreground">
              {user?.name?.charAt(0).toUpperCase() ?? "?"}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium">{user?.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {user?.email}
            </p>
          </div>
          <button
            type="button"
            className="h-11 w-11 shrink-0 rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:h-7 md:w-7"
            aria-label="Profile & settings"
            onClick={() => {
              if (!confirmLeaveKnowledge()) return;
              onNavigate?.();
              onNavigateProfile();
            }}
          >
            <Settings className="mx-auto h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="h-11 w-11 shrink-0 rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:h-7 md:w-7"
            aria-label="Sign out"
            onClick={() => {
              if (confirmLeaveKnowledge()) void logout();
            }}
          >
            <LogOut className="mx-auto h-3.5 w-3.5" />
          </button>
        </div>
      </footer>
    </aside>
  );
}

function SubprojectList({
  canEdit,
  projectId,

  activeSubprojectId,
  onSelect,
  onNavigate,
}: {
  canEdit: boolean;
  projectId: number;

  activeSubprojectId: number | null;
  onSelect: (id: number | null, name?: string | null) => void;
  onNavigate?: () => void;
}) {
  const subprojects = useAsync<Subproject[]>(
    () => listSubprojects(projectId),
    [projectId],
    { cacheKey: `projects:${projectId}:subprojects` },
  );

  useLiveEvent((lastEvent) => {
    if (
      lastEvent.action === "SYNC_REQUIRED" ||
      (lastEvent.parent_id === projectId &&
        (lastEvent.action === "SUBPROJECT_CREATED" ||
          lastEvent.action === "SUBPROJECT_UPDATED" ||
          lastEvent.action === "SUBPROJECT_DELETED"))
    ) {
      subprojects.refetch();
    }
    if (
      lastEvent.action === "SUBPROJECT_DELETED" &&
      lastEvent.entity_id === activeSubprojectId
    ) {
      onSelect(null);
    }
  });

  useEffect(() => {
    if (
      activeSubprojectId != null &&
      subprojects.data &&
      !subprojects.data.some(
        (subproject) => subproject.id === activeSubprojectId,
      )
    ) {
      onSelect(null);
    }
  }, [activeSubprojectId, subprojects.data, onSelect]);

  async function handleDelete(sub: Subproject) {
    if (
      !window.confirm(`Delete subproject "${sub.name}" and all of its tickets?`)
    ) {
      return;
    }
    if (activeSubprojectId === sub.id) onSelect(null);
    try {
      await deleteSubproject(sub.id);
    } catch {
      subprojects.refetch();
    }
  }

  return (
    <div className="mb-3 ml-4 mt-1 border-l border-border pl-2">
      <div className="mb-1 flex flex-wrap items-center justify-between pl-1">
        <span className="text-xs font-medium text-muted-foreground">
          Subprojects
        </span>
        {canEdit && (
          <NewSubprojectButton
            projectId={projectId}
            onCreated={subprojects.refetch}
          />
        )}
      </div>
      {subprojects.error && (
        <p className="px-1 py-2 text-xs text-destructive" role="alert">
          {subprojects.error.message}{" "}
          <button
            type="button"
            className="underline"
            onClick={subprojects.refetch}
          >
            Retry
          </button>
        </p>
      )}
      {subprojects.loading && !subprojects.data && (
        <p className="px-1 py-2 text-xs text-muted-foreground" role="status">
          Loading…
        </p>
      )}
      <ul className="space-y-0.5">
        {subprojects.data?.map((sub) => (
          <li key={sub.id}>
            <div
              className={cn(
                "group flex items-center rounded-md pr-1 transition-colors",
                activeSubprojectId === sub.id
                  ? "bg-primary/10 text-foreground"
                  : "text-foreground/90 hover:bg-accent/40",
              )}
            >
              <button
                className="flex min-h-11 min-w-0 flex-1 scroll-mt-16 items-center gap-2 px-1 py-1 text-left text-sm md:min-h-8"
                onClick={() => {
                  onSelect(sub.id, sub.name);
                  onNavigate?.();
                }}
                title={sub.name}
                aria-label={`${sub.name} ${sub.status.slice(0, 4)}`}
                aria-current={
                  activeSubprojectId === sub.id ? "page" : undefined
                }
              >
                <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="line-clamp-2 [overflow-wrap:anywhere]">
                    {sub.name}
                  </span>
                  <span className="block text-xs capitalize text-muted-foreground">
                    {sub.status.toLowerCase()}
                  </span>
                </span>
              </button>
              {canEdit && (
                <button
                  type="button"
                  className="h-11 w-11 shrink-0 rounded text-muted-foreground opacity-60 transition-opacity hover:bg-destructive/20 hover:text-destructive md:h-6 md:w-6 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                  aria-label={`Delete ${sub.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDelete(sub);
                  }}
                >
                  <Trash2 className="mx-auto h-3 w-3" />
                </button>
              )}
            </div>
          </li>
        ))}
        {subprojects.data?.length === 0 && (
          <li className="px-2 py-1 text-[11px] text-muted-foreground">
            None yet.
          </li>
        )}
      </ul>
    </div>
  );
}

function NewProjectButton({ onCreated }: { onCreated: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await createProject({
        name: name.trim(),
        description: desc.trim() || undefined,
      });
      setName("");
      setDesc("");
      setExpanded(false);
      onCreated();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Project creation failed.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (!expanded) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11 md:h-8 md:w-8"
        onClick={() => setExpanded(true)}
        aria-label="New project"
      >
        <FolderPlus className="h-3.5 w-3.5" />
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="mt-2 w-full space-y-2 text-xs">
      <Input
        autoFocus
        aria-label="Project name"
        placeholder="Project name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="h-8 text-xs"
      />
      <Textarea
        aria-label="Project description"
        placeholder="Description (optional)"
        value={desc}
        onChange={(e) => setDesc(e.target.value)}
        className="min-h-[60px] text-sm"
      />
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setExpanded(false)}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "…" : "Create"}
        </Button>
      </div>
    </form>
  );
}

function NewSubprojectButton({
  projectId,
  onCreated,
}: {
  projectId: number;
  onCreated: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [name, setName] = useState("");
  const [brief, setBrief] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await createSubproject(projectId, {
        name: name.trim(),
        context_brief: brief.trim(),
      });
      setName("");
      setBrief("");
      setExpanded(false);
      onCreated();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Subproject creation failed.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (!expanded) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className="h-11 w-11 md:h-8 md:w-8"
        onClick={() => setExpanded(true)}
        aria-label="New subproject"
      >
        <Plus className="h-3 w-3" />
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="my-2 w-full space-y-2 text-xs">
      <Input
        autoFocus
        aria-label="Subproject name"
        placeholder="Subproject"
        value={name}
        onChange={(e) => setName(e.target.value)}
        className="h-7 text-xs"
      />
      <Textarea
        aria-label="Subproject context brief"
        placeholder="Context brief for the agent"
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        className="min-h-[60px] text-xs"
      />
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setExpanded(false)}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "…" : "Add"}
        </Button>
      </div>
    </form>
  );
}
