import { coreZhCN } from "./core-zh-CN";
import { adminZhCN } from "./admin";
import { authZhCN } from "./auth";
import { mailZhCN } from "./mail";

export const adminZhCNBundle: Record<string, string> = {
  ...coreZhCN,
  ...adminZhCN,
  ...authZhCN,
  ...mailZhCN,
};
