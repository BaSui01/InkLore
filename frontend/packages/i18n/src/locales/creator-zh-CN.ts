import { coreZhCN } from "./core-zh-CN";
import { writingZhCN } from "./writing";
import { homeZhCN } from "./home";
import { editorZhCN } from "./editor";
import { complianceZhCN } from "./compliance";
import { authZhCN } from "./auth";

export const creatorZhCN: Record<string, string> = {
  ...coreZhCN,
  ...writingZhCN,
  ...homeZhCN,
  ...editorZhCN,
  ...complianceZhCN,
  ...authZhCN,
};
