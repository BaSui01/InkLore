import React from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import { cn } from "../utils/cn";
import { Button } from "./Button";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string | number;
  fullScreen?: boolean;
  onReset?: () => void;
  className?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

function isChunkLoadError(error: Error | null): boolean {
  if (!error) return false;
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(
    error.message
  );
}

/**
 * 统一路由与异步分包错误边界：兜底 ChunkLoadError 与运行时渲染异常，提供重试与刷新恢复路径。
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const chunkError = isChunkLoadError(error);
    const title = chunkError ? "页面资源已更新或加载失败" : "页面渲染出现异常";
    const description = chunkError
      ? "检测到应用资源版本变化或网络波动，请重试加载或刷新页面以获取最新版本。"
      : "当前视图遇到未预期错误，你的已保存数据不受影响，可尝试重新加载该区域或刷新页面。";

    return (
      <div
        role="alert"
        className={cn(
          "w-full flex items-center justify-center p-6 bg-[var(--bg-canvas)] text-[var(--text-primary)]",
          this.props.fullScreen ? "min-h-dvh" : "flex-1 min-h-[320px]",
          this.props.className
        )}
      >
        <div className="inklore-glass-card w-full max-w-md rounded-2xl border border-[var(--border-decorative)] bg-[var(--bg-surface)] p-6 shadow-xl space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl border border-[var(--status-danger)]/30 bg-[var(--status-danger)]/12 text-[var(--status-danger)] flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="text-base font-semibold tracking-tight text-[var(--text-primary)]">
                {title}
              </h2>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                {description}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <Button
              type="button"
              variant="outline"
              size="sm"
              icon={<RotateCcw className="w-3.5 h-3.5" />}
              onClick={this.handleRetry}
            >
              重试
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={this.handleReload}
            >
              刷新页面
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
