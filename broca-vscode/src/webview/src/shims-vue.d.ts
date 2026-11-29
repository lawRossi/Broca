declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  // Named type re-exported by @broca/features/src/index.ts from an SFC;
  // declared here so app-side tsc can consume the shared barrel.
  export interface AgentConfigForm {
    name: string
    role: string
    provider: string
    model: string
    tools: string[]
    skills: string[]
  }
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
