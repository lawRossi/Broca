<script lang="ts">
/**
 * Task 1.2 — the single render entry for `root` contributions (overlays, toasts).
 *
 * Written with a render function on purpose: with no `root` contribution it returns
 * `null`, so mounting the outlet unconditionally adds **zero** nodes to the tree (a
 * template `v-if` would leave a `<!--v-if-->` placeholder comment). A host therefore
 * renders byte-identical DOM whether or not the extension surface exists.
 */
import { computed, defineComponent, h } from 'vue'
import { useExtensionRegistryOrNull } from './keys'

export default defineComponent({
  name: 'ExtensionOutlet',
  setup() {
    const registry = useExtensionRegistryOrNull()
    const entries = computed(() => registry?.roots() ?? [])

    return () => {
      const roots = entries.value
      if (roots.length === 0) return null
      return h(
        'div',
        { class: 'broca-extension-outlet', 'data-testid': 'extension-outlet' },
        roots.map((entry) => h(entry.component, { key: `${entry.extensionId}:${entry.id}` })),
      )
    }
  },
})
</script>
