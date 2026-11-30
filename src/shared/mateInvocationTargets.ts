export function invocationTargetMatchesPrincipal(targets: string[], principal: {userId:string;departmentId?:string;departmentPath?:string[]}) {
  const userId = normalizeTargetValue(principal.userId);
  const departmentLineage = Array.from(new Set([
    normalizeDepartmentPath(principal.departmentId ?? ""),
    ...(principal.departmentPath ?? []).map(normalizeDepartmentPath)
  ].filter(Boolean)));

  return targets.some((target) => {
    const normalized = target.trim().toLowerCase();
    if (normalized.startsWith("user:")) return normalizeTargetValue(normalized.slice("user:".length)) === userId;
    if (!normalized.startsWith("department:")) return false;
    const departmentTarget = normalizeDepartmentPath(normalized.slice("department:".length));
    return Boolean(departmentTarget) && departmentLineage.some((value) => value === departmentTarget || value.startsWith(`${departmentTarget}/`));
  });
}

function normalizeDepartmentPath(value: string) {
  return value.split("/").map(normalizeTargetValue).filter(Boolean).join("/");
}

function normalizeTargetValue(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

