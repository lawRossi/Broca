# @broca/features — Phase 3 shared artifact inventory

This package holds the single shared implementation consumed by the Web and
VS Code frontends in Phase 4. The only plugin contract is `createBrocaPlugin`.

## Plugin contract (Task 3.7)

```ts
createBrocaPlugin({
  platform,          // PlatformContext, constructed by the app
  navigation,        // NavigationPort (Web = vue-router; VS Code = currentPage)
  themes?,           // ThemeDefinition[]
  components?,       // ComponentOverride[]
}): Plugin & { usePlatform(): PlatformContext }
```

Install order is fixed: `createUIPlugin` first (reusing `BrocaThemeKey` /
`BrocaRegistryKey`), then `BrocaPlatformKey`, `BrocaNavigationKey`,
`BrocaFeedbackKey`. There is **no second inject system**: `usePlatform` is the
same function object exported by `@broca/protocol`.

### Web integration (Phase 4 / Task 4.1, 3 lines)

```ts
const platform = createWebPlatform()             // @/platform
const navigation = vueRouterNavigation(router)   // NavigationPort adapter
app.use(createBrocaPlugin({ platform, navigation }))
```

### VS Code integration (Phase 4 / Task 4.2, shared snippet for all three main entries)

```ts
const platform = createWebviewPlatform()         // ./platform
const navigation = currentPageNavigation()       // NavigationPort adapter
app.use(createBrocaPlugin({ platform, navigation }))
```

Both snippets are compile-checked in `src/plugin.example.ts`. Real app entry
files are **not** edited in Phase 3 (Web `main.ts` belongs to 4.1; VS Code
`main.ts` was frozen in 3.5b).

## Shared artifacts delivered in Phase 3

| Area | Entry point | Owner task |
|------|-------------|-----------|
| Domain stores (14 slices) | `src/stores/**` | 3.1 |
| Message chain components | `src/components/message/**` | 3.2a |
| Chat input + completion | `src/components/input/**` | 3.2b-1 |
| Dialogs + multi-select | `src/components/dialog/**` | 3.2b-2 |
| Session list + drawer | `src/components/session/**` | 3.2b-3 |
| Settings panels | `src/components/settings/**` | 3.2c |
| Screens + NavigationPort | `src/screens/**`, `src/navigation.ts` | 3.3 |
| Theme provider / selector | `src/themes/**` | 3.6 |
| Plugin contract | `src/plugin.ts` | 3.7 |

Phase 4 should only consume these APIs; no further API changes are planned.
