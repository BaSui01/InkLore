package files

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	pe "InkLore/internal/platform/errors"
	"InkLore/internal/platform/identity"
	"InkLore/internal/platform/scope"

	"context"

	"github.com/google/uuid"
)

const (
	DefaultChunkSize int64 = 5 << 20 // 5 MiB (S3 multipart minimum for non-final parts)
	MinChunkSize     int64 = 64 << 10
	MaxChunkSize     int64 = 16 << 20
)

type InitiateUploadInput struct {
	Filename   string  `json:"filename"`
	MediaType  string  `json:"media_type"`
	Purpose    string  `json:"purpose"`
	NovelID    *string `json:"novel_id,omitempty"`
	TotalBytes int64   `json:"total_bytes"`
	ChunkSize  int64   `json:"chunk_size,omitempty"`
}

type UploadSession struct {
	ID              string            `json:"upload_id"`
	Filename        string            `json:"filename"`
	MediaType       string            `json:"media_type"`
	Purpose         string            `json:"purpose"`
	TotalBytes      int64             `json:"total_bytes"`
	ChunkSize       int64             `json:"chunk_size"`
	StorageProvider string            `json:"storage_provider"`
	Status          string            `json:"status"`
	Parts           []S3CompletedPart `json:"parts"`
	FileID          *string           `json:"file_id,omitempty"`
	ExpiresAt       time.Time         `json:"expires_at"`
}

type uploadSessionRow struct {
	ID              string
	TenantID        string
	OwnerID         string
	Filename        string
	MediaType       string
	Purpose         string
	NovelID         *string
	TotalBytes      int64
	ChunkSize       int64
	StorageProvider string
	ObjectBucket    string
	ObjectKey       string
	S3UploadID      string
	Parts           []byte
	Status          string
	FileID          *string
	ExpiresAt       time.Time
}

func (r uploadSessionRow) toPublic() UploadSession {
	var parts []S3CompletedPart
	_ = json.Unmarshal(r.Parts, &parts)
	if parts == nil {
		parts = []S3CompletedPart{}
	}
	return UploadSession{
		ID:              r.ID,
		Filename:        r.Filename,
		MediaType:       r.MediaType,
		Purpose:         r.Purpose,
		TotalBytes:      r.TotalBytes,
		ChunkSize:       r.ChunkSize,
		StorageProvider: r.StorageProvider,
		Status:          r.Status,
		Parts:           parts,
		FileID:          r.FileID,
		ExpiresAt:       r.ExpiresAt,
	}
}

func stagingDir(uploadID string) string {
	return filepath.Join(os.TempDir(), "inklore-uploads", uploadID)
}

func stagingPartPath(uploadID string, partNumber int) string {
	return filepath.Join(stagingDir(uploadID), fmt.Sprintf("part-%06d", partNumber))
}

// InitiateUpload creates a resumable upload session (S3/MinIO multipart when enabled, or local staging fallback).
func (s *Service) InitiateUpload(ctx context.Context, p identity.Principal, in InitiateUploadInput) (UploadSession, error) {
	if in.Purpose != "import" && in.Purpose != "inspiration_source" && in.Purpose != "avatar" {
		return UploadSession{}, invalid()
	}
	if in.TotalBytes < 1 || in.TotalBytes > InputLimit {
		return UploadSession{}, tooLarge()
	}
	if in.NovelID != nil && !scope.ValidID(*in.NovelID) {
		return UploadSession{}, invalid()
	}
	if err := s.authorize(ctx, p, in.NovelID, scope.Write, false); err != nil {
		return UploadSession{}, err
	}

	filename := path.Base(strings.ReplaceAll(strings.TrimSpace(in.Filename), "\\", "/"))
	if filename == "" || filename == "." || filename == "/" || len(filename) > 180 {
		return UploadSession{}, invalid()
	}
	chunkSize := in.ChunkSize
	if chunkSize <= 0 {
		chunkSize = DefaultChunkSize
	}
	if chunkSize < MinChunkSize || chunkSize > MaxChunkSize {
		return UploadSession{}, invalid()
	}

	uploadID := uuid.NewString()
	storageProvider := "pg"
	objectBucket := ""
	objectKey := ""
	s3UploadID := ""

	if s.s3 != nil {
		storageProvider = "s3"
		objectBucket = s.s3.Bucket()
		objectKey = fmt.Sprintf("%s/%s/%s/%s", p.TenantID, p.UserID, uploadID, filename)
		var err error
		s3UploadID, err = s.s3.CreateMultipartUpload(ctx, objectKey, in.MediaType)
		if err != nil {
			return UploadSession{}, err
		}
	}

	expiresAt := time.Now().UTC().Add(24 * time.Hour)
	var out uploadSessionRow
	err := s.manager.Within(ctx, func(tx context.Context) error {
		db, err := s.manager.Require(tx)
		if err != nil {
			return err
		}
		return db.Raw(`INSERT INTO platform_file_upload_sessions
			(id, tenant_id, owner_id, filename, media_type, purpose, novel_id, total_bytes, chunk_size, storage_provider, object_bucket, object_key, s3_upload_id, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			RETURNING id, tenant_id, owner_id, filename, media_type, purpose, novel_id, total_bytes, chunk_size, storage_provider, object_bucket, object_key, s3_upload_id, parts, status, file_id, expires_at`,
			uploadID, p.TenantID, p.UserID, filename, in.MediaType, in.Purpose, in.NovelID, in.TotalBytes, chunkSize, storageProvider, objectBucket, objectKey, s3UploadID, expiresAt).Scan(&out).Error
	})
	if err != nil {
		if s.s3 != nil && s3UploadID != "" {
			_ = s.s3.AbortMultipartUpload(ctx, objectKey, s3UploadID)
		}
		return UploadSession{}, err
	}
	return out.toPublic(), nil
}

