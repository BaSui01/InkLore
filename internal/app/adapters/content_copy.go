package adapters

import (
	"context"
	"errors"

	outlineapp "InkLore/internal/outline/application"
	outlinedomain "InkLore/internal/outline/domain"
	"InkLore/internal/platform/scope"
	worldapp "InkLore/internal/worldview/application"
	worlddomain "InkLore/internal/worldview/domain"
)

// ContentCopyAdapter coordinates read-snapshot capture and transactional cloning
// across worldview and outline when copying a novel.
type ContentCopyAdapter struct {
	Outline *outlineapp.Service
	World   *worldapp.Service
}

type preparedNovelCopy struct {
	includePlanning  bool
	includeWorldview bool
	worldSnap        worlddomain.Snapshot
	outlineSnap      outlinedomain.Snapshot
}

// PrepareCopy captures point-in-time worldview and outline snapshots outside the write UoW.
func (a ContentCopyAdapter) PrepareCopy(ctx context.Context, p scope.Principal, sourceNovelID string, includePlanning, includeWorldview bool) (any, error) {
	prep := &preparedNovelCopy{
		includePlanning:  includePlanning,
		includeWorldview: includeWorldview,
	}
	if includeWorldview && a.World != nil {
		snap, err := a.World.CaptureSnapshot(ctx, p, sourceNovelID)
		if err != nil {
			return nil, err
		}
		prep.worldSnap = snap
	}
	if includePlanning && a.Outline != nil {
		snap, err := a.Outline.CaptureSnapshot(ctx, p, sourceNovelID)
		if err != nil {
			return nil, err
		}
		prep.outlineSnap = snap
	}
	return prep, nil
}

// ApplyCopy executes worldview and outline snapshot cloning inside CopyNovel's write UoW.
func (a ContentCopyAdapter) ApplyCopy(tx context.Context, p scope.Principal, sourceNovelID, targetNovelID string, prepared any, volMap, chapMap map[string]string) error {
	prep, ok := prepared.(*preparedNovelCopy)
	if !ok || prep == nil {
		return errors.New("content copy adapter: invalid prepared snapshot")
	}
	var entityMap map[string]string
	if prep.includeWorldview && a.World != nil {
		clonedEntities, err := a.World.CloneSnapshot(tx, p, targetNovelID, nil, prep.worldSnap)
		if err != nil {
			return err
		}
		entityMap = clonedEntities
	}
	if prep.includePlanning && a.Outline != nil {
		mappings := make([]outlinedomain.IDMapping, 0, 1+len(volMap)+len(chapMap)+len(entityMap))
		mappings = append(mappings, outlinedomain.IDMapping{
			Kind:     "novel",
			SourceID: sourceNovelID,
			TargetID: targetNovelID,
		})
		for oldID, newID := range volMap {
			mappings = append(mappings, outlinedomain.IDMapping{
				Kind:     "volume",
				SourceID: oldID,
				TargetID: newID,
			})
		}
		for oldID, newID := range chapMap {
			mappings = append(mappings, outlinedomain.IDMapping{
				Kind:     "chapter",
				SourceID: oldID,
				TargetID: newID,
			})
		}
		for oldID, newID := range entityMap {
			mappings = append(mappings, outlinedomain.IDMapping{
				Kind:     "entity",
				SourceID: oldID,
				TargetID: newID,
			})
		}
		if _, err := a.Outline.CloneSnapshot(tx, p, targetNovelID, mappings, prep.outlineSnap); err != nil {
			return err
		}
	}
	return nil
}
