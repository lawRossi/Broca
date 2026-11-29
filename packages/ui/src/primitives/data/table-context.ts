import type { InjectionKey } from 'vue'

export interface TableColumn {
  prop?: string
  label: string
  width?: string
  minWidth?: string
  fixed?: boolean | string
  className?: string
  sortable?: boolean
}

export interface TableContext {
  register(column: TableColumn): void
  unregister(label: string): void
}

export const TABLE_CONTEXT: InjectionKey<TableContext> = Symbol('broca-table')
