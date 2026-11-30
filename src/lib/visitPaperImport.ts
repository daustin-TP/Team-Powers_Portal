import type { TemplateField } from "../components/VisitTemplateForm";
import { preparePhoto } from "./photoUpload.ts";

export type PaperAnswer = { field: TemplateField; value: string };

async function photoForImport(file: File) {
  const ready = await preparePhoto(file, { forceJpeg: true, maxEdge: 2200, maxBytes: 1.4 * 1024 * 1024 });
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("The paper form photo could not be read."));
    reader.readAsDataURL(ready);
  });
}

export async function readPaperPages(files: File[], token: string, title: string, fields: TemplateField[]) {
  const values = new Map<string, Set<string>>();
  const failures: string[] = [];
  for (const file of files) {
    try {
      const image = await photoForImport(file);
      const response = await fetch("/api/visit-paper-import", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ image, title, fields }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "The page could not be read.");
      for (const field of fields) {
        const raw = payload.answers?.[field.key];
        if (typeof raw !== "string" || !raw.trim()) continue;
        const value = field.options ? field.options.find(option => option.toLowerCase() === raw.trim().toLowerCase()) : raw.trim();
        if (!value) continue;
        const seen = values.get(field.key) ?? new Set<string>();
        seen.add(value);
        values.set(field.key, seen);
      }
    } catch (error) {
      failures.push(`${file.name}: ${error instanceof Error ? error.message : "The page could not be read."}`);
    }
  }
  const answers = fields.flatMap(field => {
    const seen = values.get(field.key);
    return seen?.size === 1 ? [{ field, value: [...seen][0] }] : [];
  });
  return { answers, failures, conflicts: [...values.values()].filter(seen => seen.size > 1).length };
}

export function mergePaperAnswers<T extends object>(form: T, answers: PaperAnswer[]): { form: T; applied: number } {
  const next = structuredClone(form);
  let applied = 0;
  for (const { field, value } of answers) {
    const path = field.key.split(".");
    if (path.some(part => !/^[a-zA-Z0-9_]+$/.test(part) || ["__proto__", "prototype", "constructor"].includes(part))) continue;
    let target = next as Record<string, unknown>;
    for (const parent of path.slice(0, -1)) {
      if (!Object.hasOwn(target, parent)) target[parent] = {};
      target = target[parent] as Record<string, unknown>;
    }
    const key = path[path.length - 1];
    if (target[key]) continue;
    let answer: string | boolean = value.trim();
    if (field.options && !field.options.includes(answer)) continue;
    if (field.type === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(answer)) continue;
    if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(answer)) continue;
    if (key === "rating" || field.key === "goals.posted") answer = answer.toLowerCase().replace("/", "");
    if (key === "completed") answer = answer === "Yes";
    if (answer === "") continue;
    target[key] = answer;
    applied++;
  }
  return { form: next, applied };
}
