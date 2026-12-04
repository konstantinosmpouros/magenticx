// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { usePageEntrance } from "@/shared/hooks/usePageEntrance";

/**
 * The pages that slide in over the chat (Plugins, Agents, Artifacts,
 * Automations, Workflows) play their entrance only when the user arrives from
 * inside the app. On the app's first load (a refresh) the page paints at rest:
 * the entrance then showed the chat through a half-transparent, scaled page —
 * a blur that an interrupted animation could leave on screen.
 */

function Page() {
  const initial = usePageEntrance();
  return <p data-testid="initial">{String(initial)}</p>;
}

function Chat() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate("/plugins?tab=mcp")}>
      Plugins
    </button>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<Chat />} />
        <Route path="/plugins" element={<Page />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("a page's entrance", () => {
  it("is skipped when the page is the first one the app loads (a refresh)", () => {
    renderAt("/plugins?tab=mcp");
    expect(screen.getByTestId("initial").textContent).toBe("false");
  });

  it("is played when the user arrives from inside the app", async () => {
    renderAt("/");
    fireEvent.click(screen.getByRole("button", { name: "Plugins" }));
    expect((await screen.findByTestId("initial")).textContent).toBe("hidden");
  });
});
