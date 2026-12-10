export type HomePageView = "home" | "books" | "features" | "workflow" | "docs" | "faq";

export type NavView = HomePageView | "editor" | "outline" | "worldview" | "analysis" | "knowledge";

export type CreatorView = NavView | "login" | "register" | "forgot-password";

export const AUTH_VIEWS: CreatorView[] = ["login", "register", "forgot-password"];
export const PUBLIC_HOME_VIEWS: HomePageView[] = ["home", "features", "workflow", "docs", "faq"];
export const HOME_SHELL_VIEWS: HomePageView[] = ["home", "books", "features", "workflow", "docs", "faq"];

const VIEWS: CreatorView[] = [
  "home",
  "books",
  "features",
  "workflow",
  "docs",
  "faq",
  "editor",
  "outline",
  "worldview",
  "analysis",
  "knowledge",
  ...AUTH_VIEWS,
];

const NOVEL_SCOPED_VIEWS: CreatorView[] = ["editor", "outline", "worldview", "analysis", "knowledge"];
const NAVIGATION_EVENT = "creator:navigate";

export function isHomeShellView(view: CreatorView): view is HomePageView {
  return (HOME_SHELL_VIEWS as CreatorView[]).includes(view);
}

export function isPublicHomeView(view: CreatorView): boolean {
  return (PUBLIC_HOME_VIEWS as CreatorView[]).includes(view);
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
    const view = viewAt(url.pathname);
    if (url.origin !== window.location.origin || !view || AUTH_VIEWS.includes(view)) return;
    return creatorPath(view) + url.search;
  } catch {
    return;
  }
}

export function readCreatorLocation() {
  const view = viewAt(window.location.pathname) ?? "home";
  const query = new URLSearchParams(window.location.search);
  return {
    view,
    returnTo: safeReturnTo(query.get("returnTo")),
    novelId: NOVEL_SCOPED_VIEWS.includes(view) ? query.get("novelId") || "" : "",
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

/** Convert saved Hash links once; normal navigation uses History exclusively. */
export function normalizeCreatorLocation() {
  if (window.location.hash.startsWith("#/")) {
    const [path, search = ""] = window.location.hash.slice(1).split("?");
    const view = viewAt(path);
    if (view) {
      const query = new URLSearchParams(search);
      const previous = query.get("returnTo");
      if (previous && VIEWS.includes(previous as CreatorView)) {
        query.set("returnTo", creatorPath(previous as CreatorView));
      }
      const suffix = query.toString();
      window.history.replaceState(null, "", creatorPath(view) + (suffix ? `?${suffix}` : ""));
    }
  }
  if (window.location.pathname === "/home") {
    window.history.replaceState(null, "", "/" + window.location.search);
  }
}
