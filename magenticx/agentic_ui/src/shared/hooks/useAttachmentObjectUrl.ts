import { useEffect, useRef, useState } from "react";

/**
 * An object URL for a stored attachment's bytes, fetched once `load` and the
 * attachment are known, and revoked when they change or the component goes.
 * `null` while loading, when there is nothing to load, or when it failed (the
 * caller shows its fallback). `onError`, when given, tells a caller that must
 * tell "still loading" from "failed" apart (an answer's saved image falls back
 * to a link). Shared: a generated image's card and an answer's saved remote
 * image both show their bytes this way.
 */
export function useAttachmentObjectUrl(
  load: (() => Promise<Blob>) | null,
  key: string | null,
  onError?: () => void,
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  // The latest callback, read when the load settles: a fresh closure each
  // render must not restart the load.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    if (!load || !key) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    let created: string | null = null;
    load()
      .then((blob) => {
        if (cancelled) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => {
        if (cancelled) return;
        setUrl(null);
        onErrorRef.current?.();
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
    };
    // `load` is a fresh closure on every render; the key names what it loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return url;
}
