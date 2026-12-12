import { coreEnUS } from "./core-en-US";
import { adminEnUS } from "./admin";
import { authEnUS } from "./auth";
import { mailEnUS } from "./mail";

export const adminEnUSBundle: Record<string, string> = {
  ...coreEnUS,
  ...adminEnUS,
  ...authEnUS,
  ...mailEnUS,
};
