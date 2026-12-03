// @vitest-environment happy-dom
/**
 * A picture from another site in an answer's own text is kept on the answer:
 * the first time it is shown the bridge fetches it once and saves it as an
 * attachment with its URL (`POST /remote-images/{user}/messages/{conv}/{msg}`),
 * and from then on it is shown from that attachment's blob, with no request to
 * the site. While the answer is still being written it is displayed through
 * the bridge (`GET /remote-images/{user}?url=…`) and saved once it is stored.
 * The saved image is never listed as one of the message's files.
 */
import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MessageImagesProvider } from "@/features/chat/components/message_parts/MessageImagesProvider";
import { MessageAttachments } from "@/features/chat/components/message_parts/MessageAttachments";
import { useConversationRemoteImages } from "@/features/chat/hooks/useConversationRemoteImages";
import { RemoteImageSaverContext } from "@/features/chat/lib/remoteImageSaver";
import type { SetConversationMessages } from "@/features/chat/handlers/conversations";
import { transformAttachment } from "@/shared/lib/consts/transforms/message";
import type { AttachmentOut, MessageOut } from "@/shared/lib/types";
import { MarkdownImage } from "@/shared/ui/markdown-image";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const DOCKER = "https://www.docker.com/app/uploads/2025/07/MCP-Gateway-blog-Fig.png";
const SAVE_PATH = "/api/v1/remote-images/u1/messages/c1/m1";
const DOWNLOAD_PATH = "/api/v1/attachments/download/u1/c1/m1/blob-1";
const PROXY_SRC = `/api/v1/remote-images/u1?url=${encodeURIComponent(DOCKER)}`;

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
const pathOf = (input: RequestInfo | URL) => String(input instanceof Request ? input.url : input);
const calls = (path: string, method?: string) =>
  fetchMock.mock.calls.filter(
    ([input, init]) => pathOf(input) === path && (!method || (init?.method ?? "GET") === method),
  );

const wireSaved = {
  id: "att-1",
  file_name: "MCP-Gateway-blog-Fig.png",
  mime_type: "image/png",
  size_bytes: 3,
  created_at: "2026-12-03T10:00:00Z",
  blob_id: "blob-1",
  origin: "remote_image",
  source_url: DOCKER,
};
const savedAttachment = transformAttachment(wireSaved);

const answer = (overrides: Partial<MessageOut> = {}): MessageOut =>
  ({
    id: "m1",
    sender: "ai",
    content: `See ![Gateway diagram](${DOCKER}).`,
    attachments: [],
    created_at: new Date(),
    updated_at: new Date(),
    streamingStatus: "completed",
    ...overrides,
  }) as MessageOut;

/** The chat page in small: the open conversation's messages, its saver, an answer's images. */
function Chat({ initial, streaming = false, copies = 1 }: { initial: MessageOut; streaming?: boolean; copies?: number }) {
  const [messages, setMessages] = useState<MessageOut[]>([initial]);
  const setConversationMessages: SetConversationMessages = (updater) =>
    setMessages((prev) => (typeof updater === "function" ? updater(prev) : updater));
  const saver = useConversationRemoteImages({ userId: "u1", conversationId: "c1", setConversationMessages });
  const message = streaming ? { ...messages[0], streamingStatus: "running" } : messages[0];
  return (
    <RemoteImageSaverContext.Provider value={saver}>
      <MessageImagesProvider message={message} streaming={streaming}>
        {Array.from({ length: copies }, (_, index) => (
          <MarkdownImage key={index} src={DOCKER} alt="Gateway diagram" />
        ))}
      </MessageImagesProvider>
      <output data-testid="attachment-count">{messages[0].attachments.length}</output>
    </RemoteImageSaverContext.Provider>
  );
}

const shownImage = (container: HTMLElement) =>
  container.querySelector("img:not([data-testid=site-icon])") as HTMLImageElement | null;

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:saved");
  URL.revokeObjectURL = vi.fn();
});

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = "mx_csrf=tok";
  useWorkspaceStore.setState({ isLoggedIn: true, userId: "u1", pendingDeletion: false } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  useWorkspaceStore.setState({ isLoggedIn: false, userId: null } as never);
});

