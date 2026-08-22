export interface PakSetupOption {
  name: string;
  title: string;
  transport: number;
}

export interface PakTarget {
  deviceType: string;
  company?: string;
  summary?: string;
  products?: string[];
  setupOptions?: PakSetupOption[];
}

/** One modules/<id>.json file, plus the `id` derived from its filename. */
export interface PakModuleManifest {
  id: string;
  name: string;
  description?: string;
  author?: string;
  website?: string;
  version?: number | string;
  isDraft?: boolean;
  moduleType?: string;
  modulePath?: string;
  targets?: PakTarget[];
}
