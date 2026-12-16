export type Lang = 'ru' | 'en'
export type Dict = Record<string, string>

const dicts: Record<Lang, Dict> = { ru: {}, en: {} }

export function defineDict<T extends Dict>(ru: T, en: Record<keyof T, string>): void {
  Object.assign(dicts.ru, ru)
  Object.assign(dicts.en, en)
}

let lang: Lang = 'ru'

interface Binding {
  el: Element
  key: string
  attr: string
  vars?: Record<string, string | number>
}
const bindings = new Set<Binding>()
const listeners = new Set<() => void>()

export function t(key: string, vars?: Record<string, string | number>): string {
  let s = dicts[lang][key] ?? dicts.ru[key] ?? key
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v))
  return s
}

function apply(b: Binding): void {
  const v = t(b.key, b.vars)
  if (b.attr === 'text') b.el.textContent = v
  else b.el.setAttribute(b.attr, v)
}

// Привязывает текст/атрибут элемента к ключу перевода: обновляется при смене языка
export function bind<E extends Element>(
  el: E,
  key: string,
  attr: 'text' | 'title' | 'placeholder' | 'aria-label' | 'data-tip' | 'data-desc' = 'text',
  vars?: Record<string, string | number>
): E {
  const b: Binding = { el, key, attr, vars }
  bindings.add(b)
  apply(b)
  return el
}

export function getLang(): Lang {
  return lang
}

export function setLang(l: Lang): void {
  lang = l
  document.documentElement.lang = l
  pruneBindings()
  for (const b of bindings) apply(b)
  for (const cb of listeners) cb()
}

export function onLangChange(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function pruneBindings(): void {
  for (const b of [...bindings]) if (!b.el.isConnected) bindings.delete(b)
}
