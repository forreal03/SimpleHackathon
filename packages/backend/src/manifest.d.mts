// Types for manifest.mjs, which the MCP imports (packages/mcp/src/google/deploy.ts) to build appsscript.json.
export declare const BASE_SCOPES: string[];
export declare const ADDON_SCOPES: Record<string, string[]>;
export declare function manifest(options?: { addons?: string[]; timeZone?: string }): {
  timeZone: string;
  dependencies: Record<string, never>;
  exceptionLogging: string;
  runtimeVersion: string;
  webapp: { executeAs: string; access: string };
  oauthScopes: string[];
};