// GetUploadSession returns the current uploaded parts so a client can resume after interruption.
func (s *Service) GetUploadSession(ctx context.Context, p identity.Principal, uploadID string) (UploadSession, error) {
	if !scope.ValidID(uploadID) {
		return UploadSession{}, invalid()
	}
	if err := s.authorize(ctx, p, nil, scope.Read, false); err != nil {
		return UploadSession{}, err
	}
	db, err := s.manager.DB(ctx)
	if err != nil {
		return UploadSession{}, err
	}
	var row uploadSessionRow
	q := db.Raw(`SELECT id, tenant_id, owner_id, filename, media_type, purpose, novel_id, total_bytes, chunk_size, storage_provider, object_bucket, object_key, s3_upload_id, parts, status, file_id, expires_at
		FROM platform_file_upload_sessions
		WHERE id = ? AND tenant_id = ? AND owner_id = ? AND expires_at > clock_timestamp()`,
		uploadID, p.TenantID, p.UserID).Scan(&row)
	if q.Error != nil {
		return UploadSession{}, q.Error
	}
	if q.RowsAffected != 1 {
		return UploadSession{}, missing()
	}
	return row.toPublic(), nil
}

// UploadPart uploads or replaces one chunk in a resumable upload session.
func (s *Service) UploadPart(ctx context.Context, p identity.Principal, uploadID string, partNumber int, body io.Reader) (S3CompletedPart, error) {
	if !scope.ValidID(uploadID) || partNumber < 1 || partNumber > 10000 {
		return S3CompletedPart{}, invalid()
	}
	if err := s.authorize(ctx, p, nil, scope.Write, false); err != nil {
		return S3CompletedPart{}, err
	}
	data, err := io.ReadAll(io.LimitReader(body, MaxChunkSize+1))
	if err != nil {
		return S3CompletedPart{}, err
	}
	if len(data) == 0 || int64(len(data)) > MaxChunkSize {
		return S3CompletedPart{}, tooLarge()
	}
	sum := sha256.Sum256(data)
	partSHA := hex.EncodeToString(sum[:])

	var part S3CompletedPart
	err = s.manager.Within(ctx, func(tx context.Context) error {
		db, err := s.manager.Require(tx)
		if err != nil {
			return err
		}
		var row uploadSessionRow
		q := db.Raw(`SELECT id, tenant_id, owner_id, filename, media_type, purpose, novel_id, total_bytes, chunk_size, storage_provider, object_bucket, object_key, s3_upload_id, parts, status, file_id, expires_at
			FROM platform_file_upload_sessions
			WHERE id = ? AND tenant_id = ? AND owner_id = ? AND expires_at > clock_timestamp()
			FOR UPDATE`, uploadID, p.TenantID, p.UserID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || row.Status != "uploading" {
			return missing()
		}

		etag := `"` + partSHA + `"`
		if row.StorageProvider == "s3" && s.s3 != nil && row.S3UploadID != "" {
			etag, err = s.s3.UploadPart(ctx, row.ObjectKey, row.S3UploadID, partNumber, data)
			if err != nil {
				return err
			}
		} else {
			if err := os.MkdirAll(stagingDir(uploadID), 0o700); err != nil {
				return err
			}
			if err := os.WriteFile(stagingPartPath(uploadID, partNumber), data, 0o600); err != nil {
				return err
			}
		}

		part = S3CompletedPart{
			PartNumber: partNumber,
			ETag:       etag,
			SizeBytes:  int64(len(data)),
			SHA256:     partSHA,
		}
		var parts []S3CompletedPart
		_ = json.Unmarshal(row.Parts, &parts)
		replaced := false
		for i := range parts {
			if parts[i].PartNumber == partNumber {
				parts[i] = part
				replaced = true
				break
			}
		}
		if !replaced {
			parts = append(parts, part)
		}
		encoded, _ := json.Marshal(parts)
		return db.Exec(`UPDATE platform_file_upload_sessions SET parts = ?::jsonb, updated_at = clock_timestamp() WHERE id = ?`,
			string(encoded), uploadID).Error
	})
	return part, err
}

// CompleteUpload finalizes a resumable upload and creates the platform_files record.
func (s *Service) CompleteUpload(ctx context.Context, p identity.Principal, uploadID, expectedSHA256 string) (Descriptor, error) {
	if !scope.ValidID(uploadID) {
		return Descriptor{}, invalid()
	}
	var out Descriptor
	err := s.manager.Within(ctx, func(tx context.Context) error {
		db, err := s.manager.Require(tx)
		if err != nil {
			return err
		}
		var row uploadSessionRow
		q := db.Raw(`SELECT id, tenant_id, owner_id, filename, media_type, purpose, novel_id, total_bytes, chunk_size, storage_provider, object_bucket, object_key, s3_upload_id, parts, status, file_id, expires_at
			FROM platform_file_upload_sessions
			WHERE id = ? AND tenant_id = ? AND owner_id = ?
			FOR UPDATE`, uploadID, p.TenantID, p.UserID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return missing()
		}
		if row.Status == "completed" && row.FileID != nil {
			return db.Raw("SELECT "+columns+" FROM platform_files WHERE id = ? AND tenant_id = ?", *row.FileID, p.TenantID).Scan(&out).Error
		}
		if row.Status != "uploading" {
			return pe.Contract(409, "platform.version_conflict", nil)
		}

		var parts []S3CompletedPart
		_ = json.Unmarshal(row.Parts, &parts)
		var total int64
		for _, pt := range parts {
			total += pt.SizeBytes
		}
		if total != row.TotalBytes {
			return pe.Contract(400, "platform.validation_failed", nil)
		}

		fileID := uuid.NewString()
		var expires *time.Time
		if row.Purpose != "avatar" {
			t := time.Now().UTC().Add(24 * time.Hour)
			expires = &t
		}

		if row.StorageProvider == "s3" && s.s3 != nil && row.S3UploadID != "" {
			if err := s.s3.CompleteMultipartUpload(ctx, row.ObjectKey, row.S3UploadID, parts); err != nil {
				return err
			}
			sha := strings.TrimSpace(expectedSHA256)
			if len(sha) != 64 {
				h := sha256.New()
				for _, pt := range parts {
					h.Write([]byte(pt.SHA256))
				}
				sha = hex.EncodeToString(h.Sum(nil))
			}
			if err := db.Raw(`INSERT INTO platform_files (id, tenant_id, owner_id, novel_id, filename, media_type, purpose, payload, size_bytes, sha256, storage_provider, object_bucket, object_key, expires_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 's3', ?, ?, ?)
				RETURNING `+columns,
				fileID, p.TenantID, p.UserID, row.NovelID, row.Filename, row.MediaType, row.Purpose, row.TotalBytes, sha, row.ObjectBucket, row.ObjectKey, expires).Scan(&out).Error; err != nil {
				return err
			}
		} else {
			var assembled []byte
			for i := 1; i <= len(parts); i++ {
				b, err := os.ReadFile(stagingPartPath(uploadID, i))
				if err != nil {
					return err
				}
				assembled = append(assembled, b...)
			}
			sum := sha256.Sum256(assembled)
			sha := hex.EncodeToString(sum[:])
			if err := db.Raw(`INSERT INTO platform_files (id, tenant_id, owner_id, novel_id, filename, media_type, purpose, payload, size_bytes, sha256, storage_provider, expires_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pg', ?)
				RETURNING `+columns,
				fileID, p.TenantID, p.UserID, row.NovelID, row.Filename, row.MediaType, row.Purpose, assembled, int64(len(assembled)), sha, expires).Scan(&out).Error; err != nil {
				return err
			}
			_ = os.RemoveAll(stagingDir(uploadID))
		}

		if err := db.Exec(`UPDATE platform_file_upload_sessions SET status = 'completed', file_id = ?, updated_at = clock_timestamp() WHERE id = ?`,
			out.ID, uploadID).Error; err != nil {
			return err
		}
		return s.event(tx, p, "platform.file_uploaded", out)
	})
	return out, err
}

// AbortUpload cancels an in-progress resumable upload.
func (s *Service) AbortUpload(ctx context.Context, p identity.Principal, uploadID string) error {
	if !scope.ValidID(uploadID) {
		return invalid()
	}
	return s.manager.Within(ctx, func(tx context.Context) error {
		db, err := s.manager.Require(tx)
		if err != nil {
			return err
		}
		var row uploadSessionRow
		q := db.Raw(`SELECT id, storage_provider, object_key, s3_upload_id, status
			FROM platform_file_upload_sessions
			WHERE id = ? AND tenant_id = ? AND owner_id = ?
			FOR UPDATE`, uploadID, p.TenantID, p.UserID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return missing()
		}
		if row.StorageProvider == "s3" && s.s3 != nil && row.S3UploadID != "" {
			_ = s.s3.AbortMultipartUpload(ctx, row.ObjectKey, row.S3UploadID)
		}
		_ = os.RemoveAll(stagingDir(uploadID))
		return db.Exec(`UPDATE platform_file_upload_sessions SET status = 'aborted', updated_at = clock_timestamp() WHERE id = ?`, uploadID).Error
	})
}
