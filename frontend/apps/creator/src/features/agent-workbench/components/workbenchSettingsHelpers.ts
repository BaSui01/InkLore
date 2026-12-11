import { getApiSDK } from "@inklore/transport";
import type { AgentApprovalMode } from "@inklore/contracts";
import type { AgentMotionPack } from "../types";

export const MOTION_PACKS: Array<{
  id: AgentMotionPack;
  nameZh: string;
  nameEn: string;
  tagZh: string;
  tagEn: string;
}> = [
  {
    id: "ink_flow",
    nameZh: "墨韵流光",
    nameEn: "Ink Flow",
    tagZh: "东方书卷气质",
    tagEn: "Editorial Signature",
  },
  {
    id: "minimal_pulse",
    nameZh: "极简呼吸",
    nameEn: "Minimal Pulse",
    tagZh: "沉浸低干扰",
    tagEn: "Low Distraction",
  },
  {
    id: "orbital_radar",
    nameZh: "星轨雷达",
    nameEn: "Orbital Radar",
    tagZh: "多代理编排感",
    tagEn: "Multi-Agent Telemetry",
  },
  {
    id: "brush_stroke",
    nameZh: "狼毫落纸",
    nameEn: "Brush Stroke",
    tagZh: "宣纸笔锋律动",
    tagEn: "Calligraphy Nib",
  },
  {
    id: "prism_wave",
    nameZh: "凌波律动",
    nameEn: "Prism Wave",
    tagZh: "三频声谱共振",
    tagEn: "Harmonic Spectrum",
  },
  {
    id: "clockwork_astrolabe",
    nameZh: "天工仪轨",
    nameEn: "Celestial Astrolabe",
    tagZh: "机械天文刻度",
    tagEn: "Precision Clockwork",
  },
  {
    id: "zen_ripple",
    nameZh: "止水涟漪",
    nameEn: "Zen Ripple",
    tagZh: "同心静谧扩散",
    tagEn: "Tranquil Ripple",
  },
  {
    id: "reduced",
    nameZh: "静默无障碍",
    nameEn: "Reduced Motion",
    tagZh: "零动态干扰",
    tagEn: "Accessibility Safe",
  },
];

export async function uploadCreatorAvatarChunked(
  file: File,
  onProgress: (pct: number) => void
): Promise<string> {
  const completed = await getApiSDK().files.uploadChunked(file, "avatar", {
    chunkSize: 1024 * 1024,
    onProgress,
  });
  return `/v1/platform/files/${completed.id}/download`;
}

export const APPROVAL_OPTIONS: Array<{
  value: AgentApprovalMode;
  labelKey: string;
  descZh: string;
  descEn: string;
}> = [
  {
    value: "decision_auto",
    labelKey: "approvalMode.decision_auto",
    descZh: "由判别式模型智能代审常规写操作",
    descEn: "Decision model auto-vets routine writes",
  },
  {
    value: "yolo",
    labelKey: "approvalMode.yolo",
    descZh: "无确认阻断，适合连续自动生成",
    descEn: "No pauses for autonomous generation",
  },
  {
    value: "high_risk_only",
    labelKey: "approvalMode.high_risk_only",
    descZh: "仅删除或覆盖等高风险操作需确认",
    descEn: "Prompt only before destructive edits",
  },
  {
    value: "review_all",
    labelKey: "approvalMode.review_all",
    descZh: "全部写入操作均需作者逐项确认",
    descEn: "Review every write action manually",
  },
];

export function formatReceiptTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatBillingTier(tier: string, zh: boolean): string {
  const normalized = tier.trim().toLowerCase();
  if (!normalized) return "";
  switch (normalized) {
    case "standard":
      return zh ? "标准" : "Standard";
    case "fast":
      return zh ? "极速" : "Fast";
    case "ultrafast":
      return zh ? "超速" : "Ultrafast";
    case "batch":
      return zh ? "批处理" : "Batch";
    case "economy":
    case "eco":
      return zh ? "经济" : "Economy";
    case "priority":
      return zh ? "优先" : "Priority";
    default:
      return tier;
  }
}

export function formatWalletStatus(status: string, zh: boolean): string {
  const normalized = status.trim().toLowerCase();
  if (normalized === "frozen") return zh ? "已冻结" : "Frozen";
  if (normalized === "disabled") return zh ? "已停用" : "Disabled";
  return zh ? "正常" : "Active";
}

export function formatBillingGroupName(groupName: string, groupCode: string, zh: boolean): string {
  const trimmedName = groupName.trim();
  const trimmedCode = groupCode.trim().toLowerCase();
  if (trimmedName && trimmedName.toLowerCase() !== "default") return trimmedName;
  if (!trimmedCode || trimmedCode === "default") {
    return zh ? "默认分组" : "Default Group";
  }
  return groupCode;
}

export function formatBillingGroupMeta(
  groupCode: string,
  groupName: string,
  ratio: number,
  zh: boolean
): string {
  const code = groupCode.trim();
  const ratioLabel = zh ? `倍率 ${ratio}x` : `${ratio}x Multiplier`;
  if (!code || code.toLowerCase() === "default" || code === groupName.trim()) {
    return ratioLabel;
  }
  return `${code} · ${ratioLabel}`;
}
