"""Query budgets for the authenticated workspace, excluding authentication."""

from datetime import timedelta

from sqlalchemy import delete, event

from api.authorization import project_read
from api.models.entities import (
    AgentSession,
    Project,
    ProjectMembership,
    Subproject,
    Ticket,
    TicketDependency,
    Workspace,
    WorkspaceMembership,
)
from api.models.enums import TicketStatus, WorkspaceRole
from api.routes import projects as project_routes
from api.utils.time import utcnow


def _get(client, engine, path, *, budget):
    statements = []

    def record(conn, cursor, statement, *args):
        statements.append(statement)

    event.listen(engine, "before_cursor_execute", record)
    try:
        response = client.get(f"/api/v1/{path}")
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert response.status_code == 200, response.text
    assert len(statements) <= budget
    return response.json()


def test_project_list_matches_individual_access_in_one_query(
    client, engine, session, test_user
):
    shared = Workspace(name="Shared", slug="shared")
    other = Workspace(name="Other", slug="other")
    session.add_all([shared, other])
    session.flush()
    session.add(
        WorkspaceMembership(
            workspace_id=shared.id, user_id=test_user.id, role=WorkspaceRole.VIEWER
        )
    )
    projects = [Project(name=f"P{i}", workspace_id=shared.id) for i in range(30)]
    projects.append(Project(name="Guest", workspace_id=other.id))
    session.add_all(projects)
    session.add(Project(name="Invisible", workspace_id=other.id))
    session.flush()
    for project, role in [(projects[0], "EDITOR"), (projects[-1], "VIEWER")]:
        session.add(
            ProjectMembership(
                project_id=project.id,
                user_id=test_user.id,
                role=role,
                created_by_user_id=test_user.id,
            )
        )
    session.commit()

    expected = [
        project_read(session, test_user, project).model_dump(mode="json")
        for project in projects
    ]
    rows = _get(client, engine, "projects", budget=1)
    assert rows == expected
    assert rows[0]["can_edit"] and rows[0]["can_leave"]
    assert rows[0]["effective_role"] == "EDITOR"
    assert rows[0]["access_source"] == "workspace"
    assert not rows[0]["can_manage_access"] and not rows[0]["can_delete_project"]
    assert rows[1]["effective_role"] == "VIEWER" and not rows[1]["can_leave"]
    assert not rows[-1]["can_edit"] and rows[-1]["can_leave"]
    assert rows[-1]["access_source"] == "project"


def test_tied_creation_times_have_stable_project_and_handoff_order(
    client, session, test_user
):
    workspaces = [Workspace(name=str(i), slug=f"ties-{i}") for i in range(2)]
    session.add_all(workspaces)
    session.flush()
    for workspace in workspaces:
        session.add(WorkspaceMembership(workspace_id=workspace.id, user_id=test_user.id))
    now = utcnow()
    projects = [
        Project(name=f"P{i}", workspace_id=workspaces[i % 2].id, created_at=now)
        for i in range(3)
    ]
    session.add_all(projects)
    session.flush()
    handoffs = [
        AgentSession(
            project_id=projects[0].id,
            started_at=now,
            handoff_note=f"Note {i}",
            status="ENDED",
        )
        for i in range(6)
    ]
    session.add_all(handoffs)
    session.commit()
    listed = client.get("/api/v1/projects").json()
    assert [row["id"] for row in listed] == [p.id for p in projects]
    summary = client.get(f"/api/v1/projects/{projects[0].id}/control-room").json()
    assert [row["id"] for row in summary["resumable_sessions"]] == [
        item.id for item in reversed(handoffs[-4:])
    ]


def test_control_room_rechecks_guest_access_after_reads(
    client, session, test_user, monkeypatch
):
    workspace = Workspace(name="Shared", slug="shared")
    session.add(workspace)
    session.flush()
    project = Project(name="Shared", workspace_id=workspace.id)
    session.add(project)
    session.flush()
    session.add(
        ProjectMembership(
            project_id=project.id, user_id=test_user.id, created_by_user_id=test_user.id
        )
    )
    session.commit()

    original = project_routes._control_room_ticket_refs

    def revoke_after_final_read(db, project_id, **kwargs):
        refs = original(db, project_id, **kwargs)
        if not kwargs.get("blocked_first"):
            # Simulate a just-visible revocation without timing-dependent threads.
            db.execute(
                delete(ProjectMembership).where(
                    ProjectMembership.project_id == project_id,
                    ProjectMembership.user_id == test_user.id,
                )
            )
        return refs

    monkeypatch.setattr(
        project_routes, "_control_room_ticket_refs", revoke_after_final_read
    )
    response = client.get(f"/api/v1/projects/{project.id}/control-room")
    assert response.status_code == 404


def test_deleting_workspace_hides_inherited_and_direct_projects(
    client, session, test_user
):
    now = utcnow()
    workspace = Workspace(
        name="Retired",
        slug="retired",
        deletion_requested_at=now,
        deletion_requested_by=test_user.id,
        deletion_export_sha256="a" * 64,
        purge_after=now + timedelta(days=1),
    )
    session.add(workspace)
    session.flush()
    session.add(WorkspaceMembership(workspace_id=workspace.id, user_id=test_user.id))
    project = Project(name="Private", workspace_id=workspace.id)
    session.add(project)
    session.flush()
    session.add(
        ProjectMembership(
            project_id=project.id, user_id=test_user.id, created_by_user_id=test_user.id
        )
    )
    session.commit()
    assert client.get("/api/v1/projects").json() == []
    for suffix in ("", "/control-room", "/knowledge?outline=true"):
        assert client.get(f"/api/v1/projects/{project.id}{suffix}").status_code == 404


def test_control_room_and_ready_queue_have_bounded_cost(client, engine, session):
    project_id = client.post("/api/v1/projects", json={"name": "Planner"}).json()["id"]
    queue = Subproject(project_id=project_id, name="Queue")
    upstream = Subproject(project_id=project_id, name="Upstream")
    session.add_all([queue, upstream])
    session.flush()
    done = Ticket(subproject_id=upstream.id, title="Done", status=TicketStatus.DONE)
    pending = Ticket(subproject_id=upstream.id, title="Pending")
    waiting = [Ticket(subproject_id=queue.id, title=str(i)) for i in range(30)]
    session.add_all([done, pending, *waiting])
    session.flush()
    for ticket in waiting:
        session.add(TicketDependency(ticket_id=ticket.id, depends_on_ticket_id=done.id))
    session.add(
        TicketDependency(ticket_id=waiting[0].id, depends_on_ticket_id=pending.id)
    )
    session.commit()

    summary = _get(client, engine, f"projects/{project_id}/control-room", budget=8)
    assert summary["ticket_status_counts"]["TODO"] == 31
    assert summary["ticket_status_counts"]["DONE"] == 1
    data = _get(client, engine, f"subprojects/{queue.id}?ready=true", budget=7)
    assert [t["id"] for t in data["tickets"]] == [t.id for t in waiting[1:]]
    assert data["tickets"][0]["depends_on_refs"][0]["subproject_name"] == "Upstream"
