import { useRef, useEffect, useState, useCallback, useMemo } from "react";

export interface GraphicCaptchaProps {
  onCaptchaChange?: (captcha: { id: string }) => void;
  width?: number;
  height?: number;
  className?: string;
  refreshTitle?: string;
  unavailableTitle?: string;
}

const CAPTCHA_PALETTE: ReadonlyArray<readonly [string, string, string]> = [
  ["#eeeae1", "--bg-transparent", "transparent"],
  ["#273449", "--bg-transparent", "transparent"],
  ["#6b7280", "--border-control", "#98a69b"],
  ["#94a3b8", "--border-control", "#718076"],
  ["#526071", "--text-muted", "#6b766e"],
  ["#b5c0d0", "--text-muted", "#a4b0a6"],
  ["#1d4ed8", "--auth-captcha-a", "#386252"],
  ["#93c5fd", "--auth-captcha-a", "#a8c6ad"],
  ["#4338ca", "--auth-captcha-b", "#687354"],
  ["#a5b4fc", "--auth-captcha-b", "#c1c997"],
  ["#15803d", "--auth-captcha-c", "#9a6544"],
  ["#86efac", "--auth-captcha-c", "#d5a57e"],
  ["#b45309", "--auth-captcha-d", "#914d43"],
  ["#fde68a", "--auth-captcha-d", "#d49288"],
  ["#b91c1c", "--auth-captcha-e", "#3f5549"],
  ["#fca5a5", "--auth-captcha-e", "#a9c0b0"],
  ["#6d28d9", "--auth-captcha-b", "#c1c997"],
  ["#c4b5fd", "--auth-captcha-b", "#c1c997"],
];

function resolveThemeColor(cssVar: string, fallback: string): string {
  if (fallback === "transparent") return "transparent";
  if (typeof window === "undefined" || typeof document === "undefined") {
    return fallback;
  }
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
  return value || fallback;
}

export function GraphicCaptcha({
  onCaptchaChange,
  width = 128,
  height = 44,
  className = "",
  refreshTitle = "点击更换验证码",
  unavailableTitle = "验证码加载失败",
}: GraphicCaptchaProps) {
  const [rawServerSvg, setRawServerSvg] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [themeTick, setThemeTick] = useState(0);
  const onCaptchaChangeRef = useRef(onCaptchaChange);
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    onCaptchaChangeRef.current = onCaptchaChange;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // 监听根节点主题类名与样式变量变化，实时重算 SVG Data URL 配色
  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(() => {
      setThemeTick((t) => t + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-accent", "data-audience", "style"],
    });
    return () => observer.disconnect();
  }, []);

  // 对 SVG 实施主题适配并剥离脚本依赖，通过 data:image/svg+xml 渲染进 <img> 隔离 DOM 上下文
  const adaptedSvgDataUrl = useMemo(() => {
    if (!rawServerSvg) return null;
    void themeTick;

    let svg = rawServerSvg;
    svg = svg.replace(/<svg\s+([^>]*?)>/i, (_, attrs: string) => {
      let cleaned = attrs
        .replace(/width="[^"]*"/gi, 'width="100%"')
        .replace(/height="[^"]*"/gi, 'height="100%"')
        .replace(/style="[^"]*"/gi, 'style="background:transparent;display:block;"');
      if (!/xmlns=/i.test(cleaned)) {
        cleaned = `xmlns="http://www.w3.org/2000/svg" ${cleaned}`;
      }
      if (!/viewBox=/i.test(cleaned)) {
        cleaned = `viewBox="0 0 ${width} ${height}" ${cleaned}`;
      }
      return `<svg ${cleaned}>`;
    });

    svg = svg.replace(/\.c-bg\{[^}]*\}/gi, ".c-bg{fill:transparent;}");

    for (const [hex, cssVar, fallback] of CAPTCHA_PALETTE) {
      const resolved = resolveThemeColor(cssVar, fallback);
      svg = svg.replace(new RegExp(hex, "gi"), resolved);
    }

    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [rawServerSvg, themeTick, width, height]);

  // 图形验证码只允许使用服务端签发的一次性挑战，点击验证码本身即可刷新。
  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    onCaptchaChangeRef.current?.({ id: "" });
    setRawServerSvg(null);
    setIsLoading(true);
    try {
      const res = await fetch("/v1/auth/captcha", {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error("captcha unavailable");
      const body = await res.json();
      if (!mountedRef.current || seq !== seqRef.current) return;
      if (typeof body?.data?.svg !== "string" || typeof body?.data?.captcha_id !== "string") {
        throw new Error("invalid captcha response");
      }
      setRawServerSvg(body.data.svg);
      onCaptchaChangeRef.current?.({ id: body.data.captcha_id });
    } catch {
      if (!mountedRef.current || seq !== seqRef.current) return;
      // API 不可用时禁止本地伪造挑战与绕过校验。
      setRawServerSvg(null);
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <button
      type="button"
      onClick={() => { void refresh(); }}
      title={refreshTitle}
      aria-label={refreshTitle}
      className={`h-[46px] flex items-center justify-center rounded-[15px] bg-[var(--auth-glass-input,var(--bg-paper))] border border-[var(--auth-glass-border,var(--border-control))] hover:border-[var(--focus-ring)] hover:bg-[var(--auth-glass-input-hover,var(--bg-surface))] active:scale-[0.98] backdrop-blur-xl shadow-[var(--control-glass-shadow,0_1px_2px_rgba(0,0,0,0.05))] transition-all cursor-pointer shrink-0 select-none overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${className}`}
      style={{ width }}
    >
      {adaptedSvgDataUrl ? (
        <img
          src={adaptedSvgDataUrl}
          alt=""
          aria-hidden="true"
          width={width}
          height={height}
          draggable={false}
          decoding="async"
          className="pointer-events-none block w-full h-full select-none"
        />
      ) : (
        <div
          role="status"
          className="px-2 text-center text-[10px] leading-tight text-[var(--text-muted)] flex items-center justify-center"
          style={{ width, height }}
        >
          {isLoading ? refreshTitle : unavailableTitle}
        </div>
      )}
    </button>
  );
}
