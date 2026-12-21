import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
} from "react";
import { clearAsyncCache } from "./queryCache";
import { deliverEvent, invalidateCachedReads, type Listener } from "./liveEvents";
import { apiBase } from "@/lib/api";
import type { SSEPayload } from "@/types";

/**
 * Subscribe to the backend SSE stream. Dispatches every message to the
 * provided handler. A single EventSource is shared across the component
 * tree — the handler updates on every render but the socket does not
 * reconnect unless the component remounts.
 *
 * See `docs/client_server.md` for the refetch lifecycle.
 */
export const LiveEvents = createContext<Set<Listener> | null>(null);

export function useSSE(onEvent: Listener) {
  const [listeners] = useState(() => new Set<Listener>());
  const notify = useEffectEvent((payload: SSEPayload) => {
    deliverEvent(payload, [onEvent, ...listeners]);
  });

  useEffect(() => {
    const source = new EventSource(`${apiBase}/events`, {
      withCredentials: true,
    });

    const dispatch = (event: MessageEvent<string>) => {
      let payload: SSEPayload;
      try {
        payload = JSON.parse(event.data) as SSEPayload;
      } catch {
        console.error("SSE payload parse failed");
        return;
      }
      if (!payload || typeof payload.action !== "string") return;
      invalidateCachedReads(payload);
      notify(payload);
    };
    source.onmessage = dispatch;
    source.addEventListener("ready", dispatch as EventListener);
    source.addEventListener("resync", dispatch as EventListener);

    source.onerror = (event) => {
      // EventSource auto-reconnects; surface transient errors for debugging.
      console.warn("SSE connection hiccup", event);
    };

    const revalidate = () => {
      if (document.visibilityState !== "visible") return;
      clearAsyncCache();
      notify({
        action: "SYNC_REQUIRED",
        entity: "project",
        entity_id: 0,
        parent_id: null,
        workspace_id: null,
      });
    };
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => {
      window.removeEventListener("focus", revalidate);
      document.removeEventListener("visibilitychange", revalidate);
      source.removeEventListener("ready", dispatch as EventListener);
      source.removeEventListener("resync", dispatch as EventListener);
      source.close();
    };
  }, [listeners]);
  return listeners;
}

export function useLiveEvent(handle: Listener) {
  const listeners = useContext(LiveEvents);
  const receive = useEffectEvent(handle);
  useEffect(() => {
    if (!listeners) return;
    const listener: Listener = (event) => receive(event);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [listeners]);
}
