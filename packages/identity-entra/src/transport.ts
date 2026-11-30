import { EntraIdentityError } from "./config.ts";

export type EntraTransport = { fetcher: typeof fetch; timeoutMs?: number; now?: () => number };

export async function withDeadline<T>(ports: EntraTransport, action: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timeoutMs = Math.min(30_000, Math.max(1, ports.timeoutMs ?? 15_000));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await withinDeadline(action(controller.signal), controller.signal); }
  finally { clearTimeout(timer); controller.abort(); }
}

function withinDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void promise.catch(() => undefined); return Promise.reject(new EntraIdentityError(504, "entra_provider_timeout")); }
  return new Promise((resolve, reject) => {
    const abort = () => reject(new EntraIdentityError(504, "entra_provider_timeout"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function readProviderJson(ports: EntraTransport, url: string, signal: AbortSignal, code: string, maxBytes: number, init?: RequestInit): Promise<Record<string, unknown>> {
  if (signal.aborted) throw new EntraIdentityError(504, "entra_provider_timeout");
  let response: Response;
  try { response = await withinDeadline(ports.fetcher(url, { ...init, redirect: "error", signal }), signal); }
  catch (error) {
    if (signal.aborted) throw new EntraIdentityError(504, "entra_provider_timeout");
    if (error instanceof EntraIdentityError) throw error;
    throw new EntraIdentityError(502, code);
  }
  if (!response.ok || response.redirected || (response.url && response.url !== url)) {
    void response.body?.cancel().catch(() => undefined);
    throw new EntraIdentityError(502, code);
  }
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    throw new EntraIdentityError(502, code);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const part = await withinDeadline(reader.read(), signal);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) throw new EntraIdentityError(502, code);
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("invalid_json_object");
    return result as Record<string, unknown>;
  } catch (error) {
    if (error instanceof EntraIdentityError) throw error;
    throw new EntraIdentityError(502, code);
  } finally { void reader.cancel().catch(() => undefined); }
}
