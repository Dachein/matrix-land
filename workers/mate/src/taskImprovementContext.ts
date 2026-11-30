import { z } from "zod";

const feedbackId = z.uuid();

export function taskImprovementContext(value: unknown) {
  if (!value || typeof value !== "object" || !("recordType" in value) || value.recordType !== "improvement"
    || !("recordId" in value)) return undefined;
  const id = feedbackId.safeParse(value.recordId);
  if (!id.success) return undefined;
  const locale = "locale" in value ? value.locale : undefined;
  return {
    recordType: "improvement",
    recordId: id.data,
    ...(locale === "en" || locale === "zh-CN" ? { locale } : {})
  };
}
