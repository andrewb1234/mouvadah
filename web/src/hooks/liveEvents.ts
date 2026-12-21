import {
  clearAsyncCache,
  invalidateAsyncCache,
  invalidateAsyncCachePrefix,
} from "./queryCache";
import type { SSEPayload } from "../types";

export type Listener = (event: SSEPayload) => void;

// React may batch renders, but every mounted consumer must receive every
// invalidation. Do not log payloads or throw through the stream callback.
export function deliverEvent(payload: SSEPayload, listeners: Iterable<Listener>) {
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch {
      console.error("SSE listener failed");
    }
  }
}

export function affectsSummary(event: SSEPayload, projectId: number): boolean {
  if (event.action === "SYNC_REQUIRED") return true;
  if (event.entity === "project") return event.entity_id === projectId;
  // A ticket can arrive while the subproject creation refresh is in flight.
  // For legacy tickets without a project, the previous list cannot rule it out.
  if (event.entity === "ticket")
    return event.project_id == null || event.project_id === projectId;
  return (event.project_id ?? event.parent_id) === projectId;
}

function invalidateBoard(
  projectId: number | null | undefined,
  subprojectId: number,
) {
  // Legacy notifications omit the project. A hidden board must still refresh.
  if (projectId == null) invalidateAsyncCachePrefix("board:");
  else invalidateAsyncCache(`board:${projectId}:${subprojectId}`);
}

export function invalidateCachedReads(payload: SSEPayload): void {
  if (payload.action === "SYNC_REQUIRED") {
    clearAsyncCache();
    return;
  }
  if (
    payload.entity === "project" ||
    payload.action === "PROJECT_ACCESS_CHANGED"
  ) {
    // Clear every resource owned by this project, without cancelling queued
    // refreshes for a different project. Active access changes additionally
    // reset the workspace in AppLayout, and identity changes clear all keys.
    invalidateAsyncCache("projects");
    invalidateAsyncCache(`control-room:${payload.entity_id}`);
    invalidateAsyncCache(`projects:${payload.entity_id}:subprojects`);
    invalidateAsyncCachePrefix(`board:${payload.entity_id}:`);
    return;
  }
  if (payload.entity === "subproject") {
    const projectId = payload.project_id ?? payload.parent_id;
    invalidateBoard(projectId, payload.entity_id);
    if (projectId != null) {
      invalidateAsyncCache(`projects:${projectId}:subprojects`);
      invalidateAsyncCache(`control-room:${projectId}`);
    }
    return;
  }
  if (payload.entity === "ticket") {
    if (payload.parent_id != null) {
      invalidateBoard(payload.project_id, payload.parent_id);
    }
    // Older events name only the subproject. In that case invalidate all
    // summaries, including those for views that are not currently mounted.
    if (payload.project_id != null)
      invalidateAsyncCache(`control-room:${payload.project_id}`);
    else invalidateAsyncCachePrefix("control-room:");
    return;
  }
  if (
    payload.parent_id != null &&
    (payload.entity === "knowledge_node" ||
      payload.entity === "knowledge_proposal" ||
      payload.entity === "agent_session")
  ) {
    invalidateAsyncCache(`control-room:${payload.parent_id}`);
  }
}
