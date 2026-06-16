import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

function directPathExists(command: string): boolean | undefined {
  if (command.includes("/") || command.includes("\\")) return existsSync(command);
  return undefined;
}

export function commandExists(command: string, timeout = 1500): boolean {
  const direct = directPathExists(command);
  if (direct !== undefined) return direct;
  const result = spawnSync("sh", ["-lc", `command -v ${JSON.stringify(command)} >/dev/null 2>&1`], {
    stdio: "ignore",
    timeout,
  });
  return result.status === 0;
}

export function commandResponds(command: string, args = ["--version"], timeout = 2000): boolean {
  const direct = directPathExists(command);
  if (direct === false) return false;
  const result = spawnSync(command, args, { stdio: "ignore", timeout });
  return !result.error;
}
