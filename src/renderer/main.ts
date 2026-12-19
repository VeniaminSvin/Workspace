import './styles/base.css'
import './styles/shell.css'
import './styles/components.css'
import './styles/tools.css'
import './locales/shell'
import './locales/pdf'
import { applyInitial, loadSettings, onSettings } from './core/state'
import { setupTooltips } from './core/tip'
import { App } from './shell/app'

async function boot(): Promise<void> {
  await loadSettings()
  applyInitial()
  setupTooltips()
  const app = new App(document.getElementById('app')!)
  onSettings((_s, keys) => app.onSettingsChanged(keys as string[]))
  await app.start()
  ;(window as unknown as { __app: App }).__app = app
}

boot().catch((e) => {
  console.error(e)
  document.getElementById('app')!.textContent = `Ошибка запуска: ${e}`
})
