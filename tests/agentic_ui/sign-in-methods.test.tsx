// @vitest-environment happy-dom
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Several sign-in providers, and linking sign-in methods to one account.
 *
 * Pinned: the sign-in page shows one button per provider the bridge runs, in
 * its order — Microsoft's own button for Entra, a neutral one for any other
 * IdP — and starts the flow with that provider; an older bridge (no provider
 * list) keeps the one Microsoft button. Settings → Security lists the methods
 * (Primary cannot be removed), Disconnect asks first and then calls the bridge,
 * Connect asks the bridge for the provider's URL and hands the browser to it, and
 * the card stays hidden when there is nothing to link or remove. The return
 * from the provider reopens Security with the right message, once.
 */

const { api, toast } = vi.hoisted(() => ({
  api: {
    getAuthConfig: vi.fn(),
    beginSignIn: vi.fn(),
    restoreSessionWhenReachable: vi.fn(),
    getSignInMethods: vi.fn(),
    startSignInLink: vi.fn(),
    removeSignInMethod: vi.fn(),
  },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));
// The night sky is a canvas animation; a stand-in keeps the DOM small.
vi.mock("@/features/auth/components/LoginSky", () => ({ LoginSky: () => <div data-testid="sky" /> }));

import Login from "@/pages/Login";
import { SignInMethodsCard } from "@/features/settings/components/profile_parts/SignInMethodsCard";
import { linkFailureKey, useSignInLinkReturn } from "@/features/settings/hooks/useSignInLinkReturn";
import { firstChoiceFirst, microsoftOnly, signInOptions } from "@/features/auth/lib/signInOptions";
import { ApiError } from "@/shared/lib/http";
import { AuthConfigSchema, SignInMethodsSchema } from "@/shared/lib/schemas";
import type { SignInMethods } from "@/shared/lib/types";

const assign = vi.fn();

function setLocation(search = "", pathname = "/login") {
  Object.defineProperty(window, "location", {
    value: { assign, search, pathname, origin: "http://localhost", href: `http://localhost${pathname}${search}` },
    writable: true,
    configurable: true,
  });
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  assign.mockReset();
  api.restoreSessionWhenReachable.mockResolvedValue(null);
  setLocation();
});

const ENTRA = { id: "entra", label: "Microsoft", kind: "entra" as const, brand: "microsoft" as const };
const KEYCLOAK = { id: "keycloak", label: "Keycloak", kind: "oidc" as const, brand: "keycloak" as const };

describe("contracts", () => {
  it("reads the provider list, skipping entries without an id, and an older bridge as none", () => {
    expect(
      AuthConfigSchema.parse({
        oidcEnabled: true,
        identityProvider: "entra",
        providers: [ENTRA, { label: "No id" }, { id: "okta", label: "", kind: "saml", brand: "kanidm" }],
      }).providers,
    ).toEqual([ENTRA, { id: "okta", label: "okta", kind: null, brand: null }]);
    expect(AuthConfigSchema.parse({ oidcEnabled: true, identityProvider: "entra" }).providers).toEqual([]);
  });

  it("fails closed on a missing limit and drops dates that do not parse", () => {
    const parsed = SignInMethodsSchema.parse({
      methods: [{ id: null, provider: "entra", label: "Microsoft", kind: "entra", primary: true, createdAt: "nope" }],
      linkable: [KEYCLOAK],
    });
    expect(parsed.maxLinked).toBe(0);
    expect(parsed.methods[0]).toMatchObject({ id: null, primary: true, createdAt: null, lastUsedAt: null });
  });
});

describe("sign-in options", () => {
  it("keeps the bridge's order and never dresses an unknown kind as Microsoft", () => {
    const options = signInOptions({ providers: [ENTRA, { id: "okta", label: "Okta", kind: null, brand: null }], identityProvider: "entra" });
    expect(options.map((o) => [o.id, o.kind])).toEqual([
      ["entra", "entra"],
      ["okta", "oidc"],
    ]);
    expect(microsoftOnly(options)).toBe(false);
  });

  it("puts the provider last signed in with first, and keeps the order otherwise", () => {
    const options = signInOptions({
      providers: [ENTRA, KEYCLOAK, { id: "zitadel", label: "Zitadel", kind: "oidc", brand: "zitadel" }],
      identityProvider: "entra",
    });
    expect(firstChoiceFirst(options, "zitadel").map((o) => o.id)).toEqual(["zitadel", "entra", "keycloak"]);
    expect(firstChoiceFirst(options, "gone").map((o) => o.id)).toEqual(["entra", "keycloak", "zitadel"]);
    expect(firstChoiceFirst(options, null).map((o) => o.id)).toEqual(["entra", "keycloak", "zitadel"]);
  });

  it("gives a supported IdP its own mark, and Microsoft's only to Entra", () => {
    const options = signInOptions({
      providers: [
        { id: "keycloak", label: "Keycloak", kind: "oidc", brand: "keycloak" },
        { id: "fake", label: "Fake", kind: "oidc", brand: "microsoft" },
      ],
      identityProvider: "entra",
    });
    expect(options.map((o) => o.brand)).toEqual(["keycloak", null]);
  });

  it("falls back to the one Microsoft button for an older bridge or no answer", () => {
    expect(signInOptions(null)).toEqual([{ id: null, label: "Microsoft", kind: "entra", brand: "microsoft" }]);
    expect(signInOptions({ providers: [], identityProvider: "entra" })).toEqual([
      { id: null, label: "Microsoft", kind: "entra", brand: "microsoft" },
    ]);
    expect(signInOptions({ providers: [], identityProvider: "oidc" })[0].kind).toBe("oidc");
  });
});

