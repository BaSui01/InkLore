import { useCallback, useEffect, useState } from "react";
import { getApiSDK, reportSafeDiagnostic } from "@inklore/transport";
import type {
  KnowledgeDoc,
  MediaAsset,
  OutlineBeat,
  OutlineClue,
  OutlineNode,
  Scene,
  WorldRelation,
} from "@inklore/contracts";

export function useEditorExtraDomains(effectiveNovelId: string, refreshSeq: number) {
  const api = getApiSDK();
  const [outlineNodes, setOutlineNodes] = useState<OutlineNode[]>([]);
  const [beats, setBeats] = useState<OutlineBeat[]>([]);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [clues, setClues] = useState<OutlineClue[]>([]);
  const [relations, setRelations] = useState<WorldRelation[]>([]);
  const [knowledgeDocs, setKnowledgeDocs] = useState<KnowledgeDoc[]>([]);
  const [mediaAssets, setMediaAssets] = useState<MediaAsset[]>([]);
  const [extraLoading, setExtraLoading] = useState(false);
  const [extraError, setExtraError] = useState<unknown>(null);

  const loadExtraDomains = useCallback(async () => {
    if (!effectiveNovelId) {
      setOutlineNodes([]);
      setBeats([]);
      setScenes([]);
      setClues([]);
      setRelations([]);
      setKnowledgeDocs([]);
      setMediaAssets([]);
      setExtraError(null);
      return;
    }
    setExtraLoading(true);
    setExtraError(null);
    try {
      const [nodesRes, cluesRes, relRes, docsRes, mediaRes] = await Promise.allSettled([
        api.outline.listNodes(effectiveNovelId, 100),
        api.outline.listClues(effectiveNovelId, 100),
        api.worldview.listRelations(effectiveNovelId, 100),
        api.content.listKnowledgeDocs({ novelId: effectiveNovelId, scope: "all", limit: 100 }),
        api.content.listMedia(effectiveNovelId, { limit: 100 }),
      ]);

      let loadedChapterNodes: OutlineNode[] = [];
      if (nodesRes.status === "fulfilled") {
        setOutlineNodes(nodesRes.value);
        loadedChapterNodes = nodesRes.value.filter((n) => n.level === "chapter");
      }
      if (cluesRes.status === "fulfilled") setClues(cluesRes.value);
      if (relRes.status === "fulfilled") setRelations(relRes.value);
      if (docsRes.status === "fulfilled") setKnowledgeDocs(docsRes.value);
      if (mediaRes.status === "fulfilled") setMediaAssets(mediaRes.value);

      if (loadedChapterNodes.length > 0) {
        const beatPromises = loadedChapterNodes.map((n) => api.outline.listBeats(effectiveNovelId, n.id, 100));
        const scenePromises = loadedChapterNodes.map((n) => api.outline.listScenes(effectiveNovelId, n.id, 100));
        const [beatResults, sceneResults] = await Promise.all([
          Promise.allSettled(beatPromises),
          Promise.allSettled(scenePromises),
        ]);
        const nextBeats: OutlineBeat[] = [];
        for (const r of beatResults) {
          if (r.status === "fulfilled") nextBeats.push(...r.value);
        }
        const nextScenes: Scene[] = [];
        for (const r of sceneResults) {
          if (r.status === "fulfilled") nextScenes.push(...r.value);
        }
        setBeats(nextBeats);
        setScenes(nextScenes);
      } else if (nodesRes.status === "fulfilled") {
        setBeats([]);
        setScenes([]);
      }

      const firstFail = [nodesRes, cluesRes, relRes, docsRes, mediaRes].find(
        (r): r is PromiseRejectedResult => r.status === "rejected"
      );
      if (firstFail) {
        setExtraError(firstFail.reason);
      }
    } catch (err) {
      reportSafeDiagnostic("creator.sidebar_load_extra_failed", err);
      setExtraError(err);
    } finally {
      setExtraLoading(false);
    }
  }, [api, effectiveNovelId]);

  useEffect(() => {
    void loadExtraDomains();
  }, [loadExtraDomains, refreshSeq]);

  return {
    outlineNodes,
    setOutlineNodes,
    beats,
    setBeats,
    scenes,
    setScenes,
    clues,
    setClues,
    relations,
    setRelations,
    knowledgeDocs,
    setKnowledgeDocs,
    mediaAssets,
    setMediaAssets,
    extraLoading,
    extraError,
    loadExtraDomains,
  };
}
