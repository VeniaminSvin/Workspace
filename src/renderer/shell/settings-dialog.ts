import { h } from '../core/dom'
import { icon } from '../core/icons'
import { bind, t } from '../core/i18n'
import { getSettings, patchSettings } from '../core/state'
import {updates} from './tools'
import { modal } from '../core/modal'

export async function openSettings(): Promise<void> {
  const s = getSettings()
  const info = await window.api.appInfo()

  const seg = <T extends string>(
    value: T,
    options: { value: T; label: string; labelKey?: string }[],
    onChange: (v: T) => void
  ): HTMLElement => {
    const root = h('div', { class: 'seg' })
    for (const o of options) {
      const b = h('button', { class: `seg-btn ${o.value === value ? 'on' : ''}`, onclick: () => {
        root.querySelectorAll('.seg-btn').forEach((x) => x.classList.remove('on'))
        b.classList.add('on')
        onChange(o.value)
      } }, o.labelKey ? bind(h('span'), o.labelKey) : o.label)
      root.append(b)
    }
    return root
  }

  const hintsSwitch = h('button', {
    class: `switch ${s.hints ? 'on' : ''}`,
    role: 'switch',
    'aria-checked': String(s.hints),
    onclick: () => {
      const on = !getSettings().hints
      hintsSwitch.classList.toggle('on', on)
      hintsSwitch.setAttribute('aria-checked', String(on))
      patchSettings({ hints: on })
    }
  })

  bind(hintsSwitch, 'settings.hints', 'aria-label')

  const assocMsg = h('div', { class: 'muted small', role: 'status' })
  const register = bind(h('button', { class: 'btn primary' }), 'settings.assocRegister')
  const remove = bind(h('button', { class: 'btn' }), 'settings.assocRemove')
  async function changeAssociations(adding: boolean): Promise<void> {
    if (!info.packaged || info.platform !== 'win32') {
      assocMsg.textContent = t('settings.assocDev')
      return
    }
    register.disabled = remove.disabled = true
    assocMsg.textContent = ''
    try {
      if (adding) await window.api.registerAssociations()
      else await window.api.unregisterAssociations()
      assocMsg.textContent = t(adding ? 'settings.assocDone' : 'settings.assocRemoved')
    } catch (error) {
      console.error('Workspace file associations:', error)
      assocMsg.textContent = t(adding ? 'settings.assocRegisterFailed' : 'settings.assocRemoveFailed')
    } finally {
      register.disabled = remove.disabled = false
    }
  }
  register.onclick = () => changeAssociations(true)
  remove.onclick = () => changeAssociations(false)

  const body = h(
    'div',
    { class: 'settings' },
    h(
      'div',
      { class: 'set-row' },
      bind(h('div', { class: 'set-label' }), 'settings.language'),
      seg(
        s.lang,
        [
          { value: 'ru', label: 'Русский' },
          { value: 'en', label: 'English' }
        ],
        (v) => patchSettings({ lang: v })
      )
    ),
    h(
      'div',
      { class: 'set-row' },
      bind(h('div', { class: 'set-label' }), 'settings.theme'),
      seg(
        s.theme,
        [
          { value: 'light', label: '', labelKey: 'settings.themeLight' },
          { value: 'dark', label: '', labelKey: 'settings.themeDark' },
          { value: 'system', label: '', labelKey: 'settings.themeSystem' }
        ],
        (v) => patchSettings({ theme: v })
      )
    ),
    h(
      'div',
      { class: 'set-row' },
      h('div', null, bind(h('div', { class: 'set-label' }), 'settings.hints'), bind(h('div', { class: 'muted small' }), 'settings.hintsDesc')),
      hintsSwitch
    ),
    h(
      'div',
      { class: 'set-block' },
      bind(h('div', { class: 'set-label' }), 'settings.assoc'),
      bind(h('div', { class: 'muted small' }), 'settings.assocDesc'),
      info.portable ? bind(h('div', { class: 'small' }), 'settings.assocPortable') : null,
      h('div', { class: 'set-actions' }, register, remove),
      assocMsg
    ),
    updates(info.version,!!info.portable),
    h(
      'div',
      { class: 'set-block about' },
      h('span', { html: icon('info', 16) }),
      h('span', null, `Workspace · `, bind(h('span'), 'settings.version', 'text', { v: info.version }))
    )
  )

  const dialog = modal({
    title: t('settings.title'),
    body,
    width: 520,
    buttons: [{ key: 'ok', label: t('common.close'), primary: true }]
  })
  bind(dialog.el.querySelector('.modal-title')!, 'settings.title')
  bind(dialog.el.querySelector('.modal-head button')!, 'common.close', 'aria-label')
  bind(dialog.el.querySelector('.modal-foot button')!, 'common.close')
}
