import { WORKSPACE_AUTH_SDK_VERSION } from "./authSdk";
import { WORKSPACE_AUTH_SDK_PACKAGES } from "./authSdkPackageData";

export function authSdkPackageResponse(version = WORKSPACE_AUTH_SDK_VERSION) {
  const encoded = Object.hasOwn(WORKSPACE_AUTH_SDK_PACKAGES, version) ? WORKSPACE_AUTH_SDK_PACKAGES[version] : undefined;
  if (!encoded) return new Response("Auth SDK version not found", {status: 404});
  return new Response(decodeBase64(encoded), {
    headers: {
      "Cache-Control": "public, max-age=3600, immutable",
      "Content-Disposition": `attachment; filename="workspace-auth-${version}.tgz"`,
      "Content-Type": "application/gzip"
    }
  });
}

function decodeBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
