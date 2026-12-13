import { resolveModelBrand } from "@inklore/ui";
import type { ProviderProtocol } from "../api/adminApi";
import type { ModelType } from "../utils/modelCapabilities";
import { isProviderCompatibleWithModelType } from "../utils/modelCapabilities";
import { PRESET_VENDORS } from "../utils/protocolPresets";

export function formatVendorDisplay(vendorCode: string): string {
  const lower = vendorCode.trim().toLowerCase();
  const preset = PRESET_VENDORS.find((v) => v.code === lower);
  if (preset) return preset.name;
  return vendorCode
    ? vendorCode.charAt(0).toUpperCase() + vendorCode.slice(1)
    : "-";
}

export function deriveAutoProtocol(
  upstreamName: string,
  modelType: ModelType,
  existingProtocol?: string | null
): ProviderProtocol {
  if (existingProtocol && isProviderCompatibleWithModelType(existingProtocol, modelType)) {
    return existingProtocol.trim().toLowerCase() as ProviderProtocol;
  }
  const lower = upstreamName.trim().toLowerCase();
  const brand = resolveModelBrand({ name: upstreamName });
  if (
    (brand === "gemini" || lower.includes("gemini")) &&
    isProviderCompatibleWithModelType("gemini", modelType)
  ) {
    return "gemini";
  }
  if (
    (brand === "anthropic" || lower.includes("claude")) &&
    isProviderCompatibleWithModelType("anthropic", modelType)
  ) {
    return "anthropic";
  }
  if (
    (brand === "typesafe" || lower === "jev") &&
    isProviderCompatibleWithModelType("typesafe", modelType)
  ) {
    return "typesafe";
  }
  return "openai";
}

export function deriveVendorCode(upstreamName: string, protocol: ProviderProtocol): string {
  const brand = resolveModelBrand({
    name: upstreamName,
    protocol,
  });
  if (brand === "gemini") return "google";
  if (brand !== "generic") return brand;
  return protocol === "gemini" ? "google" : protocol;
}

export function getVisionCapabilityKeys(modelType: ModelType | null): {
  labelKey: string;
  descKey: string;
} {
  switch (modelType) {
    case "image":
      return {
        labelKey: "admin.models.cap_vision_image",
        descKey: "admin.models.cap_vision_image_desc",
      };
    case "decision":
      return {
        labelKey: "admin.models.cap_vision_decision",
        descKey: "admin.models.cap_vision_decision_desc",
      };
    case "embedding":
      return {
        labelKey: "admin.models.cap_vision_embedding",
        descKey: "admin.models.cap_vision_embedding_desc",
      };
    default:
      return {
        labelKey: "admin.models.cap_vision_llm",
        descKey: "admin.models.cap_vision_llm_desc",
      };
  }
}
