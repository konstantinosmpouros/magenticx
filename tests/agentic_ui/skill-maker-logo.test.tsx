// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/shared/hooks/useSessionUserId", () => ({ useSessionUserId: () => "u1" }));

import { SkillTile } from "@/features/plugins/components/plugins_parts/SkillTile";
import { skillMakerSite } from "@/features/plugins/lib/skillMakers";

/** A skill shows the logo of who makes it; one with no known maker shows the Plugins icon. */
describe("a skill's maker", () => {
  it("is known by the source, and by the repository of one that ships with the app", () => {
    expect(skillMakerSite("anthropic")).toBe("anthropic.com");
    expect(skillMakerSite("anthropics/skills")).toBe("anthropic.com");
    expect(skillMakerSite("nvidia")).toBe("nvidia.com");
  });

  it("is nobody for a collection of other people's skills, an unknown source and the user's own", () => {
    expect(skillMakerSite("sickn33")).toBeNull();
    expect(skillMakerSite("somebody-new")).toBeNull();
    expect(skillMakerSite(null)).toBeNull();
  });

  it("draws the logo, and the Plugins icon when it does not load", () => {
    const { container } = render(<SkillTile source="cloudflare" />);
    const logo = screen.getByTestId("mcp-logo");
    expect(logo.getAttribute("src")).toContain("host=cloudflare.com");
    fireEvent.error(logo);
    expect(screen.queryByTestId("mcp-logo")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("draws the Plugins icon for the user's own", () => {
    const { container } = render(<SkillTile />);
    expect(screen.queryByTestId("mcp-logo")).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });
});
