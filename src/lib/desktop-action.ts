import { redirect } from "next/navigation";
import { currentStaff } from "./auth";
import { getStore, desktopEnabled } from "../../desktop/runtime.mjs";
import { runLocalCommand } from "../../desktop/query.mjs";
export { desktopEnabled };
export async function runDesktopAction<T>(action: string, fn: () => Promise<T>): Promise<T> {
  if (!desktopEnabled()) return fn();
  const staff = await currentStaff();
  if (!staff) redirect("/login");
  return await runLocalCommand(getStore(), staff, action, fn) as T;
}
