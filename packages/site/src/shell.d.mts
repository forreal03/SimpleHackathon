// Types for shell.mjs, which the MCP imports (packages/mcp/src/site/publish.ts) to write the page shells when it
// publishes an event's site (SITE-4).
export declare function createShells(options: {
  event: { kit: { version: string }; site: Record<string, unknown>; event: Record<string, unknown> };
  strings: Record<string, Record<string, string>>;
  baseUrl?: string;
  endpoint?: string;
  demo?: boolean;
  kitVersion?: string;
}): Record<string, string>;
