// Minimal types for @biowasm/aioli 3.2.4 (the package ships none). Only what msaClient.ts uses.
declare module "@biowasm/aioli" {
  export interface AioliTool {
    tool: string;
    version: string;
    program?: string;
    urlPrefix?: string;
    /** Re-create the module after each run (needed for tools whose main() can run only once, like MUSCLE). */
    reinit?: boolean;
  }
  export interface AioliConfig {
    urlCDN?: string;
    printInterleaved?: boolean;
    debug?: boolean;
    /** "prd" = urlCDN as given; "stg" would switch to Biowasm's staging CDN. */
    env?: "prd" | "stg";
  }
  export interface AioliCli {
    mount(files: { name: string; data: string | Blob }[]): Promise<string[]>;
    exec(command: string): Promise<{ stdout: string; stderr: string } | string>;
    cat(path: string): Promise<string | false>;
    close(): Promise<void>;
  }
  /** `await new Aioli(...)` resolves to the worker proxy. */
  const Aioli: new (tools: (string | AioliTool)[], config?: AioliConfig) => Promise<AioliCli>;
  export default Aioli;
}
