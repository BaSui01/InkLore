import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

export type LoadAuthenticatedFileBlob = (fileId: string, signal?: AbortSignal) => Promise<Blob>;

interface AuthenticatedAssetContextValue {
  resolveFileUrl: (fileId: string, signal?: AbortSignal) => Promise<string>;
}

const AuthenticatedAssetContext = createContext<AuthenticatedAssetContextValue | null>(null);

const PLATFORM_FILE_PATH_RE = /^\/v1\/platform\/files\/([^/?#]+)\/download(?:[?#].*)?$/i;

/**
 * Extracts `<fileId>` when `src` points to `/v1/platform/files/:file_id/download`
 * (relative path or same-origin URL). Returns `null` for external/data/blob URLs.
 */
export function extractPlatformFileId(src?: string | null): string | null {
  if (!src) return null;
  const trimmed = src.trim();
  if (!trimmed) return null;

  const direct = PLATFORM_FILE_PATH_RE.exec(trimmed);
  if (direct?.[1]) {
    try {
      return decodeURIComponent(direct[1]);
    } catch {
      return direct[1];
    }
  }

  if (/^https?:\/\//i.test(trimmed) && typeof window !== "undefined") {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin === window.location.origin) {
        const matched = PLATFORM_FILE_PATH_RE.exec(parsed.pathname);
        if (matched?.[1]) {
          try {
            return decodeURIComponent(matched[1]);
          } catch {
            return matched[1];
          }
        }
      }
    } catch {
      return null;
    }
  }

  return null;
}

export interface AuthenticatedAssetProviderProps {
  loadFileBlob: LoadAuthenticatedFileBlob;
  children: React.ReactNode;
}

export function AuthenticatedAssetProvider({ loadFileBlob, children }: AuthenticatedAssetProviderProps) {
  const loaderRef = useRef<LoadAuthenticatedFileBlob>(loadFileBlob);
  loaderRef.current = loadFileBlob;

  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const inflightRef = useRef<Map<string, Promise<string>>>(new Map());

  useEffect(() => {
    const urls = objectUrlsRef.current;
    const inflight = inflightRef.current;
    return () => {
      for (const objectUrl of urls.values()) {
        URL.revokeObjectURL(objectUrl);
      }
      urls.clear();
      inflight.clear();
    };
  }, []);

  const resolveFileUrl = useCallback(async (fileId: string, signal?: AbortSignal): Promise<string> => {
    const cached = objectUrlsRef.current.get(fileId);
    if (cached) return cached;

    let pending = inflightRef.current.get(fileId);
    if (!pending) {
      pending = (async () => {
        try {
          const blob = await loaderRef.current(fileId);
          const objectUrl = URL.createObjectURL(blob);
          objectUrlsRef.current.set(fileId, objectUrl);
          return objectUrl;
        } finally {
          inflightRef.current.delete(fileId);
        }
      })();
      inflightRef.current.set(fileId, pending);
    }

    if (!signal) return pending;
    if (signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    return new Promise<string>((resolve, reject) => {
      const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      pending.then(
        (url) => {
          signal.removeEventListener("abort", onAbort);
          resolve(url);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        }
      );
    });
  }, []);

  const value = useMemo<AuthenticatedAssetContextValue>(() => ({ resolveFileUrl }), [resolveFileUrl]);

  return <AuthenticatedAssetContext.Provider value={value}>{children}</AuthenticatedAssetContext.Provider>;
}

export interface AuthenticatedAssetUrlState {
  resolvedSrc: string | undefined;
  loading: boolean;
  error: boolean;
}

/**
 * Resolves a raw `src` string into a browser-usable `<img>`/Canvas URL.
 * Platform file download endpoints are fetched through AuthenticatedAssetProvider
 * using Bearer auth and converted to ObjectURLs.
 */
export function useAuthenticatedAssetUrl(src?: string | null): AuthenticatedAssetUrlState {
  const ctx = useContext(AuthenticatedAssetContext);
  const fileId = extractPlatformFileId(src);
  const directSrc = !fileId ? (src?.trim() || undefined) : undefined;

  const [state, setState] = useState<AuthenticatedAssetUrlState>(() => ({
    resolvedSrc: directSrc,
    loading: Boolean(fileId && ctx),
    error: Boolean(fileId && !ctx),
  }));

  useEffect(() => {
    if (!fileId) {
      setState({ resolvedSrc: directSrc, loading: false, error: false });
      return;
    }
    if (!ctx) {
      setState({ resolvedSrc: undefined, loading: false, error: true });
      return;
    }

    const controller = new AbortController();
    let active = true;
    setState({ resolvedSrc: undefined, loading: true, error: false });

    ctx
      .resolveFileUrl(fileId, controller.signal)
      .then((objectUrl) => {
        if (!active) return;
        setState({ resolvedSrc: objectUrl, loading: false, error: false });
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setState({ resolvedSrc: undefined, loading: false, error: true });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [ctx, directSrc, fileId]);

  return state;
}

export interface AuthenticatedImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> {
  src?: string | null;
  fallback?: React.ReactNode;
}

export const AuthenticatedImage = React.forwardRef<HTMLImageElement, AuthenticatedImageProps>(
  function AuthenticatedImage({ src, fallback = null, onError, alt = "", ...rest }, ref) {
    const { resolvedSrc, error } = useAuthenticatedAssetUrl(src);
    const [imgFailed, setImgFailed] = useState(false);

    useEffect(() => {
      setImgFailed(false);
    }, [resolvedSrc]);

    if (error || imgFailed || !resolvedSrc) {
      return <>{fallback}</>;
    }

    return (
      <img
        ref={ref}
        src={resolvedSrc}
        alt={alt}
        onError={(e) => {
          setImgFailed(true);
          onError?.(e);
        }}
        {...rest}
      />
    );
  }
);
