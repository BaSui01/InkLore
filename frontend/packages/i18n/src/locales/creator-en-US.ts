import { coreEnUS } from "./core-en-US";
import { writingEnUS } from "./writing";
import { homeEnUS } from "./home";
import { editorEnUS } from "./editor";
import { complianceEnUS } from "./compliance";
import { authEnUS } from "./auth";

export const creatorEnUS: Record<string, string> = {
  ...coreEnUS,
  ...writingEnUS,
  ...homeEnUS,
  ...editorEnUS,
  ...complianceEnUS,
  ...authEnUS,
};
