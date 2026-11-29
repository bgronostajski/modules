// The part of the Workers runtime module that the Run routes of the Worker build use (src/pages/run/), for `tsc` and
// `astro check`, which run without @cloudflare/workers-types (tsconfig.json `types: ["node"]`).
declare module 'cloudflare:workers' {
  export const env: {
    ASSETS: { fetch(input: Request | string): Promise<Response> }
    /** `1` logs every Run data resource a render reads (lib/emit/run-assets-worker.ts). */
    RUN_DATA_LOG?: string
  }
}