describe("the sign-in page", () => {
  const renderLogin = () =>
    render(
      <MemoryRouter>
        <Login />
      </MemoryRouter>,
    );

  it("shows one button per provider and starts the flow with the one clicked", async () => {
    api.getAuthConfig.mockResolvedValue({ providers: [ENTRA, KEYCLOAK], identityProvider: "entra" });
    renderLogin();
    const group = await screen.findByRole("group", { name: "Sign-in options" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Sign in with Microsoft", "Sign in with Keycloak"]);
    // Not only Microsoft: the texts don't name it.
    expect(screen.getByText("Use your organization's account to continue.")).toBeInTheDocument();
    expect(screen.queryByText(/Microsoft Entra ID/)).toBeNull();

    fireEvent.click(buttons[1]);
    expect(api.beginSignIn).toHaveBeenCalledWith({ provider: "keycloak", park: false });
    // One flow at a time: every button is held while the page unloads.
    expect(within(group).getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByText("Redirecting to Keycloak…")).toBeInTheDocument();
  });

  it("folds three or more providers behind More sign-in options, last used first", async () => {
    localStorage.setItem("mx_last_sign_in_provider", "zitadel");
    const ZITADEL = { id: "zitadel", label: "Zitadel", kind: "oidc" as const, brand: "zitadel" as const };
    api.getAuthConfig.mockResolvedValue({ providers: [ENTRA, KEYCLOAK, ZITADEL], identityProvider: "entra" });
    renderLogin();
    const group = await screen.findByRole("group", { name: "Sign-in options" });
    const more = within(group).getByRole("button", { name: "More sign-in options (2)" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Sign in with Zitadel",
      "More sign-in options (2)",
    ]);

    fireEvent.click(more);
    expect(within(group).getByRole("button", { name: "Fewer sign-in options" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(within(group).getByRole("button", { name: "Sign in with Keycloak" }));
    expect(api.beginSignIn).toHaveBeenCalledWith({ provider: "keycloak", park: false });
    expect(localStorage.getItem("mx_last_sign_in_provider")).toBe("keycloak");
    localStorage.removeItem("mx_last_sign_in_provider");
  });

  it("looks as it always did with only Microsoft, and adds an account with park", async () => {
    setLocation("?add=1");
    api.getAuthConfig.mockResolvedValue({ providers: [], identityProvider: "entra" });
    renderLogin();
    const button = await screen.findByRole("button", { name: "Sign in with Microsoft" });
    expect(screen.getByText(/Choose the Microsoft account to add/)).toBeInTheDocument();
    expect(screen.getByText("Secure single sign-on with Microsoft Entra ID")).toBeInTheDocument();
    fireEvent.click(button);
    expect(api.beginSignIn).toHaveBeenCalledWith({ provider: null, park: true });
  });

  it("keeps the Microsoft button when the options can't be read", async () => {
    api.getAuthConfig.mockRejectedValue(new ApiError("down", { status: 503 }));
    renderLogin();
    expect(await screen.findByRole("button", { name: "Sign in with Microsoft" })).toBeInTheDocument();
  });
});

describe("Settings → Security: sign-in methods", () => {
  const METHODS: SignInMethods = {
    methods: [
      {
        id: null,
        provider: "entra",
        label: "Microsoft",
        kind: "entra",
        brand: "microsoft",
        email: "maria@contoso.com",
        primary: true,
        createdAt: null,
        lastUsedAt: "2026-12-19T09:00:00Z",
      },
      {
        id: "m-1",
        provider: "keycloak",
        label: "Keycloak",
        kind: "oidc",
        brand: "keycloak",
        email: "maria@example.org",
        primary: false,
        createdAt: "2026-12-01T09:00:00Z",
        lastUsedAt: null,
      },
    ],
    linkable: [{ id: "okta", label: "Okta", kind: "oidc", brand: null }],
    maxLinked: 3,
  };

  const renderCard = () =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SignInMethodsCard userId="u-1" />
      </QueryClientProvider>,
    );

  it("lists every provider as a row; only a linked one can be disconnected", async () => {
    api.getSignInMethods.mockResolvedValue(METHODS);
    renderCard();
    const list = await screen.findByRole("list", { name: "Sign-in methods" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText("Primary")).toBeInTheDocument();
    expect(within(rows[0]).getByText(/maria@contoso\.com/)).toBeInTheDocument();
    expect(within(rows[0]).queryByRole("button")).toBeNull();
    expect(within(rows[1]).getByText(/Connected/)).toBeInTheDocument();
    expect(within(rows[1]).getByRole("button", { name: "Disconnect Keycloak" })).toBeInTheDocument();
    expect(within(rows[2]).getByText("Not connected")).toBeInTheDocument();
    expect(within(rows[2]).getByRole("button", { name: "Connect Okta" })).toBeInTheDocument();
  });

  it("removes a linked method only after the confirmation", async () => {
    api.getSignInMethods.mockResolvedValue(METHODS);
    api.removeSignInMethod.mockResolvedValue(undefined);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Keycloak" }));
    expect(api.removeSignInMethod).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Disconnect Keycloak?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(api.removeSignInMethod).toHaveBeenCalledWith("m-1"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Sign-in method disconnected" }));
    // The list is asked again.
    await waitFor(() => expect(api.getSignInMethods).toHaveBeenCalledTimes(2));
  });

  it("links by asking the bridge for the provider's URL and going there", async () => {
    api.getSignInMethods.mockResolvedValue(METHODS);
    api.startSignInLink.mockResolvedValue("https://okta.example.com/authorize?state=s");
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Okta" }));
    await waitFor(() => expect(api.startSignInLink).toHaveBeenCalledWith("okta"));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://okta.example.com/authorize?state=s"));
  });

  it("never hands the browser a URL that is not a web address", async () => {
    api.getSignInMethods.mockResolvedValue(METHODS);
    api.startSignInLink.mockResolvedValue("javascript:alert(1)");
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Connect Okta" }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(assign).not.toHaveBeenCalled();
    expect(toast.mock.calls[0][0]).toMatchObject({ title: "Could not start connecting Okta", variant: "destructive" });
  });

  it("holds Connect at the limit", async () => {
    api.getSignInMethods.mockResolvedValue({ ...METHODS, maxLinked: 1 });
    renderCard();
    expect(await screen.findByRole("button", { name: "Connect Okta" })).toBeDisabled();
    expect(screen.getByText(/most sign-in methods allowed \(1\)/)).toBeInTheDocument();
  });

  it("stays hidden with one provider and nothing linked, and on a bridge without the feature", async () => {
    api.getSignInMethods.mockResolvedValue({ methods: [METHODS.methods[0]], linkable: [], maxLinked: 3 });
    const { container, unmount } = renderCard();
    await waitFor(() => expect(api.getSignInMethods).toHaveBeenCalled());
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    unmount();

    api.getSignInMethods.mockRejectedValue(new ApiError("Not Found", { status: 404 }));
    const second = renderCard();
    await waitFor(() => expect(second.container).toBeEmptyDOMElement());
  });

  it("offers a retry when the list can't be read", async () => {
    // The hook tries twice on its own before it shows the error.
    const boom = new ApiError("boom", { status: 500 });
    api.getSignInMethods.mockRejectedValueOnce(boom).mockRejectedValueOnce(boom).mockResolvedValue(METHODS);
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }, { timeout: 4000 }));
    expect(await screen.findByRole("list", { name: "Sign-in methods" })).toBeInTheDocument();
  });
});

describe("coming back from linking", () => {
  const run = (entry: string, openProfilePanel = vi.fn()) => {
    const seen: { search: string } = { search: "" };
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
    );
    renderHook(
      () => {
        useSignInLinkReturn({ enabled: true, openProfilePanel });
        seen.search = useLocation().search;
      },
      { wrapper },
    );
    return { openProfilePanel, seen };
  };

  it("maps the bridge's reasons, and an unknown one to the generic message", () => {
    expect(linkFailureKey("in_use")).toBe("inUse");
    expect(linkFailureKey("mismatch")).toBe("mismatch");
    expect(linkFailureKey("constructor")).toBe("failed");
    expect(linkFailureKey(null)).toBe("failed");
  });

  it("opens Security, says it worked and drops the query", async () => {
    const { openProfilePanel, seen } = run("/?link=done");
    await waitFor(() => expect(openProfilePanel).toHaveBeenCalledWith("security"));
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith({ title: "Sign-in method connected" });
    expect(seen.search).toBe("");
  });

  it("explains a failure in its own words", async () => {
    run("/?link=failed&reason=in_use");
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0][0]).toEqual({
      title: "Sign-in method not connected",
      description: "That account already belongs to another mAgenticX account.",
      variant: "destructive",
    });
  });

  it("leaves other pages' queries alone", async () => {
    const { openProfilePanel } = run("/plugins?link=done");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(openProfilePanel).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});
