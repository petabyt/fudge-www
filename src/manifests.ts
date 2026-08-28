import raw from "virtual:pak-manifests";
import type { PakModuleManifest } from "./backend/manifest";

/** All modules/*.json manifests, embedded at build time by the pak-manifests Vite plugin. */
export const manifests = raw as PakModuleManifest[];
