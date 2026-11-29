# Ui* 交互态对照表（Task 2.4）

范围：Task 2.2a / 2.2b-1 / 2.2b-2 / 2.2b-3 交付的全部 34 个 `Ui*` 组件。`default / hover-focus / disabled / required-error` 四态以组件测试为证据；不适用的组件（宿主/容器/列定义/图标）标注 N/A 与原因。

| 组件 | default | hover-focus | disabled | required-error | 证据 |
|---|---|---|---|---|---|
| UiButton | ✅ | ✅ | ✅ | N/A（非表单控件） | `packages/ui/src/primitives/form/UiButton.test.ts` |
| UiInput | ✅ | ✅ | ✅ | ✅ | `UiInput.test.ts` |
| UiSelect | ✅ | ✅ | ✅ | ✅ | `UiSelect.test.ts` |
| UiOption | ✅ | ✅ | ✅ | N/A（选项 partner） | `UiOption.test.ts` |
| UiSwitch | ✅ | ✅ | ✅ | N/A（布尔控件） | `UiSwitch.test.ts` |
| UiCheckbox | ✅ | ✅ | ✅ | ✅ | `UiCheckbox.test.ts` |
| UiCheckboxGroup | ✅ | ✅ | ✅ | ✅ | `UiCheckboxGroup.test.ts` |
| UiForm | ✅ | ✅ | N/A（容器） | ✅（汇总校验） | `UiForm.test.ts` |
| UiFormItem | ✅ | ✅ | ✅ | ✅ | `UiFormItem.test.ts` |
| UiInputNumber | ✅ | ✅ | ✅ | ✅ | `UiInputNumber.test.ts` |
| UiAutocomplete | ✅ | ✅ | ✅ | ✅ | `UiAutocomplete.test.ts` |
| UiRadio | ✅ | ✅ | ✅ | N/A（单选控件） | `UiRadio.test.ts` |
| UiRadioGroup | ✅ | ✅ | ✅ | ✅ | `UiRadioGroup.test.ts` |
| UiRadioButton | ✅ | ✅ | ✅ | N/A（单选 partner） | `UiRadioButton.test.ts` |
| UiDialog | ✅ | ✅（焦点陷阱；`closeOnPressEscape=false` 拒 Esc、`showClose=false` 无关闭按钮） | ✅（closeOnClickModal=false） | N/A（`modal=false` 非模态 + `draggable` 头部拖拽、`alignCenter` 居中） | `overlay.test.ts`（含新增 2 例） |
| UiDrawer | ✅ | ✅（焦点陷阱） | ✅（beforeClose） | N/A | `overlay.test.ts` |
| UiTooltip | ✅ | ✅（showAfter/hover） | ✅（disabled） | N/A | `overlay.test.ts` |
| UiDropdown | ✅ | ✅（键盘展开） | N/A | N/A | `overlay.test.ts` |
| UiDropdownMenu | ✅ | ✅ | N/A | N/A | `overlay.test.ts` |
| UiDropdownItem | ✅ | ✅ | ✅（aria-disabled） | N/A | `overlay.test.ts` |
| UiToast | ✅ | ✅ | N/A | ✅（error 类型） | `overlay.test.ts` |
| UiToastHost | ✅ | ✅ | N/A | ✅（assertive live region） | `overlay.test.ts` |
| UiConfirm | ✅ | ✅（焦点陷阱） | ✅（cancel） | ✅（alertdialog） | `overlay.test.ts` |
| UiConfirmHost | ✅ | ✅ | N/A | ✅ | `overlay.test.ts` |
| UiTable | ✅ | ✅（排序按钮） | N/A | ✅（空/加载态） | `data.test.ts` |
| UiTableColumn | ✅ | ✅（partner） | N/A | N/A | `data.test.ts` |
| UiPagination | ✅ | ✅ | ✅（边界禁用） | N/A | `data.test.ts` |
| UiTag | ✅ | ✅ | N/A | ✅（danger 类型） | `data.test.ts` |
| UiTabs | ✅ | ✅（方向键） | ✅（disabled pane） | N/A | `data.test.ts` |
| UiTabPane | ✅ | N/A（容器） | ✅ | N/A | `data.test.ts` |
| UiProgress | ✅ | N/A（只读指示） | N/A | ✅（exception 状态） | `data.test.ts` |
| UiCollapse | ✅ | ✅ | N/A（容器） | N/A | `data.test.ts` |
| UiCollapseItem | ✅ | ✅（Enter/Space） | ✅（disabled header） | N/A | `data.test.ts` |
| UiIcon | ✅ | ✅（size/spin） | N/A | N/A | `icons.test.ts`（40 个语义名逐个验证） |

> 视觉基线截图见 `capture-matrix.md`；四态的“hover-focus”在 jsdom 中以 `focus-visible`/焦点管理行为验证，真实像素对照由 Playwright 快照承担。
