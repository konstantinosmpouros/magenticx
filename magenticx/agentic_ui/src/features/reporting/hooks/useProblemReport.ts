import { useCallback, useEffect, useState } from "react";

import { describeDevice } from "@/features/reporting/lib/device";
import { getUiVersion, reportProblem } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { convertFileAttachments } from "@/shared/lib/utils";

/** The same limits as the bridge's (`schema/product/problems.py`, `PROBLEM_PICTURE_MAX_BYTES`). */
export const MAX_WORDS = 2000;
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

export type ProblemNotice =
  | { kind: "failed" | "pictureType" | "pictureSize" | "pictureBroken" }
  /** Ten an hour were sent; the minutes until the next one. */
  | { kind: "tooMany"; minutes: number };

/** What went wrong, in the form's own terms. Only the picture can be refused for what it holds. */
function noticeOf(error: unknown, withPicture: boolean): ProblemNotice {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 429) {
    const seconds = (error as ApiError).retryAfterSeconds ?? 3600;
    return { kind: "tooMany", minutes: Math.max(1, Math.ceil(seconds / 60)) };
  }
  if (withPicture && status === 413) return { kind: "pictureSize" };
  if (withPicture && status === 422) return { kind: "pictureBroken" };
  return { kind: "failed" };
}

/**
 * The problem being written: its words, its picture, what goes along by
 * itself, and how sending it went. What was written outlives closing the form
 * by mistake and a failed send; only a report that was sent clears it.
 */
export function useProblemReport(userId: string | null, open: boolean) {
  const [words, setWords] = useState("");
  const [picture, setPicture] = useState<{ file: File; url: string } | null>(null);
  const [state, setState] = useState<"writing" | "sending" | "sent">("writing");
  const [notice, setNotice] = useState<ProblemNotice | null>(null);
  const [device, setDevice] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setState("writing");
    setNotice(null);
    let current = true;
    void describeDevice().then((value) => current && setDevice(value));
    void getUiVersion().then((value) => current && setVersion(value));
    return () => {
      current = false;
    };
  }, [open]);

  const pictureUrl = picture?.url;
  useEffect(() => (pictureUrl ? () => URL.revokeObjectURL(pictureUrl) : undefined), [pictureUrl]);

  const choosePicture = useCallback((file: File) => {
    if (!PICTURE_TYPES.includes(file.type)) return setNotice({ kind: "pictureType" });
    if (file.size > MAX_PICTURE_BYTES) return setNotice({ kind: "pictureSize" });
    setNotice(null);
    setPicture({ file, url: URL.createObjectURL(file) });
  }, []);

  const removePicture = useCallback(() => {
    setNotice(null);
    setPicture(null);
  }, []);

  const canSend = Boolean(userId && words.trim()) && state === "writing";

  const send = async () => {
    if (!userId || !canSend) return;
    setState("sending");
    setNotice(null);
    try {
      const [file] = picture ? await convertFileAttachments([picture.file]) : [];
      await reportProblem(userId, {
        words: words.trim(),
        version: version ?? "unknown",
        device: device ?? (await describeDevice()),
        picture: file ? { name: file.name.slice(-255), mime: file.mime, data: file.dataB64 } : null,
      });
      setWords("");
      setPicture(null);
      setState("sent");
    } catch (error) {
      setNotice(noticeOf(error, picture !== null));
      setState("writing");
    }
  };

  return {
    words,
    setWords,
    picture,
    choosePicture,
    removePicture,
    state,
    notice,
    device,
    version,
    canSend,
    send,
  };
}
