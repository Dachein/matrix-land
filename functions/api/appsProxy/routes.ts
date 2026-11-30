import { json } from "../http.ts";
import type { ApiRouteHandler } from "../routeTypes.ts";

// These single-segment service endpoints share /api/apps with catalog app IDs.
// Reserve them before the generic catalog detail route consumes the request.
const appsServiceRoots = new Set([
  "apps", "skills", "resources", "mates", "inventory", "owner-transfers",
  "hub-access", "mcp-apps", "mate-templates", "public-apps", "health"
]);

export const dispatchAppsRoutes: ApiRouteHandler = async (context, services, path) => {
  if (context.request.method === "POST" && path === "apps/token") {
    return json(await services.appsTokenApi.issueAppsToken(context));
  }

  if (context.request.method === "POST" && path === "mcp/token") {
    return json(await services.appsTokenApi.issueAppsToken(context));
  }

  const singleSegment = path.match(/^apps\/([^/]+)$/)?.[1];
  if (context.request.method === "GET" && (path === "apps" || singleSegment && !appsServiceRoots.has(singleSegment))) return undefined;
  if (path === "apps" || path.startsWith("apps/")) {
    return await services.appsProxyApi.proxyAppsWorkerRequest(context, path);
  }

  return undefined;
};
