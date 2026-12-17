import { h } from '../core/dom'
import { bind, t } from '../core/i18n'
import { icon, type IconName } from '../core/icons'
import { tip } from '../core/tip'

interface Actions {
  save(as: boolean): void
  open(): void
  newTab(): void
  split(): void
  close(): void
}

type SaveState = 'loading' | 'save' | 'saving' | 'saved'

function command(name: string, image: IconName, keys: string, action: () => void): HTMLButtonElement {
  return h('button', { class: 'ctx-item', onclick: action },
    h('span', { class: 'ctx-icon', html: icon(image, 16) }), bind(h('span'), name), h('kbd', null, keys))
}

// Native popovers dismiss on Escape and outside clicks, even inside a split pane.
function dropdown(button: HTMLButtonElement, items: HTMLElement[], right = false): HTMLElement {
  const menu = h('div', { class: 'file-dropdown', popover: 'auto' }, items)
  button.popoverTargetElement = menu
  menu.addEventListener('beforetoggle', (e) => {
    if ((e as ToggleEvent).newState !== 'open') return
    const rect = button.getBoundingClientRect()
    menu.style.top = `${rect.bottom + 5}px`
    menu.style.left = `${Math.max(4, Math.min(right ? rect.right - 268 : rect.left, window.innerWidth - 272))}px`
  })
  menu.addEventListener('click', (e) => {
    if ((e.target as Element).closest('button')) menu.hidePopover?.()
  }, true)
  menu.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !menu.contains(e.relatedTarget as Node) && e.relatedTarget !== button) menu.hidePopover()
  })
  return h('div', { class: 'file-trigger' }, button, menu)
}

export class FileActions {
  private label = h('span', { 'aria-live': 'polite' })
  private glyph = h('span')
  private main = h('button', { class: 'save-main', 'aria-keyshortcuts': 'Control+S' }, this.glyph, this.label)
  private arrow = tip(bind(h('button', { class: 'save-arrow', html: icon('down', 15) }), 'common.saveAs', 'aria-label'), 'common.saveAs')
  private group = h('div', { class: 'save-group' })
  private split?: HTMLButtonElement
  private state: SaveState = 'loading'

  constructor(bar: HTMLElement, ribbon: boolean, actions: Actions, pdf: boolean) {
    this.main.onclick = () => actions.save(false)
    tip(this.main, pdf ? 'pdf.save' : 'common.save', pdf ? 'pdf.saveDesc' : undefined, 'Ctrl+S')
    const saveAs = () => command('common.saveAs', 'save', 'Ctrl+Shift+S', () => actions.save(true))
    this.group.append(this.main, dropdown(this.arrow, [saveAs()], true))
    if (ribbon) {
      const file = h('button', { class: 'tb-btn file-btn' }, bind(h('span'), 'common.file'), h('span', { html: icon('down', 13) }))
      bar.prepend(dropdown(file, [
        command('tab.newTab', 'plus', 'Ctrl+T', actions.newTab),
        command('start.open', 'folder', 'Ctrl+O', actions.open),
        h('div', { class: 'ctx-sep' }),
        command('common.save', 'save', 'Ctrl+S', () => actions.save(false)),
        saveAs(),
        h('div', { class: 'ctx-sep' }),
        command('tab.close', 'x', 'Ctrl+W', actions.close)
      ]))
      this.split = h('button', { class: 'tb-btn icon', html: icon('columns', 17), onclick: actions.split })
      bar.append(this.split)
    }
    const tools = h('div', { class: 'doc-tools' }, ...Array.from(bar.children))
    bar.classList.add('doc-toolbar')
    bar.append(tools, this.group)
    this.setState('loading')
  }

  setState(state: SaveState): void {
    this.state = state
    this.group.dataset.state = state
    this.main.disabled = this.arrow.disabled = state === 'saving' || state === 'loading'
    this.glyph.innerHTML = icon(state === 'saved' ? 'check' : 'save', 17)
    this.label.textContent = t(state === 'loading' ? 'common.save' : 'common.' + state)
  }

  refresh(rightPane: boolean): void {
    this.setState(this.state)
    if (!this.split) return
    const key = rightPane ? 'tab.splitBack' : 'tab.splitRight'
    tip(this.split, key, undefined, 'Ctrl+\\')
    this.split.setAttribute('aria-label', t(key))
  }
}
