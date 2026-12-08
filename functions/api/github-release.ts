import { proxyGithubRelease } from "../../src/backend/githubReleaseProxy";

export function onRequest(context: { request: Request }): Promise<Response> {
    return proxyGithubRelease(context.request);
}
