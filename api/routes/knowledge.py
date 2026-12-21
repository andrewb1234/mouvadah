"""Knowledge-tree endpoints.

The knowledge tree sits *upstream* of subprojects and tickets: it is where
agents persist raw research, compressed summaries, and drafted PRD/TDD
artifacts before breaking work down into actionable tickets.

Every route is authenticated and resolved through a workspace-authorized
project or knowledge node. Every mutation emits an SSE event so the React tree
view can reconcile live.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, Query, Request, status
from sqlalchemy import update
from sqlmodel import select

from api.auth import CurrentUser
from api.authorization import (
    require_knowledge_node,
    require_project,
    workspace_id_for_project,
)
from api.dependencies import SessionDep
from api.events import Event, get_broadcaster
from api.models.entities import KnowledgeNode
from api.models.enums import ActorRole, KnowledgeNodeStatus, SSEAction
from api.schemas import (
    KnowledgeNodeCreate,
    KnowledgeNodeOutline,
    KnowledgeNodeRead,
    KnowledgeNodeUpdate,
    ContextTrailRead,
)
from api.utils.context_trails import build_context_trail
from api.utils.time import utcnow

router = APIRouter(tags=["knowledge"])


def _infer_actor(request: Request) -> ActorRole:
    """Detect whether the caller is the agent (API key) or the UI (cookie).

    Uses the auth_method set by get_current_user: 'api_key' = AGENT,
    'cookie' = HUMAN. Falls back to HUMAN if unset.
    """
    if getattr(request.state, "auth_method", None) == "api_key":
        return ActorRole.AGENT
    return ActorRole.HUMAN


def _validate_parent(
    session,
    project_id: int,
    parent_id: int | None,
    *,
    self_id: int | None = None,
) -> None:
    """Reject parent references that cross projects or form a cycle."""
    if parent_id is None:
        return
    parent = session.exec(
        select(KnowledgeNode).where(
            KnowledgeNode.id == parent_id,
            KnowledgeNode.project_id == project_id,
        )
    ).first()
    if parent is None:
        raise HTTPException(status_code=400, detail="Parent node does not exist.")
    # Cycle guard: walk up the ancestor chain, refusing if we hit ``self_id``.
    if self_id is not None:
        cursor = parent
        while cursor is not None:
            if cursor.id == self_id:
                raise HTTPException(
                    status_code=400,
                    detail="parent_id would create a cycle in the knowledge tree.",
                )
            cursor = (
                session.get(KnowledgeNode, cursor.parent_id)
                if cursor.parent_id is not None
                else None
            )


# ---- UI-side CRUD --------------------------------------------------------


@router.get(
    "/projects/{project_id}/knowledge",
    response_model=list[KnowledgeNodeRead] | list[KnowledgeNodeOutline],
)
def list_knowledge_nodes(
    project_id: int,
    session: SessionDep,
    user: CurrentUser,
    include_stale: bool = Query(default=False),
    outline: bool = False,
) -> list[KnowledgeNodeRead] | list[KnowledgeNodeOutline]:
    """Return knowledge nodes for a project.

    By default only ``CURRENT`` nodes are returned. Pass ``?include_stale=true``
    to include ``STALE`` and ``ARCHIVED`` nodes (for full history).
    Pass ``outline=true`` to omit content and source references; fetch a full
    node separately via ``GET /knowledge/{node_id}``.
    The shape is intentionally flat; the client reconstructs the tree
    locally using ``parent_id``. This keeps the endpoint cheap (one query)
    and SSE-friendly (a single action invalidates the whole panel).
    """
    require_project(session, user, project_id)
    # Project only metadata columns in SQL, avoiding body transfers and
    # JSON deserialization for every node that the reader never opens.
    projection = (
        select(*(getattr(KnowledgeNode, key) for key in KnowledgeNodeOutline.model_fields))
        if outline
        else select(KnowledgeNode)
    )
    query = (
        projection.where(KnowledgeNode.project_id == project_id)
        .order_by(KnowledgeNode.created_at, KnowledgeNode.id)
    )
    if not include_stale:
        query = query.where(KnowledgeNode.status == KnowledgeNodeStatus.CURRENT)  # type: ignore[union-attr]
    model = KnowledgeNodeOutline if outline else KnowledgeNodeRead
    return [model.model_validate(row) for row in session.exec(query)]


@router.get(
    "/projects/{project_id}/knowledge/context-trail",
    response_model=ContextTrailRead,
)
def get_context_trail(
    project_id: int,
    session: SessionDep,
    user: CurrentUser,
    query: str = Query(default="", max_length=200),
    limit: int = Query(default=6, ge=1, le=12),
    include_stale: bool = Query(default=False),
) -> ContextTrailRead:
    """Find the most relevant knowledge branches for a task-intent query."""
    project = require_project(session, user, project_id)
    stmt = (
        select(KnowledgeNode)
        .where(KnowledgeNode.project_id == project_id)
        .order_by(KnowledgeNode.created_at, KnowledgeNode.id)
    )
    if not include_stale:
        stmt = stmt.where(KnowledgeNode.status == KnowledgeNodeStatus.CURRENT)
    nodes = list(session.exec(stmt).all())
    return build_context_trail(project, nodes, query, limit=limit)


@router.post(
    "/projects/{project_id}/knowledge",
    response_model=KnowledgeNodeRead,
    status_code=status.HTTP_201_CREATED,
)
async def create_knowledge_node(
    project_id: int,
    payload: KnowledgeNodeCreate,
    session: SessionDep,
    request: Request,
    user: CurrentUser,
) -> KnowledgeNode:
    require_project(session, user, project_id, write=True)
    if payload.expected_parent_updated_at is None and payload.expected_parent_created_at is None:
        _validate_parent(session, project_id, payload.parent_id)
    else:
        # A child must attach to the revision the author actually saw.
        # Pin it until the child is committed, even on SQLite with reused IDs.
        parent = session.exec(
            select(KnowledgeNode).where(
                KnowledgeNode.id == payload.parent_id,
                KnowledgeNode.project_id == project_id,
            )
        ).first()
        if parent is None or session.execute(
            _node_write(parent, payload.expected_parent_updated_at or parent.updated_at)
            .where(
                KnowledgeNode.created_at
                == _utc_revision(payload.expected_parent_created_at or parent.created_at)
            )
            .values(updated_at=KnowledgeNode.updated_at)
        ).rowcount != 1:
            session.rollback()
            raise HTTPException(
                status_code=409,
                detail="Parent changed. Refresh the map or trail and try again.",
            )

    actor = _infer_actor(request)
    node = KnowledgeNode(
        actor_user_id=user.id,
        actor_name=user.name,
        project_id=project_id,
        parent_id=payload.parent_id,
        title=payload.title,
        node_type=payload.node_type,
        content=payload.content,
        source_refs=list(payload.source_refs),
        created_by=actor,
    )
    session.add(node)
    session.commit()
    session.refresh(node)

    await get_broadcaster().publish(
        Event(
            action=SSEAction.KNOWLEDGE_NODE_CREATED,
            entity="knowledge_node",
            entity_id=node.id,  # type: ignore[arg-type]
            parent_id=project_id,
            project_id=project_id,
            workspace_id=workspace_id_for_project(session, project_id),
        )
    )
    return node


def _check_project(node: KnowledgeNode, project_id: int | None) -> None:
    if project_id is not None and node.project_id != project_id:
        raise HTTPException(status_code=404, detail="Knowledge node not found.")


def _utc_revision(value: datetime) -> datetime:
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _node_write(node: KnowledgeNode, expected: datetime):
    return (
        update(KnowledgeNode)
        .where(
            KnowledgeNode.id == node.id,
            KnowledgeNode.project_id == node.project_id,
            KnowledgeNode.updated_at == _utc_revision(expected),
        )
        .execution_options(synchronize_session=False)
    )


def _apply_node_update(
    session: SessionDep,
    node: KnowledgeNode,
    user: CurrentUser,
    changes: dict,
    expected: datetime | None = None,
) -> None:
    # The node may have been read before taking the workspace lock. Advance
    # the revision actually replaced, even if another worker's clock is ahead.
    revision = node.updated_at
    if expected is not None and _utc_revision(expected) != revision:
        raise HTTPException(status_code=409, detail="Node changed. Reload before saving.")
    for attempt in range(2):
        version = max(utcnow(), revision + timedelta(microseconds=1))
        result = session.execute(
            _node_write(node, revision)
            .where(KnowledgeNode.created_at == node.created_at)
            .values(
                **changes, actor_user_id=user.id, actor_name=user.name, updated_at=version
            )
        )
        if result.rowcount == 1:
            return
        if expected is not None or attempt:
            break
        # Only unconditional writers may rebase their patch. PostgreSQL holds
        # the workspace lock; even a zero-match UPDATE locks SQLite for writes.
        current = session.exec(
            select(KnowledgeNode.updated_at).where(
                KnowledgeNode.id == node.id,
                KnowledgeNode.project_id == node.project_id,
                KnowledgeNode.created_at == node.created_at,
            )
        ).first()
        if current is None:
            session.rollback()
            raise HTTPException(status_code=404, detail="Knowledge node not found.")
        revision = current
    session.rollback()
    raise HTTPException(status_code=409, detail="Node changed. Reload before saving.")


@router.get("/knowledge/{node_id}", response_model=KnowledgeNodeRead)
def get_knowledge_node(
    node_id: int,
    session: SessionDep,
    user: CurrentUser,
    project_id: int | None = None,
) -> KnowledgeNode:
    node = require_knowledge_node(session, user, node_id)
    _check_project(node, project_id)
    return node


@router.patch("/knowledge/{node_id}", response_model=KnowledgeNodeRead)
async def update_knowledge_node(
    node_id: int,
    payload: KnowledgeNodeUpdate,
    session: SessionDep,
    user: CurrentUser,
    project_id: int | None = None,
) -> KnowledgeNodeRead:
    node = require_knowledge_node(session, user, node_id, write=True)
    _check_project(node, project_id)
    updates = payload.model_dump(exclude_unset=True, exclude={"expected_updated_at"})
    if not updates:
        raise HTTPException(status_code=400, detail="No fields provided to update.")

    if "parent_id" in updates:
        _validate_parent(
            session,
            node.project_id,
            updates["parent_id"],
            self_id=node.id,
        )
    if updates.get("superseded_by") is not None:
        superseding_node = session.exec(
            select(KnowledgeNode).where(
                KnowledgeNode.id == updates["superseded_by"],
                KnowledgeNode.project_id == node.project_id,
            )
        ).first()
        if superseding_node is None or superseding_node.id == node.id:
            raise HTTPException(
                status_code=400,
                detail="superseded_by must reference another node in this project.",
            )

    _apply_node_update(session, node, user, updates, payload.expected_updated_at)

    # Capture the committed edit before another writer can change the token.
    session.refresh(node)
    saved = KnowledgeNodeRead.model_validate(node)
    workspace_id = workspace_id_for_project(session, saved.project_id)
    session.commit()

    await get_broadcaster().publish(
        Event(
            action=SSEAction.KNOWLEDGE_NODE_UPDATED,
            entity="knowledge_node",
            entity_id=saved.id,
            parent_id=saved.project_id,
            project_id=saved.project_id,
            workspace_id=workspace_id,
        )
    )
    return saved


@router.delete(
    "/knowledge/{node_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_knowledge_node(
    node_id: int,
    session: SessionDep,
    user: CurrentUser,
    project_id: int | None = None,
    expected_updated_at: datetime | None = None,
) -> None:
    node = require_knowledge_node(session, user, node_id, write=True)
    _check_project(node, project_id)
    project_id = node.project_id
    # Keep ORM cascades, but first pin the exact row until commit. A no-op
    # UPDATE takes a PostgreSQL row lock or SQLite write lock before any
    # descendants are visited. Legacy callers guard against mid-request reuse.
    locked = session.execute(
        _node_write(node, expected_updated_at or node.updated_at).values(
            updated_at=KnowledgeNode.updated_at
        )
    )
    if locked.rowcount != 1:
        session.rollback()
        raise HTTPException(status_code=409, detail="Node changed. Reload before deleting.")
    workspace_id = workspace_id_for_project(session, project_id)
    session.delete(node)
    session.commit()

    await get_broadcaster().publish(
        Event(
            action=SSEAction.KNOWLEDGE_NODE_DELETED,
            entity="knowledge_node",
            entity_id=node_id,
            parent_id=project_id,
            project_id=project_id,
            workspace_id=workspace_id,
        )
    )
    return None
