import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export function safeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "item";
}

export function randomId(): string {
  return Math.random().toString(16).slice(2, 10);
}

export function nowStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 23) + "Z";
}

export async function writeTextFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}