const imageBytes = () => new Response(new Blob(["png"], { type: "image/png" }), { status: 200 });
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("an answer's remote image, saved on the answer", () => {
  it("is shown from its saved attachment, with no request to the site or the bridge's proxy", async () => {
    fetchMock.mockImplementation(async () => imageBytes());
    const { container } = render(<Chat initial={answer({ attachments: [savedAttachment] })} />);

    await waitFor(() => expect(shownImage(container)?.getAttribute("src")).toBe("blob:saved"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls(DOWNLOAD_PATH)).toHaveLength(1);
    expect(container.querySelector(`img[src="${DOCKER}"]`)).toBeNull();
    expect(screen.getByRole("link", { name: /docker\.com/ })).toHaveAttribute("href", DOCKER);
  });

  it("holds its place with a frame and saves it once, however often it renders", async () => {
    let answerSave: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(async (input, init) => {
      if (pathOf(input) === SAVE_PATH && init?.method === "POST") {
        return new Promise<Response>((resolve) => {
          answerSave = resolve;
        });
      }
      return imageBytes();
    });
    // Two copies of the same image in one answer, then re-renders.
    const { container, rerender } = render(<Chat initial={answer()} copies={2} />);

    expect(screen.getAllByTestId("markdown-remote-image-skeleton")).toHaveLength(2);
    expect(shownImage(container)).toBeNull();
    rerender(<Chat initial={answer()} copies={2} />);
    rerender(<Chat initial={answer()} copies={2} />);

    await waitFor(() => expect(calls(SAVE_PATH, "POST")).toHaveLength(1));
    const [, init] = calls(SAVE_PATH, "POST")[0];
    expect(JSON.parse(String(init?.body))).toEqual({ url: DOCKER });
    expect(new Headers(init?.headers).get("X-CSRF-Token")).toBe("tok");

    await act(async () => answerSave(json(wireSaved)));
    await waitFor(() =>
      expect(container.querySelectorAll('img[src="blob:saved"]')).toHaveLength(2),
    );
    // The saved row went into the message on screen.
    expect(screen.getByTestId("attachment-count")).toHaveTextContent("1");
    expect(calls(SAVE_PATH, "POST")).toHaveLength(1);
    expect(calls(PROXY_SRC)).toHaveLength(0);
  });

  it("is a link chip when the bridge has no image to keep", async () => {
    fetchMock.mockImplementation(async () => json({ detail: "No image." }, 404));
    const { container } = render(<Chat initial={answer()} />);

    const chip = await screen.findByRole("link", { name: /Gateway diagram/ });
    expect(chip).toHaveAttribute("href", DOCKER);
    expect(chip).toHaveAttribute("rel", "noopener noreferrer nofollow");
    expect(shownImage(container)).toBeNull();
    expect(screen.queryByTestId("markdown-remote-image-skeleton")).toBeNull();
    expect(calls(SAVE_PATH, "POST")).toHaveLength(1);
  });

  it("while the answer is written, is displayed through the bridge and saved only once it is stored", async () => {
    fetchMock.mockImplementation(async (input, init) =>
      pathOf(input) === SAVE_PATH && init?.method === "POST" ? json(wireSaved) : imageBytes(),
    );
    const { container, rerender } = render(<Chat initial={answer()} streaming />);

    expect(shownImage(container)?.getAttribute("src")).toBe(PROXY_SRC);
    rerender(<Chat initial={answer()} streaming />);
    expect(calls(SAVE_PATH, "POST")).toHaveLength(0);

    // The run ends: the answer is stored, so its image is saved, once, and
    // the picture stays on screen until the saved copy replaces it.
    rerender(<Chat initial={answer()} />);
    expect(shownImage(container)?.getAttribute("src")).toBe(PROXY_SRC);
    await waitFor(() => expect(shownImage(container)?.getAttribute("src")).toBe("blob:saved"));
    expect(calls(SAVE_PATH, "POST")).toHaveLength(1);
    expect(screen.queryByTestId("markdown-remote-image-skeleton")).toBeNull();
  });

  it("is only displayed outside an answer's text, as before", () => {
    const { container } = render(<MarkdownImage src={DOCKER} alt="Gateway diagram" />);
    expect(shownImage(container)?.getAttribute("src")).toBe(PROXY_SRC);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("a saved remote image on the wire and in the file lists", () => {
  it("carries its origin and source URL through the attachment transform", () => {
    expect(savedAttachment).toMatchObject({
      id: "att-1",
      blobId: "blob-1",
      origin: "remote_image",
      sourceUrl: DOCKER,
    });
    expect(transformAttachment({ ...wireSaved, origin: "nonsense" }).origin).toBe("upload");
  });

  it("is not listed among the message's files", () => {
    const upload: AttachmentOut = {
      id: "att-up",
      name: "notes.txt",
      mime: "text/plain",
      timestamp: new Date(),
      blobId: "blob-up",
      origin: "upload",
    };
    render(
      <MessageAttachments
        message={answer({ attachments: [upload, savedAttachment] })}
        isImageFile={(attachment) =>
          String((attachment as { mime?: string }).mime ?? "").startsWith("image/")
        }
        onDownloadAttachment={vi.fn()}
        onPreviewAttachment={vi.fn()}
        onImageClick={vi.fn()}
      />,
    );
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
    expect(screen.queryByText("MCP-Gateway-blog-Fig.png")).toBeNull();
    expect(screen.queryAllByRole("img")).toHaveLength(0);
  });
});
