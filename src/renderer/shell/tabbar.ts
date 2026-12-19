import { h, clear } from '../core/dom'
import { icon } from '../core/icons'
import { tip } from '../core/tip'
import { bind, t } from '../core/i18n'
import type { Doc } from './doc'

export interface TabBarHost {
  docs(): Doc[]
  isShown(doc: Doc): boolean
  isFocused(doc: Doc): boolean
  activate(doc: Doc): void
  close(doc: Doc): void
  detach(doc:Doc,x:number,y:number):void
  reopen():void
  newTab(): void
  moveTab(id: string, targetId: string, after: boolean): void
  menu(doc: Doc, x: number, y: number): void
}

const KIND_ICON = { start: 'start', word: 'word', excel: 'excel', pdf: 'pdf', text: 'text', vector: 'vector' } as const

export class TabBar {
  private list = h('div', { id: 'tabs', role: 'tablist' })
  private prev = this.scrollButton('left', 'tab.scrollLeft')
  private next = this.scrollButton('right', 'tab.scrollRight')
  readonly el = h('div', { class: 'tab-strip' }, this.prev, this.list, this.next)
  readonly plus: HTMLElement

  constructor(private host: TabBarHost) {
    this.plus = tip(
      bind(h('button', { class: 'tab-plus', html: icon('plus', 17), onclick: () => host.newTab() }), 'tab.newTab', 'aria-label'),
      'tab.newTab',
      'tab.newTabDesc',
      'Ctrl+T'
    )
    this.plus.oncontextmenu=e=>{e.preventDefault();host.reopen()}
    this.list.addEventListener('wheel', (e) => {
      if (e.ctrlKey || this.prev.hidden || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
      e.preventDefault()
      this.list.scrollLeft += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 32 : 1)
    }, { passive: false })
    this.list.addEventListener('scroll', () => this.updateArrows())
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.layout()).observe(this.el)
  }

  private scrollButton(dir: 'left' | 'right', label: string): HTMLButtonElement {
    return tip(bind(h('button', {
      class: 'tab-scroll', hidden: true, html: icon(dir, 16),
      onclick: () => {
        this.list.scrollLeft += (dir === 'left' ? -1 : 1) * Math.max(84, this.list.clientWidth - 84)
      }
    }), label, 'aria-label'), label)
  }

  private updateArrows(): void {
    this.prev.disabled = this.list.scrollLeft <= 0
    this.next.disabled = this.list.scrollLeft + this.list.clientWidth >= this.list.scrollWidth - 1
  }

  private layout(): void {
    // Measure against the entire strip so the arrows disappear as soon as the tabs fit.
    const fits = this.list.scrollWidth <= this.el.clientWidth
    this.prev.hidden = this.next.hidden = fits
    if (!fits) {
      this.list.querySelector<HTMLElement>('.focused')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      this.updateArrows()
    }
  }

  render(): void {
    const prev = this.list.scrollLeft
    clear(this.list)
    for (const doc of this.host.docs()) this.list.append(this.tab(doc))
    this.list.scrollLeft = prev
    this.layout()
  }

  private tab(doc: Doc): HTMLElement {
    const shown = this.host.isShown(doc)
    const focused = this.host.isFocused(doc)
    const closeBtn = tip(
      h('button', {
        class: 'tab-close',
        html: icon('x', 14),
        onmousedown: (e: Event) => e.stopPropagation(),
        onclick: (e: Event) => {
          e.stopPropagation()
          this.host.close(doc)
        },
        'aria-label': t('tab.close')
      }),
      'tab.close',
      undefined,
      'Ctrl+W'
    )
    const el = h(
      'div',
      {
        class: `tab k-${doc.kind} ${shown ? 'shown' : ''} ${focused ? 'focused' : ''} ${doc.pane === 1 ? 'right' : ''}`,
        role: 'tab',
        'aria-selected': String(shown),
        onpointerdown: (event:PointerEvent)=>this.beginDrag(event,el,doc),
        'data-pinned':String(doc.pinned),
        title: doc.path ?? doc.displayTitle,
        dataset: { id: doc.id },
        // Keep the drag source mounted until the pointer gesture is resolved.
        onclick: () => this.host.activate(doc),
        onmousedown: (e: MouseEvent) => {
          if (e.button === 1) {
            e.preventDefault()
            this.host.close(doc)
          }
        },
        oncontextmenu: (e: MouseEvent) => {
          e.preventDefault()
          this.host.menu(doc, e.clientX, e.clientY)
        }
      },
      h('span', { class: 'tab-icon', html: icon(KIND_ICON[doc.kind], 16) }),
      h('span', { class: 'tab-title' }, doc.displayTitle),
      doc.pinned ? h('span',{class:'pin-mark',html:icon('pin',14)}) : null,
      doc.dirty ? h('span', { class: 'tab-dirty', title: t('tab.unsaved') }) : null,
      closeBtn
    )
    return el
  }

  before(x:number):string|undefined {
    for(const el of this.list.querySelectorAll<HTMLElement>('.tab')){
      const r=el.getBoundingClientRect()
      if(x<r.left+r.width/2)return el.dataset.id
    }
    return undefined
  }

  private beginDrag(start:PointerEvent, el:HTMLElement, doc:Doc):void{
    if(start.button!==0 || !start.isPrimary || (start.target as Element).closest('button') || doc.moving)return
    const id=start.pointerId
    const bar=this.el
    let ghost:HTMLElement|undefined
    let marker:HTMLElement|undefined
    let after=false
    const cleanup=()=>{
      window.removeEventListener('keydown',escape,true)
      window.removeEventListener('blur',cleanup)
      window.removeEventListener('pointermove',move,true)
      window.removeEventListener('pointerup',up,true)
      window.removeEventListener('pointercancel',cleanup)
      bar.removeEventListener('lostpointercapture',cleanup)
      if(bar.hasPointerCapture(id))bar.releasePointerCapture(id)
      ghost?.remove()
      marker?.classList.remove('drop-before','drop-after')
      el.classList.remove('dragging')
      document.body.classList.remove('tab-moving')
    }
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')cleanup()}
    const move=(e:PointerEvent)=>{
      if(e.pointerId!==id)return
      if(!ghost){
        if(Math.hypot(e.clientX-start.clientX,e.clientY-start.clientY)<6)return
        if(!e.buttons){cleanup();return}
        bar.setPointerCapture(id)
        ghost=h('div',{class:'tab-float'},h('span',{html:icon(KIND_ICON[doc.kind],16)}),doc.displayTitle)
        document.body.append(ghost)
        document.body.classList.add('tab-moving')
        el.classList.add('dragging')
      }
      ghost.style.left=Math.max(2,Math.min(innerWidth-188,e.clientX-36))+'px'
      ghost.style.top=Math.max(2,Math.min(innerHeight-40,e.clientY+10))+'px'
      marker?.classList.remove('drop-before','drop-after')
      marker=undefined
      if(e.clientY<0||e.clientY>50)return
      const r=this.list.getBoundingClientRect()
      if(e.clientX<r.left+16)this.list.scrollLeft-=18
      if(e.clientX>r.right-16)this.list.scrollLeft+=18
      const tabs=Array.from(this.list.querySelectorAll<HTMLElement>('.tab'))
      marker=tabs.find(t=>e.clientX<t.getBoundingClientRect().right)??tabs.at(-1)
      if(marker){
        const m=marker.getBoundingClientRect()
        after=e.clientX>m.left+m.width/2
        marker.classList.add(after?'drop-after':'drop-before')
      }
    }
    const up=(e:PointerEvent)=>{
      if(e.pointerId!==id)return
      cleanup()
      if(!ghost)return
      if(e.clientY>=0&&e.clientY<=50&&e.clientX>=0&&e.clientX<innerWidth){
        if(marker?.dataset.id)this.host.moveTab(doc.id,marker.dataset.id,after)
        this.host.activate(doc)
      }else this.host.detach(doc,e.clientX,e.clientY)
    }
    window.addEventListener('pointermove',move,true)
    window.addEventListener('pointerup',up,true)
    window.addEventListener('pointercancel',cleanup)
    window.addEventListener('blur',cleanup)
    window.addEventListener('keydown',escape,true)
    bar.addEventListener('lostpointercapture',cleanup)
  }
}
