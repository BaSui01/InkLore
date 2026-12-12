export type HomePageView = "home" | "books" | "features" | "workflow" | "docs" | "faq";

export type EditorPanelTarget = "outline" | "worldview" | "knowledge" | "analysis";

export type NavView = HomePageView | "editor";

export type CreatorView = NavView | "login" | "register" | "forgot-password";

export const AUTH_VIEWS: CreatorView[] = ["login", "register", "forgot-password"];
export const PUBLIC_HOME_VIEWS: HomePageView[] = ["home", "features", "workflow", "docs", "faq"];
export const HOME_SHELL_VIEWS: HomePageView[] = ["home", "books", "features", "workflow", "docs", "faq"];

const LEGACY_PANEL_VIEWS: EditorPanelTarget[] = ["outline", "worldview", "knowledge", "analysis"];

const VIEWS: CreatorView[] = [
  "home",
  "books",
  "features",
  "workflow",
  "docs",
  "faq",
  "editor",
  ...AUTH_VIEWS,
];

const NOVEL_SCOPED_VIEWS: CreatorView[] = ["editor"];
const NAVIGATION_EVENT = "creator:navigate";

export function parseEditorPanel(raw: string | null): EditorPanelTarget | undefined {
  if (!raw) return undefined;
  return LEGACY_PANEL_VIEWS.includes(raw as EditorPanelTarget)
    ? (raw as EditorPanelTarget)
    : undefined;
}

function legacyPanelFromPath(pathname: string): EditorPanelTarget | undefined {
  const clean = pathname.startsWith("/") ? pathname.slice(1) : pathname;
  return parseEditorPanel(clean);
}

export function isHomeShellView(view: CreatorView): view is HomePageView {
  return (HOME_SHELL_VIEWS as CreatorView[]).includes(view);
}

export function isPublicHomeView(view: CreatorView): boolean {
  return (PUBLIC_HOME_VIEWS as CreatorView[]).includes(view);
}

export function editorPath(novelId?: string, panel?: EditorPanelTarget): string {
  const params = new URLSearchParams();
  if (novelId) {
    params.set("novelId", novelId);
  }
  if (panel) {
    params.set("panel", panel);
    if (!novelId && panel === "knowledge") {
      params.set("agentWorkspace", "1");
    }
  }
  const qs = params.toString();
  return qs ? `/editor?${qs}` : "/editor";
}

export function creatorPath(view: CreatorView, novelId?: string): string {
  const base = view === "home" ? "/" : `/${view}`;
  if (novelId && NOVEL_SCOPED_VIEWS.includes(view)) {
    return `${base}?${new URLSearchParams({ novelId })}`;
  }
  return base;
}

function viewAt(path: string): CreatorView | undefined {
  if (path === "/" || path === "/home") return "home";
  return VIEWS.find((view) => path === creatorPath(view));
}

/** Only existing, same-origin content routes can be authentication return targets. */
export function safeReturnTo(value: string | null): string | undefined {
  if (!value?.startsWith("/") || value.startsWith("//") || value.includes("\\")) return;
  try {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin) return;

    const legacyPanel = legacyPanelFromPath(url.pathname);
    if (legacyPanel) {
      const nextParams = new URLSearchParams(url.search);
      nextParams.set("panel", legacyPanel);
      if (!nextParams.get("novelId") && legacyPanel === "knowledge") {
        nextParams.set("agentWorkspace", "1");
      }
      return `/editor?${nextParams.toString()}`;
    }

    const view = viewAt(url.pathname);
    if (!view || AUTH_VIEWS.includes(view)) return;
    return creatorPath(view) + url.search;
  } catch {
    return;
  }
}

export function readCreatorLocation() {
  const legacyPanel = legacyPanelFromPath(window.location.pathname);
  const query = new URLSearchParams(window.location.search);
  if (legacyPanel) {
    return {
      view: "editor" as CreatorView,
      returnTo: undefined,
      novelId: query.get("novelId") || "",
      panel: legacyPanel,
    };
  }
  const view = viewAt(window.location.pathname) ?? "home";
  return {
    view,
    returnTo: safeReturnTo(query.get("returnTo")),
    novelId: NOVEL_SCOPED_VIEWS.includes(view) ? query.get("novelId") || "" : "",
    panel: view === "editor" ? parseEditorPanel(query.get("panel")) : undefined,
  };
}

export function authPath(view: CreatorView, returnTo?: string): string {
  const target = safeReturnTo(returnTo ?? null);
  return creatorPath(view) + (target ? `?${new URLSearchParams({ returnTo: target })}` : "");
}

export function navigateCreator(path: string, replace = false) {
  if (window.location.pathname + window.location.search + window.location.hash === path) return;
  window.history[replace ? "replaceState" : "pushState"](null, "", path);
  window.dispatchEvent(new Event(NAVIGATION_EVENT));
}

export function subscribeCreatorLocation(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(NAVIGATION_EVENT, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(NAVIGATION_EVENT, listener);
  };
}

/** Convert saved Hash links and legacy standalone workbench paths once; normal navigation uses History exclusively. */
export function normalizeCreatorLocation() {
  if (window.location.hash.startsWith("#/")) {
    const [path, search = ""] = window.location.hash.slice(1).split("?");
    const legacyFromHash = legacyPanelFromPath(path);
    if (legacyFromHash) {
      const query = new URLSearchParams(search);
      query.set("panel", legacyFromHash);
      if (!query.get("novelId") && legacyFromHash === "knowledge") {
        query.set("agentWorkspace", "1");
      }
      window.history.replaceState(null, "", `/editor?${query.toString()}`);
      return;
    }
    const view = viewAt(path);
    if (view) {
      const query = new URLSearchParams(search);
      const previous = query.get("returnTo");
      if (previous) {
        const safePrev = safeReturnTo(previous.startsWith("/") ? previous : `/${previous}`);
        if (safePrev) {
          query.set("returnTo", safePrev);
        }
      }
      const suffix = query.toString();
      window.history.replaceState(null, "", creatorPath(view) + (suffix ? `?${suffix}` : ""));
    }
  }

  const legacyPanel = legacyPanelFromPath(window.location.pathname);
  if (legacyPanel) {
    const query = new URLSearchParams(window.location.search);
    query.set("panel", legacyPanel);
    if (!query.get("novelId") && legacyPanel === "knowledge") {
      query.set("agentWorkspace", "1");
    }
    window.history.replaceState(null, "", `/editor?${query.toString()}`);
    return;
  }

  if (window.location.pathname === "/home") {
    window.history.replaceState(null, "", "/" + window.location.search);
  }
}
