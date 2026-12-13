import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceChangedPayload } from "@inklore/contracts";

export interface WorkspaceDomainVersions {
  all: number;
  novel: number;
  catalog: number;
  outline: number;
  worldview: number;
  knowledge: number;
  media: number;
}

export interface HighlightedResourceInfo {
  action: string;
  resourceType: string;
  title?: string;
  at: number;
}

export interface WorkspaceChangeRecord extends WorkspaceChangedPayload {
  receivedAt: number;
}

type ChangeListener = (change: WorkspaceChangedPayload) => void;

interface WorkspaceSyncContextValue {
  versions: WorkspaceDomainVersions;
  lastChange: WorkspaceChangedPayload | null;
  recentChanges: WorkspaceChangeRecord[];
  highlightedIds: Record<string, HighlightedResourceInfo>;
  publishChange: (change: WorkspaceChangedPayload) => void;
  subscribeChange: (listener: ChangeListener) => () => void;
  clearHighlight: (resourceId: string) => void;
}

const HIGHLIGHT_TTL_MS = 8500;

const initialVersions: WorkspaceDomainVersions = {
  all: 0,
  novel: 0,
  catalog: 0,
  outline: 0,
  worldview: 0,
  knowledge: 0,
  media: 0,
};

const WorkspaceSyncContext = createContext<WorkspaceSyncContextValue>({
  versions: initialVersions,
  lastChange: null,
  recentChanges: [],
  highlightedIds: {},
  publishChange: () => {},
  subscribeChange: () => () => {},
  clearHighlight: () => {},
});

export function WorkspaceSyncProvider({ children }: { children: React.ReactNode }) {
  const [versions, setVersions] = useState<WorkspaceDomainVersions>(initialVersions);
  const [lastChange, setLastChange] = useState<WorkspaceChangedPayload | null>(null);
  const [recentChanges, setRecentChanges] = useState<WorkspaceChangeRecord[]>([]);
  const [highlightedIds, setHighlightedIds] = useState<Record<string, HighlightedResourceInfo>>({});
  const listenersRef = useRef<Set<ChangeListener>>(new Set());

  const publishChange = useCallback((change: WorkspaceChangedPayload) => {
    if (!change || !change.resource_type) return;
    const now = Date.now();
    setLastChange(change);
    setRecentChanges((prev) => [{ ...change, receivedAt: now }, ...prev].slice(0, 20));
    setVersions((prev) => {
      const next = { ...prev, all: prev.all + 1 };
      const rt = change.resource_type;
      if (rt === "novel") {
        next.novel += 1;
        next.catalog += 1;
      } else if (rt === "volume" || rt === "chapter") {
        next.catalog += 1;
      } else if (rt.startsWith("outline")) {
        next.outline += 1;
      } else if (rt === "character" || rt === "lore" || rt === "relation" || rt === "worldview_fact") {
        next.worldview += 1;
      } else if (rt === "knowledge_doc") {
        next.knowledge += 1;
      } else if (rt === "media_asset") {
        next.media += 1;
        next.knowledge += 1;
      }
      return next;
    });

    if (change.resource_id) {
      setHighlightedIds((prev) => ({
        ...prev,
        [change.resource_id!]: {
          action: change.action,
          resourceType: change.resource_type,
          title: change.title,
          at: now,
        },
      }));
    }

    for (const listener of listenersRef.current) {
      try {
        listener(change);
      } catch {
        // Isolate subscriber failures
      }
    }
  }, []);

  const subscribeChange = useCallback((listener: ChangeListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const clearHighlight = useCallback((resourceId: string) => {
    setHighlightedIds((prev) => {
      if (!(resourceId in prev)) return prev;
      const next = { ...prev };
      delete next[resourceId];
      return next;
    });
  }, []);

  // Expire highlight micro-glows cleanly without leaving stale state
  useEffect(() => {
    if (Object.keys(highlightedIds).length === 0) return;
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - HIGHLIGHT_TTL_MS;
      setHighlightedIds((prev) => {
        let changed = false;
        const next: Record<string, HighlightedResourceInfo> = {};
        for (const [id, info] of Object.entries(prev)) {
          if (info.at > cutoff) {
            next[id] = info;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [highlightedIds]);

  // Foreground resync on tab focus
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        setVersions((prev) => ({ ...prev, all: prev.all + 1 }));
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  const value = useMemo<WorkspaceSyncContextValue>(
    () => ({
      versions,
      lastChange,
      recentChanges,
      highlightedIds,
      publishChange,
      subscribeChange,
      clearHighlight,
    }),
    [versions, lastChange, recentChanges, highlightedIds, publishChange, subscribeChange, clearHighlight]
  );

  return <WorkspaceSyncContext.Provider value={value}>{children}</WorkspaceSyncContext.Provider>;
}

export function useWorkspaceSync(): WorkspaceSyncContextValue {
  return useContext(WorkspaceSyncContext);
}
