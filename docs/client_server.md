# Client-Server Interaction Flow

## Core Paradigm
The system uses unidirectional invalidation for state synchronization. All
state mutations occur through REST. Content-free invalidations reach the
frontend through Server-Sent Events (SSE), and the UI refetches authorized
state.

## Interaction Lifecycle

### 1. State Initialization

* **Browser:** Resolves the session, loads the chosen route and opens
  `GET /events`. The desktop project list starts on the first event or
  after 100 ms if the stream is slow. A late ready event still revalidates.
* **Project selection:** `GET /projects` projects membership roles alongside
  each visible project. The selected project is independently checked before
  rendering its Control Room, People, Knowledge or Kanban view.
* **View data:** The Control Room fetches a bounded summary. Only an open
  board fetches `GET /subprojects/{id}`. The browser fetches the knowledge
  hierarchy with `?include_stale=true&outline=true`, then requests the
  selected body and sources via `GET /knowledge/{node_id}?project_id={id}`. Omitting
  `outline` preserves the full list for existing consumers.
* **Agents:** Hosted and local MCP tools use the same API authorization.
  The agent map includes source previews, not node bodies. Ready work uses
  the same dependency predicate as atomic claims.

### 2. State Mutation (Write Path)
* **Actor (UI or MCP):** Dispatches a state change (e.g., `PATCH /tickets/42`, body: `{"status": "IN_PROGRESS"}`).
* **Server:**
    1. Validates payload and commits the change to SQLite or PostgreSQL.
    2. Writes a corresponding entry to the `AuditLog`.
    3. Publishes a workspace-tagged invalidation. SQLite/local deployments
       fan out in-process; PostgreSQL also uses direct LISTEN/NOTIFY so every
       API process receives it.
    4. Returns `200 OK` with the updated entity to the calling actor.

The editor also supplies `project_id` on PATCH and DELETE. It sends the
last reviewed `updated_at` as `expected_updated_at` (PATCH body or DELETE
query), or `expected_parent_updated_at` when creating a correction. These
optional guards preserve compatibility for existing clients. A mismatched
project returns 404 for detail operations. A stale conditional write returns
409 without publishing an event. DELETE guards the selected node, not a
snapshot of all descendants. A reused node ID with a different creation
timestamp requires a new selection. Recoverable drafts stay in memory, not
in persistent browser storage. A delete event has no creation timestamp:
the browser rechecks the selected detail instead of assuming a reused ID
still names the deleted node.

Proposal decisions from the editor include `project_id`, `node_id`, and
`expected_created_at` (proposal identity). Acceptance also supplies
`expected_updated_at` (the reviewed node revision). If the proposal predates
the node's latest edit, the editor asks for confirmation. A stale revision
or a competing decision returns 409. The node change and transition from
PENDING commit together. Legacy callers without a revision can accept only
when the node does not appear newer than the proposal; otherwise they must
review the current node and supply its revision. This fallback relies on
timestamp ordering, not a stored snapshot of the original fields.

### 3. Real-Time Synchronization (Read Path)
* **Server:** Rechecks current workspace membership with a short database
  session, then broadcasts:
  `{"action":"TICKET_UPDATED","entity":"ticket","entity_id":42,"parent_id":7,"project_id":5,"workspace_id":3}`.
* **Client (UI):** 1. Receives the SSE event.
    2. Invalidates the local cache for the specific entity.
    3. Delivers each invalidation to mounted views, even if React batches
       multiple events into one render, e.g. the open ticket and its
       board. Newly mounted views use the already-invalidated cache and
       do not replay the previous event as a second forced read.
    4. An invalidation during a forced board or summary read schedules one
       trailing read. A burst can share that read until it starts. Logout
       clears identity-bound data and cancels queued reads.

## Delivery and replay policy

SSE messages are invalidation hints, not a durable event log or an
exactly-once contract. Every initial connection and automatic `EventSource`
reconnect receives `SYNC_REQUIRED`; the client refetches all currently visible
authorized state. A slow subscriber whose bounded queue overflows receives the
same signal after stale queued deltas are discarded. A PostgreSQL listener
reconnect also signals every local subscriber to resync.

This makes missed or duplicated notifications recoverable without placing
tenant content in the shared transport. Business audit history stays in the
database; do not reconstruct it from SSE.

## PostgreSQL connection requirement

LISTEN is session-scoped and requires a direct PostgreSQL connection.
`REALTIME_DATABASE_URL` can provide one when the application uses a
transaction pooler. Neon `-pooler` hostnames are converted to the corresponding
documented direct hostname automatically when no override is set.
