"""Knowledge tree: CRUD, tree integrity, SSE, and agent outline."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier

import pytest
from fastapi import HTTPException, Request
from sqlalchemy import create_engine, event
from sqlmodel import Session, SQLModel, select

from api.events import Event, get_broadcaster
from api.models.entities import (
    KnowledgeNode,
    KnowledgeProposal,
    Project,
    User,
    Workspace,
    WorkspaceMembership,
)
from api.models.enums import SSEAction, WorkspaceRole
from api.routes.knowledge import (
    create_knowledge_node,
    delete_knowledge_node,
    update_knowledge_node,
)
from api.routes.proposals import review_proposal
from api.schemas import KnowledgeNodeCreate, KnowledgeNodeUpdate, KnowledgeProposalReview


def _new_project(client, headers=None) -> int:
    return client.post("/api/v1/projects", json={"name": "P"}, headers=headers).json()["id"]


def test_knowledge_node_crud_roundtrip(client):
    project_id = _new_project(client)

    created = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "README.md",
            "node_type": "RAW",
            "content": "# Taskable\n\nshared state machine...",
            "source_refs": ["/absolute/path/README.md"],
        },
    )
    assert created.status_code == 201
    node = created.json()
    assert node["project_id"] == project_id
    assert node["parent_id"] is None
    assert node["node_type"] == "RAW"
    assert node["source_refs"] == ["/absolute/path/README.md"]
    assert node["created_by"] == "HUMAN"  # no bearer → tagged as human

    listed = client.get(f"/api/v1/projects/{project_id}/knowledge").json()
    assert [n["id"] for n in listed] == [node["id"]]

    fetched = client.get(f"/api/v1/knowledge/{node['id']}").json()
    assert fetched["content"].startswith("# Taskable")

    patched = client.patch(
        f"/api/v1/knowledge/{node['id']}",
        json={"title": "README (v2)", "node_type": "SUMMARY"},
    )
    assert patched.status_code == 200
    assert patched.json()["title"] == "README (v2)"
    assert patched.json()["node_type"] == "SUMMARY"

    deleted = client.delete(f"/api/v1/knowledge/{node['id']}")
    assert deleted.status_code == 204
    assert client.get(f"/api/v1/knowledge/{node['id']}").status_code == 404


def test_project_scope_rejects_wrong_node_even_with_access_to_both(client):
    project_id = _new_project(client)
    other_id = _new_project(client)
    node = client.post(
        f"/api/v1/projects/{project_id}/knowledge", json={"title": "Private"}
    ).json()
    path = f"/api/v1/knowledge/{node['id']}"
    wrong = f"{path}?project_id={other_id}"
    assert client.get(wrong).status_code == 404
    assert client.patch(wrong, json={"title": "Wrong"}).status_code == 404
    assert client.delete(wrong).status_code == 404
    right = f"{path}?project_id={project_id}"
    assert client.get(right).json() == node
    assert client.delete(right).status_code == 204


def test_conditional_patch_rejects_stale_version_without_event(client, monkeypatch):
    project_id = _new_project(client)
    node = client.post(
        f"/api/v1/projects/{project_id}/knowledge", json={"title": "Original"}
    ).json()
    path = f"/api/v1/knowledge/{node['id']}?project_id={project_id}"
    published = []

    async def capture(message):
        published.append(message)

    monkeypatch.setattr(get_broadcaster(), "publish", capture)
    token = {"expected_updated_at": node["updated_at"]}
    assert client.patch(path, json=token).status_code == 400
    future = {"expected_updated_at": "9999-12-31T23:59:59.999999", "content": "Future"}
    assert client.patch(path, json=future).status_code == 409
    saved = client.patch(path, json={**token, "content": "First"})
    assert saved.status_code == 200
    assert saved.json()["updated_at"] != node["updated_at"]
    stale = client.patch(path, json={**token, "content": "Stale"})
    assert stale.status_code == 409
    assert client.get(path).json() == saved.json()
    assert len(published) == 1
    assert client.patch(path, json={"title": "Legacy writer"}).status_code == 200
    latest = {"expected_updated_at": saved.json()["updated_at"], "content": "Late"}
    assert client.patch(path, json=latest).status_code == 409


def test_correction_requires_the_original_parent_revision(client):
    project_id = _new_project(client)
    tree = f"/api/v1/projects/{project_id}/knowledge"
    parent = client.post(tree, json={"title": "Original"}).json()
    path = f"/api/v1/knowledge/{parent['id']}"
    assert client.delete(path).status_code == 204
    new = client.post(tree, json={"title": "Replacement"}).json()
    assert new["id"] == parent["id"]
    payload = {
        "title": "Correction",
        "parent_id": parent["id"],
        "expected_parent_updated_at": parent["updated_at"],
    }
    assert client.post(tree, json=payload).status_code == 409
    assert client.get(tree).json() == [new]
    payload["expected_parent_updated_at"] = new["updated_at"]
    assert client.post(tree, json=payload).status_code == 201


def test_stale_delete_preserves_reused_node_and_descendants(client, monkeypatch):
    project_id = _new_project(client)
    tree = f"/api/v1/projects/{project_id}/knowledge"
    original = client.post(tree, json={"title": "Old"}).json()
    path = f"/api/v1/knowledge/{original['id']}"
    assert client.delete(path).status_code == 204
    # SQLite may reuse the highest deleted integer primary key.
    replacement = client.post(
        tree, json={"title": "New", "source_refs": ["file:brief"]}
    ).json()
    assert original["id"] == replacement["id"]
    child = client.post(
        tree,
        json={
            "title": "Child",
            "parent_id": replacement["id"],
            "source_refs": [f"node:{replacement['id']}"],
        },
    ).json()
    published = []

    async def capture(message):
        published.append(message)

    monkeypatch.setattr(get_broadcaster(), "publish", capture)
    params = {"project_id": project_id, "expected_updated_at": original["updated_at"]}
    assert client.delete(path, params=params).status_code == 409
    assert client.get(tree).json() == [replacement, child]
    assert not published

    params["expected_updated_at"] = replacement["updated_at"] + "Z"
    assert client.delete(path, params=params).status_code == 204
    assert client.get(tree).json() == []
    assert [message.action for message in published] == [SSEAction.KNOWLEDGE_NODE_DELETED]


def _race_fixture(engine, monkeypatch):
    with Session(engine) as session:
        user = User(google_id="race", email="race@example.test", name="Race")
        workspace = Workspace(name="Race", slug="race")
        session.add_all([user, workspace])
        session.flush()
        project = Project(name="Race", workspace_id=workspace.id)
        session.add_all([
            project,
            WorkspaceMembership(
                workspace_id=workspace.id, user_id=user.id, role=WorkspaceRole.OWNER
            ),
        ])
        session.flush()
        node = KnowledgeNode(project_id=project.id, title="Race")
        session.add(node)
        session.flush()
        uid, nid, pid, version = user.id, node.id, project.id, node.updated_at
        session.commit()

    async def publish(message):
        pass

    monkeypatch.setattr(get_broadcaster(), "publish", publish)
    return uid, nid, pid, version


def exercise_concurrent_node_updates(engine, monkeypatch):
    uid, nid, _, version = _race_fixture(engine, monkeypatch)
    start = Barrier(2)

    def save(content):
        with Session(engine) as session:
            actor = session.get(User, uid)
            # Both callers see the same version before either attempts the write.
            current = session.get(KnowledgeNode, nid)
            assert current.updated_at == version
            payload = KnowledgeNodeUpdate(expected_updated_at=version, content=content)
            start.wait(timeout=10)
            try:
                asyncio.run(update_knowledge_node(nid, payload, session, actor))
                return 200
            except HTTPException as error:
                return error.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(save, ["one", "two"]))
    assert sorted(results) == [200, 409]
    with Session(engine) as session:
        assert session.get(KnowledgeNode, nid).content == ["one", "two"][results.index(200)]


def exercise_delayed_node_write(engine, monkeypatch, action):
    """Start a competing write while a conditional edit holds the write lock."""
    uid, nid, pid, version = _race_fixture(engine, monkeypatch)
    monkeypatch.setattr("api.routes.knowledge.utcnow", lambda: version)
    monkeypatch.setattr("api.routes.proposals.utcnow", lambda: version)
    monkeypatch.setattr("api.utils.time.utcnow", lambda: version)
    edit_applied = Barrier(2, timeout=10)
    second_write = Barrier(2, timeout=10)

    def first_edit():
        with Session(engine) as writer:
            @event.listens_for(writer, "before_commit")
            def hold_edit(session):
                edit_applied.wait()
                second_write.wait()

            payload = KnowledgeNodeUpdate(expected_updated_at=version, content="First")
            return asyncio.run(update_knowledge_node(nid, payload, writer, writer.get(User, uid)))

    with Session(engine) as queued:
        actor = queued.get(User, uid)
        if action == "proposal":
            proposal = KnowledgeProposal(node_id=nid, proposed_changes={"title": "Later"})
            queued.add(proposal)
            queued.commit()
        # Hold this object strongly so the session really retains its old snapshot
        # (require_knowledge_node also reads the node before the workspace lock).
        stale = queued.get(KnowledgeNode, nid)

        # PostgreSQL blocks on the workspace lock; SQLite on its first UPDATE.
        waiting = True

        @event.listens_for(queued.connection(), "before_cursor_execute")
        def on_contending_write(conn, cursor, statement, params, context, many):
            nonlocal waiting
            if waiting and (context.isupdate or "FOR UPDATE" in statement):
                waiting = False
                second_write.wait()

        with ThreadPoolExecutor(max_workers=1) as pool:
            edit = pool.submit(first_edit)
            edit_applied.wait()
            assert stale.updated_at == version
            if action in ("delete", "correction"):
                with pytest.raises(HTTPException) as rejected:
                    if action == "delete":
                        asyncio.run(delete_knowledge_node(nid, queued, actor, pid, version))
                    else:
                        payload = KnowledgeNodeCreate(
                            title="Correction",
                            parent_id=nid,
                            expected_parent_updated_at=version,
                        )
                        request = Request({"type": "http"})
                        asyncio.run(create_knowledge_node(pid, payload, queued, request, actor))
                assert rejected.value.status_code == 409
            elif action == "proposal":
                review = KnowledgeProposalReview(action="accept")
                with pytest.raises(HTTPException) as rejected:
                    asyncio.run(review_proposal(proposal.id, review, queued, actor))
                assert rejected.value.status_code == 409
            else:
                asyncio.run(
                    update_knowledge_node(
                        nid, KnowledgeNodeUpdate(title="Later"), queued, actor
                    )
                )
            saved = edit.result(timeout=10)
            assert saved.updated_at > version

    with Session(engine) as reader:
        node = reader.exec(select(KnowledgeNode)).one()
        assert node.id == nid and node.content == "First"
        if action == "proposal":
            assert reader.exec(select(KnowledgeProposal)).one().status == "PENDING"
            assert node.title == "Race"
        if action in ("delete", "correction", "proposal"):
            assert node.updated_at == saved.updated_at
            return
        assert node.title == "Later"
        assert node.updated_at > saved.updated_at
        with pytest.raises(HTTPException) as conflict:
            late = KnowledgeNodeUpdate(expected_updated_at=saved.updated_at, title="Stale")
            asyncio.run(update_knowledge_node(nid, late, reader, reader.get(User, uid)))
        assert conflict.value.status_code == 409


@pytest.fixture
def node_engine(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'nodes.db'}")
    try:
        SQLModel.metadata.create_all(engine)
        yield engine
    finally:
        engine.dispose()


def test_concurrent_node_updates(node_engine, monkeypatch):
    exercise_concurrent_node_updates(node_engine, monkeypatch)


@pytest.mark.parametrize("action", ["legacy", "proposal", "delete", "correction"])
def test_delayed_node_write(node_engine, monkeypatch, action):
    exercise_delayed_node_write(node_engine, monkeypatch, action)


def test_outline_omits_heavy_columns_and_preserves_history_filter(client, engine):
    path = f"/api/v1/projects/{_new_project(client)}/knowledge"
    parent = client.post(
        path,
        json={"title": "Root", "content": "x" * 50_000, "source_refs": ["node:2"]},
    ).json()
    child = client.post(
        path,
        json={"title": "History", "parent_id": parent["id"], "content": "Old text"},
    ).json()
    assert client.patch(
        f"/api/v1/knowledge/{child['id']}", json={"status": "STALE"}
    ).status_code == 200
    full = client.get(f"{path}?include_stale=true").json()
    assert full[0] == parent
    assert full[1]["content"] == "Old text"
    expected = [
        {key: value for key, value in row.items() if key not in {"content", "source_refs"}}
        for row in full
    ]
    queries = []

    def capture(conn, cursor, statement, *args):
        if "knowledgenode" in statement.lower():
            queries.append(statement.lower())

    event.listen(engine, "before_cursor_execute", capture)
    try:
        response = client.get(f"{path}?include_stale=true&outline=true")
        agent_map = client.get(f"/api/v1/agent/projects/{parent['project_id']}/knowledge")
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert response.json() == expected
    assert "[refs: node:2]" in agent_map.text
    assert len(queries) == 2
    assert "content" not in queries[1] and "source_refs" in queries[1]
    assert "content" not in queries[0] and "source_refs" not in queries[0]
    assert client.get(f"{path}?outline=true").json() == expected[:1]
    assert client.get(path).json() == [parent]


def test_knowledge_node_tree_hierarchy(client):
    project_id = _new_project(client)

    parent = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={"title": "Architecture overview", "node_type": "SUMMARY"},
    ).json()

    child_a = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "api/main.py",
            "node_type": "RAW",
            "parent_id": parent["id"],
        },
    ).json()
    child_b = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "api/routes/projects.py",
            "node_type": "RAW",
            "parent_id": parent["id"],
        },
    ).json()

    nodes = client.get(f"/api/v1/projects/{project_id}/knowledge").json()
    parent_ids = {n["id"]: n["parent_id"] for n in nodes}
    assert parent_ids[child_a["id"]] == parent["id"]
    assert parent_ids[child_b["id"]] == parent["id"]

    # Deleting the parent cascades to its children.
    assert client.delete(f"/api/v1/knowledge/{parent['id']}").status_code == 204
    remaining = client.get(f"/api/v1/projects/{project_id}/knowledge").json()
    assert remaining == []


def test_knowledge_node_parent_must_be_same_project(client):
    p1 = _new_project(client)
    p2 = _new_project(client)
    foreign = client.post(
        f"/api/v1/projects/{p1}/knowledge",
        json={"title": "Foreign"},
    ).json()

    response = client.post(
        f"/api/v1/projects/{p2}/knowledge",
        json={"title": "Child", "parent_id": foreign["id"]},
    )
    assert response.status_code == 400
    assert "does not exist" in response.json()["detail"]


def test_knowledge_node_parent_cycle_rejected(client):
    project_id = _new_project(client)
    a = client.post(
        f"/api/v1/projects/{project_id}/knowledge", json={"title": "A"}
    ).json()
    b = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={"title": "B", "parent_id": a["id"]},
    ).json()

    # Trying to set A.parent = B would form a cycle A→B→A.
    response = client.patch(
        f"/api/v1/knowledge/{a['id']}",
        json={"parent_id": b["id"]},
    )
    assert response.status_code == 400
    assert "cycle" in response.json()["detail"]


def test_knowledge_mutations_emit_sse_events(client):
    project_id = _new_project(client)

    captured: list[Event] = []
    broadcaster = get_broadcaster()
    original_publish = broadcaster.publish

    async def capturing(event: Event) -> None:
        captured.append(event)
        await original_publish(event)

    broadcaster.publish = capturing  # type: ignore[assignment]
    try:
        node = client.post(
            f"/api/v1/projects/{project_id}/knowledge",
            json={"title": "A"},
        ).json()
        client.patch(
            f"/api/v1/knowledge/{node['id']}", json={"content": "hello"}
        )
        client.delete(f"/api/v1/knowledge/{node['id']}")
    finally:
        broadcaster.publish = original_publish  # type: ignore[assignment]

    actions = [event.action for event in captured]
    assert SSEAction.KNOWLEDGE_NODE_CREATED in actions
    assert SSEAction.KNOWLEDGE_NODE_UPDATED in actions
    assert SSEAction.KNOWLEDGE_NODE_DELETED in actions


def test_agent_knowledge_map_is_hierarchical(client, agent_headers):
    project_id = _new_project(client)
    parent = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={"title": "Stack", "node_type": "SUMMARY"},
    ).json()
    child = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "README.md",
            "node_type": "RAW",
            "parent_id": parent["id"],
            "source_refs": ["/abs/README.md"],
        },
    ).json()

    response = client.get(
        f"/api/v1/agent/projects/{project_id}/knowledge",
        headers=agent_headers,
    )
    assert response.status_code == 200
    body = response.text
    # Parent line precedes (and is outdented relative to) child line.
    parent_line = f"- [SUMMARY #{parent['id']}] Stack"
    child_line = f"  - [RAW #{child['id']}] README.md"
    assert parent_line in body
    assert child_line in body
    assert body.index(parent_line) < body.index(child_line)
    assert "/abs/README.md" in body


def test_agent_knowledge_node_read_requires_bearer(enforce_auth_client, agent_headers):
    project_id = _new_project(enforce_auth_client, agent_headers)
    node = enforce_auth_client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={"title": "N", "content": "body text"},
        headers=agent_headers,
    ).json()

    assert enforce_auth_client.get(f"/api/v1/agent/knowledge/{node['id']}").status_code == 401

    response = enforce_auth_client.get(
        f"/api/v1/agent/knowledge/{node['id']}",
        headers=agent_headers,
    )
    assert response.status_code == 200
    assert "body text" in response.text


def test_agent_endpoint_tags_created_by_agent(client, agent_headers):
    project_id = _new_project(client)
    node = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={"title": "Agent-authored"},
        headers=agent_headers,
    ).json()
    assert node["created_by"] == "AGENT"


def test_context_trail_finds_relevant_branch_and_load_order(client):
    project_id = _new_project(client)
    root = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "Game systems",
            "node_type": "SUMMARY",
            "content": "Top-level gameplay architecture and subsystem map.",
        },
    ).json()
    battle = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "Battle system",
            "node_type": "SUMMARY",
            "parent_id": root["id"],
            "content": "Use this when working on combat UI, turn order, damage preview, or status effects.",
        },
    ).json()
    damage = client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "Damage formula",
            "node_type": "RAW",
            "parent_id": battle["id"],
            "content": "Battle damage preview uses attack minus defense with elemental modifiers.",
            "source_refs": ["game/battle/damage.ts"],
        },
    ).json()
    client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "Save system",
            "node_type": "SUMMARY",
            "parent_id": root["id"],
            "content": "Save files, checkpoints, and profile slots.",
        },
    )

    response = client.get(
        f"/api/v1/projects/{project_id}/knowledge/context-trail",
        params={"query": "battle damage component"},
    )
    assert response.status_code == 200
    body = response.json()

    load_ids = [node["id"] for node in body["load_order"]]
    assert root["id"] in load_ids
    assert battle["id"] in load_ids
    assert any(item["id"] == damage["id"] for item in body["items"])

    battle_item = next(item for item in body["items"] if item["id"] == battle["id"])
    assert [part["title"] for part in battle_item["path"]] == [
        "Game systems",
        "Battle system",
    ]
    assert any(child["id"] == damage["id"] for child in battle_item["children"])


def test_agent_context_trail_requires_bearer_and_returns_markdown(
    enforce_auth_client, agent_headers
):
    project_id = _new_project(enforce_auth_client, agent_headers)
    node = enforce_auth_client.post(
        f"/api/v1/projects/{project_id}/knowledge",
        json={
            "title": "Battle component",
            "node_type": "SUMMARY",
            "content": "The battle component renders turn order and damage preview.",
        },
        headers=agent_headers,
    ).json()

    url = f"/api/v1/agent/projects/{project_id}/context-trail"
    assert enforce_auth_client.get(url, params={"query": "battle"}).status_code == 401

    response = enforce_auth_client.get(url, params={"query": "battle"}, headers=agent_headers)
    assert response.status_code == 200
    assert "Suggested load order" in response.text
    assert f"[SUMMARY #{node['id']}]" in response.text


def test_stale_proposal_needs_fresh_review_without_losing_newer_content(client, monkeypatch):
    project = _new_project(client)
    node = client.post(
        f"/api/v1/projects/{project}/knowledge",
        json={"title": "Node", "content": "Original"},
    ).json()
    path = f"/api/v1/knowledge/{node['id']}"
    proposal = client.post(
        f"{path}/proposals", json={"proposed_changes": {"content": "Proposal"}}
    ).json()
    review = f"/api/v1/knowledge/proposals/{proposal['id']}"
    newer = client.patch(path, json={"content": "Manual edit"}).json()
    published = []

    async def capture(event):
        published.append(event)

    monkeypatch.setattr(get_broadcaster(), "publish", capture)
    for extra in ({}, {"expected_updated_at": node["updated_at"]}):
        response = client.patch(review, json={"action": "accept", **extra})
        assert response.status_code == 409
        assert client.get(path).json() == newer
        assert client.get(f"{path}/proposals").json() == [proposal]
        assert not published

    accepted = client.patch(
        review, json={"action": "accept", "expected_updated_at": newer["updated_at"]}
    )
    assert accepted.status_code == 200
    assert accepted.json()["status"] == "ACCEPTED"
    applied = client.get(path).json()
    assert applied["content"] == "Proposal"
    assert applied["updated_at"] > newer["updated_at"]
    assert len(published) == 2


def test_legacy_fresh_accept_and_stale_reject_still_work(client, monkeypatch):
    project = _new_project(client)
    node = client.post(
        f"/api/v1/projects/{project}/knowledge", json={"title": "Original"}
    ).json()
    path = f"/api/v1/knowledge/{node['id']}"
    proposals = [
        client.post(
            f"{path}/proposals", json={"proposed_changes": {"title": name}}
        ).json()
        for name in ("Approved", "Rejected")
    ]
    frozen = datetime.fromisoformat(node["updated_at"])
    monkeypatch.setattr("api.routes.knowledge.utcnow", lambda: frozen)
    for proposal, action in zip(proposals, ["accept", "reject"]):
        response = client.patch(
            f"/api/v1/knowledge/proposals/{proposal['id']}", json={"action": action}
        )
        assert response.status_code == 200
    saved = client.get(path).json()
    assert saved["title"] == "Approved"
    assert saved["updated_at"] > node["updated_at"]


def exercise_opposing_proposal_decisions(engine, monkeypatch, winner):
    """Both sessions load PENDING before the first review commits."""
    uid, nid, _, version = _race_fixture(engine, monkeypatch)
    with Session(engine) as slow, Session(engine) as fast:
        proposal = KnowledgeProposal(node_id=nid, proposed_changes={"title": "Accepted"})
        slow.add(proposal)
        slow.commit()
        pid = proposal.id
        assert proposal.status == "PENDING"
        loser = "reject" if winner == "accept" else "accept"

        def decide(session, action):
            review = KnowledgeProposalReview(action=action, expected_updated_at=version)
            return asyncio.run(review_proposal(pid, review, session, session.get(User, uid)))

        decide(fast, winner)
        with pytest.raises(HTTPException) as conflict:
            decide(slow, loser)
        assert conflict.value.status_code == 409

    with Session(engine) as reader:
        expected = "ACCEPTED" if winner == "accept" else "REJECTED"
        assert reader.get(KnowledgeProposal, pid).status == expected
        assert reader.get(KnowledgeNode, nid).title == (
            "Accepted" if winner == "accept" else "Race"
        )


@pytest.mark.parametrize("winner", ["accept", "reject"])
def test_opposing_proposal_decisions(node_engine, monkeypatch, winner):
    exercise_opposing_proposal_decisions(node_engine, monkeypatch, winner)


@pytest.mark.parametrize("action", ["accept", "reject"])
def test_reused_proposal_id_cannot_review_replacement(client, action):
    def submit():
        project_id = _new_project(client)
        node = client.post(
            f"/api/v1/projects/{project_id}/knowledge", json={"title": "Target"}
        ).json()
        proposal = client.post(
            f"/api/v1/knowledge/{node['id']}/proposals",
            json={"proposed_changes": {"title": "Wrong review"}},
        ).json()
        return node, proposal

    original, old = submit()
    assert client.delete(f"/api/v1/knowledge/{original['id']}").status_code == 204
    node, replacement = submit()
    assert old["id"] == replacement["id"]
    path = f"/api/v1/knowledge/proposals/{old['id']}"
    identity = {
        "action": action,
        "node_id": node["id"],
        "project_id": node["project_id"],
        "expected_created_at": replacement["created_at"],
        "expected_updated_at": node["updated_at"],
    }
    for stale in (
        {"project_id": original["project_id"]},
        {"expected_created_at": old["created_at"]},
        {"node_id": node["id"] + 1},
    ):
        assert client.patch(path, json={**identity, **stale}).status_code == 404
        assert client.get(f"/api/v1/knowledge/{node['id']}").json() == node
        assert client.get(f"/api/v1/knowledge/{node['id']}/proposals").json() == [replacement]
    assert client.patch(path, json=identity).status_code == 200
