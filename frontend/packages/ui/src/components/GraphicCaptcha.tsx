import { useRef, useEffect, useState, useCallback } from "react";

export interface GraphicCaptchaProps {
  onCaptchaChange?: (captcha: { id: string }) => void;
  width?: number;
  height?: number;
  className?: string;
  refreshTitle?: string;
  unavailableTitle?: string;
}

export function GraphicCaptcha({
  onCaptchaChange,
  width = 128,
  height = 44,
  className = "",
  refreshTitle = "点击更换验证码",
  unavailableTitle = "验证码加载失败",
}: GraphicCaptchaProps) {
  const [serverSvg, setServerSvg] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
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

  // 对 SVG 实施主题适配，并保持透明底纹以无缝融入液态玻璃容器
  const adaptSvg = useCallback((rawSvg: string): string => {
    let svg = rawSvg;
    svg = svg.replace(/<svg\s+([^>]*?)>/i, (_, attrs) => {
      const cleaned = attrs
        .replace(/width="[^"]*"/g, 'width="100%"')
        .replace(/height="[^"]*"/g, 'height="100%"')
        .replace(/style="[^"]*"/g, 'style="background:transparent;user-select:none;display:block;"');
      return `<svg ${cleaned}>`;
    });

    svg = svg.replace(/\.c-bg\{[^}]*\}/gi, ".c-bg{fill:transparent;}");

    const palette: Record<string, string> = {
      "#eeeae1": "transparent",
      "#273449": "transparent",
      "#6b7280": "var(--border-control, #98a69b)",
      "#94a3b8": "var(--border-control, #718076)",
      "#526071": "var(--text-muted, #6b766e)",
      "#b5c0d0": "var(--text-muted, #a4b0a6)",
      "#1d4ed8": "var(--auth-captcha-a, #386252)",
      "#93c5fd": "var(--auth-captcha-a, #a8c6ad)",
      "#4338ca": "var(--auth-captcha-b, #687354)",
      "#a5b4fc": "var(--auth-captcha-b, #c1c997)",
      "#15803d": "var(--auth-captcha-c, #9a6544)",
      "#86efac": "var(--auth-captcha-c, #d5a57e)",
      "#b45309": "var(--auth-captcha-d, #914d43)",
      "#fde68a": "var(--auth-captcha-d, #d49288)",
      "#b91c1c": "var(--auth-captcha-e, #3f5549)",
      "#fca5a5": "var(--auth-captcha-e, #a9c0b0)",
      "#6d28d9": "var(--auth-captcha-b, #c1c997)",
      "#c4b5fd": "var(--auth-captcha-b, #c1c997)",
    };
    for (const [color, value] of Object.entries(palette)) {
      svg = svg.replace(new RegExp(color, "gi"), value);
    }
    return svg;
  }, []);

  // 图形验证码只允许使用服务端签发的一次性挑战，点击验证码本身即可刷新。
  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    onCaptchaChangeRef.current?.({ id: "" });
    setServerSvg(null);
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
      setServerSvg(adaptSvg(body.data.svg));
      onCaptchaChangeRef.current?.({ id: body.data.captcha_id });
    } catch {
      if (!mountedRef.current || seq !== seqRef.current) return;
      // API 不可用时禁止本地伪造挑战与绕过校验。
      setServerSvg(null);
    } finally {
      if (mountedRef.current && seq === seqRef.current) {
        setIsLoading(false);
      }
    }
  }, [adaptSvg]);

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
      {serverSvg ? (
        <div
          className="pointer-events-none flex items-center justify-center w-full h-full"
          style={{ width, height }}
          dangerouslySetInnerHTML={{ __html: serverSvg }}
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
