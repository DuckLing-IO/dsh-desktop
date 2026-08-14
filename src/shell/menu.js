import { MENU_DEFINITIONS } from './menu-model.mjs'

const params = new URLSearchParams(location.search)
const menuId = params.get('menu')
const definition = MENU_DEFINITIONS[menuId]
const hasView = params.get('hasView') === '1'
const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
const closeBehavior = params.get('closeBehavior') === 'quit' ? 'quit' : 'background'
const notificationsEnabled = params.get('notificationsEnabled') !== '0'
const menu = document.querySelector('#menu')

document.documentElement.dataset.theme = theme
document.documentElement.dataset.input = 'keyboard'

document.addEventListener('pointermove', () => {
  document.documentElement.dataset.input = 'pointer'
}, { passive: true })

if (definition === undefined) {
  window.menuHost.dismiss()
} else {
  for (const item of definition.items) {
    if (item.type === 'separator') {
      const separator = document.createElement('div')
      separator.className = 'menu-separator'
      separator.setAttribute('role', 'separator')
      menu.append(separator)
      continue
    }
    if (item.type === 'label') {
      const label = document.createElement('div')
      label.className = 'menu-label'
      label.textContent = item.label
      menu.append(label)
      continue
    }

    const button = document.createElement('button')
    button.className = 'menu-item'
    button.type = 'button'
    button.dataset.command = item.command
    const checked = item.type === 'radio'
      ? closeBehavior === item.checkedValue
      : item.type === 'checkbox'
        ? notificationsEnabled
        : undefined
    button.setAttribute('role', item.type === 'radio' ? 'menuitemradio' : item.type === 'checkbox' ? 'menuitemcheckbox' : 'menuitem')
    if (checked !== undefined) button.setAttribute('aria-checked', String(checked))
    button.disabled = Boolean(item.requiresView && !hasView)

    if (checked !== undefined) {
      const mark = document.createElement('span')
      mark.className = `menu-check ${item.type}`
      mark.textContent = checked ? (item.type === 'radio' ? '●' : '✓') : ''
      mark.setAttribute('aria-hidden', 'true')
      button.append(mark)
    }

    const label = document.createElement('span')
    label.className = 'menu-item-label'
    label.textContent = item.label
    button.append(label)

    if (item.shortcut) {
      const shortcut = document.createElement('span')
      shortcut.className = 'menu-shortcut'
      shortcut.textContent = item.shortcut
      shortcut.setAttribute('aria-hidden', 'true')
      button.append(shortcut)
    }

    button.addEventListener('click', () => window.menuHost.command(item.command))
    menu.append(button)
  }

  requestAnimationFrame(() => {
    menu.querySelector('.menu-item:not(:disabled)')?.focus()
  })
}

function enabledItems() {
  return [...menu.querySelectorAll('.menu-item:not(:disabled)')]
}

document.addEventListener('keydown', event => {
  document.documentElement.dataset.input = 'keyboard'
  if (event.key === 'Escape') {
    event.preventDefault()
    window.menuHost.dismiss()
    return
  }

  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const items = enabledItems()
  if (items.length === 0) return
  const current = items.indexOf(document.activeElement)
  let next
  if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = items.length - 1
  else if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
  else next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
  items[next].focus()
})
