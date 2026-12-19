import type {Editor} from '../core/editor'
import {EXT_KIND, type BrowserState, type Directory, type DocKind} from '../../shared/types'
import {baseName,dirName,extOf,stripExt,h} from '../core/dom'
import {icon,type IconName} from '../core/icons'
import {getLang,onLangChange} from '../core/i18n'
import {getSettings,patchSettings} from '../core/state'
import {convert,targets,pictures} from './tools'
import {toast} from '../core/modal'

const tr=(a:string,b:string)=>getLang()==='ru'?a:b
const glyph=(name:IconName,size=17)=>h('span',{html:icon(name,size)})
type Entry=Directory['entries'][number]
const key=(p:string)=>p.toLowerCase()
const same=(a:string,b:string)=>key(a)===key(b)
const file=(path:string):Entry=>({name:baseName(path),path,folder:false})
const starred=(p:string)=>(getSettings().starred??[]).some(s=>same(s,p))
function action(name:IconName,label:string,click:()=>void,cls='',show=false){
  return h('button',{class:'fm-button '+cls,title:label,'aria-label':label,onclick:click},glyph(name),show?h('span',null,label):null)
}
interface StartActions{
  createNew(kind:DocKind):void
  openPath(path:string):Promise<void>
  removeRecent(path:string):Promise<void>
}
export class StartPage implements Editor{
  readonly kind='start'
  readonly defaultExt=''
  readonly root=h('div',{class:'library'})
  private nav=h('aside',{class:'fm-nav'})
  private head=h('div',{class:'fm-head'})
  private tools=h('div',{class:'fm-tools'})
  private list=h('div',{class:'fm-list'})
  private footer=h('div',{class:'fm-footer'})
  private search=h('input',{type:'search'})
  private places:Entry[]=[]
  private entries:Entry[]=[]
  private chosen=new Map<string,{path:string;format:string}>()
  private location='recent'
  private parent=''
  private back:string[]=[]
  private ahead:string[]=[]
  private request=0
  private count=100
  private sortBy:'name'|'modified'|'type'='name'
  private descending=false
  private error=''
  private converterOpen=false
  private running=false
  private disposed=false
  private visual=false
  private destination=''
  private off?:()=>void
  private results=h('div',{class:'fm-results',hidden:true,role:'status'})
  private status=h('div',{class:'fm-status'})
  constructor(private actions:StartActions){}
  get converting(){return this.running}
  get pristine(){return this.location==='recent'&&!this.search.value&&!this.converterOpen&&this.results.hidden&&!this.back.length}
  snapshot():BrowserState{
    return {location:this.location,search:this.search.value,chosen:[...this.chosen.values()],
      converterOpen:this.converterOpen,visual:this.visual,destination:this.destination}
  }
  async restore(state:BrowserState){
    this.chosen=new Map(state.chosen.map(item=>[key(item.path),item]))
    this.converterOpen=state.converterOpen
    this.visual=state.visual
    this.destination=state.destination
    await this.visit(state.location,false)
    this.search.value=state.search
    this.rows()
  }
  saveFilters(){return []}
  async load(){}
  async serialize(){return ''}
  destroy(){this.disposed=true;this.request++;this.off?.()}
  init(){
    try{
      const [field,order]=(localStorage.getItem('folder-sort')??'').split(':')
      if(field==='name'||field==='modified'||field==='type'){
        this.sortBy=field
        this.descending=order==='desc'
      }
    }catch{ /* Storage can be disabled. */ }
    this.root.append(this.nav,h('main',{class:'fm-main'},this.tools,this.head,this.list,this.results,this.footer))
    this.footer.append(this.status)
    this.search.oninput=()=>{this.count=100;this.rows();this.list.scrollTop=0}
    this.off=onLangChange(()=>{void this.quick();this.render()})
    this.renderRecent()
    this.render()
    void this.quick()
  }
  onShow(){
    if(this.location==='recent'||this.location==='stars')this.renderRecent()
    else void this.visit(this.location,false)
  }
  private async quick(){
    try{
      this.places=(await window.api.directory('')).entries
      if(this.location==='')this.entries=this.places
      this.sidebar()
      this.rows()
    }catch{this.sidebar()}
  }
  private name(path:string){
    if(path==='recent')return tr('Недавние','Recent')
    if(path==='stars')return tr('Избранное','Starred')
    if(!path)return tr('Этот компьютер','This PC')
    return this.places.find(f=>same(f.path,path))?.name||baseName(path)||path
  }
  renderRecent(){
    if(this.location==='recent'||this.location==='stars'){
      const paths=this.location==='stars'?getSettings().starred:getSettings().recent
      this.entries=(paths??[]).map(file)
    }
    this.rows()
    this.sidebar()
  }
  private sidebar(){
    const link=(name:IconName,path:string)=>{
      const b=action(name,this.name(path),()=>void this.visit(path),'fm-place',true)
      b.classList.toggle('active',same(this.location,path))
      if(path&&path!=='stars'&&path!=='recent')b.title=path
      return b
    }
    const drives=this.places.filter(f=>f.path.length===3)
    this.nav.replaceChildren(
      h('div',{class:'fm-brand'},glyph('grid',21),'Workspace'),
      link('clock','recent'),link('star','stars'),link('drive',''),
      h('div',{class:'fm-label'},tr('Папки','Folders')),
      ...this.places.filter(f=>f.path.length>3).map(f=>link('folder',f.path)),
      ...(drives.length?[h('div',{class:'fm-label'},tr('Диски','Drives'))]:[]),
      ...drives.map(f=>link('drive',f.path))
    )
  }
  private async visit(path:string,record=true){
    const id=++this.request
    if(record&&!same(path,this.location)){
      this.back.push(this.location)
      this.ahead=[]
    }
    if(!same(path,this.location)){this.search.value='';this.count=100;this.list.scrollTop=0}
    this.location=path
    this.error=''
    this.parent=''
    if(path==='recent'||path==='stars'){
      this.renderRecent();this.render();return
    }
    this.entries=[]
    this.render()
    this.list.textContent='…'
    try{
      const data=await window.api.directory(path)
      if(id!==this.request)return
      this.entries=data.entries
      this.parent=data.parent
      this.location=data.path
    }catch{
      if(id!==this.request)return
      this.error=tr('Не удалось открыть папку. Проверьте адрес и права доступа.','Cannot open folder. Check its address and permissions.')
    }
    this.render()
  }
  private navigate(from:string[],to:string[]){
    if(!from.length)return
    to.push(this.location)
    void this.visit(from.pop()!,false)
  }
  private render(){
    this.sidebar()
    const prev=action('left',tr('Назад','Back'),()=>this.navigate(this.back,this.ahead))
    const next=action('right',tr('Вперёд','Forward'),()=>this.navigate(this.ahead,this.back))
    prev.disabled=!this.back.length;next.disabled=!this.ahead.length
    const location=this.location
    const folder=location!==''&&location!=='recent'&&location!=='stars'
    const up=action('up',tr('На уровень выше','Up'),()=>void this.visit(this.parent))
    up.disabled=!folder
    const address=h('input',{class:'fm-address',placeholder:tr('Путь к папке','Folder path'),value:folder?location:'',hidden:true})
    const title=h('button',{class:'fm-title',title:folder?location:address.placeholder,onclick:()=>{
      trail.hidden=true;address.hidden=false;address.focus();address.select()
    }},this.name(location))
    const trail=h('div',{class:'fm-trail'})
    if(folder&&this.parent){
      const parent=this.parent
      trail.append(h('button',{class:'fm-parent',title:parent,onclick:()=>void this.visit(parent)},this.name(parent)),glyph('right',14))
    }
    trail.append(title)
    address.onblur=()=>{address.hidden=true;trail.hidden=false}
    address.onkeydown=e=>{
      if(e.key==='Escape')e.stopPropagation()
      if(e.key==='Escape')address.blur()
      if(e.key==='Enter')void this.visit(address.value.trim())
    }
    this.search.placeholder=tr('Поиск по имени','Search by name')
    this.head.replaceChildren(prev,next,up,trail,address,
      action('refresh',tr('Обновить','Refresh'),()=>void this.visit(location,false)),
      h('label',{class:'fm-search'},glyph('search',16),this.search))
    this.rows()
    this.toolbar()
  }

  handleKey(e:KeyboardEvent){
    if(e.key!=='Escape'||!this.converterOpen||this.running)return false
    if(e.target===this.search&&this.search.value)return false
    this.closeConverter()
    return true
  }

  private closeConverter(){
    this.chosen.clear()
    this.converterOpen=false
    this.destination=''
    this.visual=false
    this.toolbar()
    this.rows()
    this.tools.querySelector<HTMLButtonElement>('.fm-mode')?.focus({preventScroll:true})
  }

  private choose(path:string){
    if(this.running)return
    const id=key(path)
    if(this.chosen.has(id)){
      this.chosen.delete(id)
      if(!this.chosen.size){this.closeConverter();return}
    }else{
      const formats=targets(path)
      if(!formats.length)return
      const previous=[...this.chosen.values()].find(item=>extOf(item.path)===extOf(path))
      this.chosen.set(id,{path,format:previous?.format??formats[0]})
    }
    this.results.hidden=true
    this.converterOpen=true
    this.rows()
    this.toolbar()
    const files=this.tools.querySelector<HTMLElement>('.fm-queue')
    if(files)files.scrollTop=files.scrollHeight
  }

  private toolbar(){
    if(this.running)return
    if(this.converterOpen){this.converter();return}
    const tile=(kind:'word'|'excel'|'vector',title:string,ext:string)=>
      h('button',{class:'fm-tile tile-'+kind,onclick:()=>this.actions.createNew(kind)},
        glyph(kind,28),h('span',{class:'fm-tile-text'},h('strong',null,title),h('small',null,ext)),glyph('plus',18))
    this.tools.replaceChildren(
      h('div',{class:'fm-heading'},h('h2',null,tr('Создать','Create')),
        action('convert',tr('Конвертер','Converter'),()=>{
          this.results.hidden=true
          this.converterOpen=true
          this.toolbar()
          this.rows()
        },'fm-mode',true)),
      h('div',{class:'fm-tiles'},
        tile('word',tr('Новый документ','New document'),'Word · DOCX'),
        tile('excel',tr('Новая таблица','New spreadsheet'),'Excel · XLSX'),
        tile('vector',tr('Новый рисунок','New drawing'),tr('Вектор · SVG','Vector · SVG'))))
  }

  private async star(path:string){
    try{await patchSettings({starred:await window.api.toggleStar(path)},false)}
    catch{toast(tr('Не удалось обновить избранное','Could not update Starred'),'error')}
  }
  private rows(){
    const filter=key(this.search.value.trim())
    const entries=this.entries.filter(f=>key(f.name).includes(filter))
    const inFolder=this.location!==''&&this.location!=='recent'&&this.location!=='stars'
    this.list.classList.toggle('folder-view',inFolder)
    const header=(field:'name'|'modified'|'type',title:string)=>{
      const active=this.sortBy===field
      return h('button',{class:'fm-sort',dataset:{field},'aria-pressed':String(active),onclick:()=>{
        this.descending=active?!this.descending:field==='modified'
        this.sortBy=field
        try{localStorage.setItem('folder-sort',field+':'+(this.descending?'desc':'asc'))}catch{}
        this.list.scrollTop=0
        this.rows()
        this.list.querySelector<HTMLButtonElement>('[data-field="'+field+'"]')?.focus({preventScroll:true})
      }},title,active?glyph(this.descending?'down':'up',14):null)
    }
    const column=h('div',{class:'fm-columns'},inFolder?
      [header('name',tr('Имя','Name')),header('modified',tr('Дата изменения','Modified')),header('type',tr('Тип','Type'))]:
      [h('span',null,tr('Имя','Name')),h('span',null,tr('Расположение','Location'))])
    const locale=getLang()==='ru'?'ru-RU':'en-GB'
    const date=new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'})
    if(inFolder){
      const compare=new Intl.Collator(locale,{numeric:true,sensitivity:'base'}).compare
      const sign=this.descending?-1:1
      entries.sort((a,b)=>{
        if(a.folder!==b.folder)return a.folder?-1:1
        const names=compare(a.name,b.name)
        if(this.sortBy==='name')return names*sign
        if(this.sortBy==='type')return (!a.folder&&compare(extOf(a.name),extOf(b.name))*sign)||names
        if(a.modified==null||b.modified==null)return Number(a.modified==null)-Number(b.modified==null)||names
        return (a.modified-b.modified)*sign||names
      })
    }
    const rows=entries.slice(0,this.count).map(f=>{
      const ext=extOf(f.name)
      const kind=EXT_KIND[ext]
      const convertible=!f.folder&&targets(f.name).length>0
      const checked=this.chosen.has(key(f.path))
      const click=()=>{
        if(f.folder)void this.visit(f.path)
        else if(kind)void this.actions.openPath(f.path)
        else if(convertible&&!checked)this.choose(f.path)
      }
      const mark=starred(f.path)
      const star=action('star',mark?tr('Убрать из избранного','Unstar'):tr('В избранное','Star'),()=>void this.star(f.path),'fm-star')
      star.setAttribute('aria-pressed',String(mark))
      const disabled=!f.folder&&!kind&&!convertible
      const title=f.folder?f.name:kind||!convertible?f.path:tr('Открыть в конвертере','Open in converter')
      const addLabel=checked?tr('Убрать','Remove'):this.converterOpen?tr('Добавить','Add'):tr('Конвертировать','Convert')
      const add=action(checked?'check':this.converterOpen?'plus':'convert',addLabel,()=>this.choose(f.path),
        'fm-add'+(checked?' active':this.converterOpen?' available':''),this.converterOpen)
      add.setAttribute('aria-label',addLabel+' '+f.name)
      add.disabled=this.running
      const type=f.folder?tr('Папка','Folder'):ext.toUpperCase()||tr('Файл','File')
      const dir=dirName(f.path)||f.path
      const label=f.folder?'folder':pictures.includes(ext)?'image':kind||'text'
      const button=h('button',{class:'fm-item',title,onclick:click,disabled:disabled||!kind&&!f.folder&&(this.running||checked)},
        h('span',{class:'fm-kind kind-'+label,html:icon(label,19)}),
        h('span',{class:'fm-filename'},f.name),
        inFolder?h('span',{class:'fm-date'},f.modified==null?'—':date.format(f.modified)):null,
        h('span',{class:'fm-dir',title:dir},inFolder?type:dir))
      return h('div',{class:'fm-row'+(checked?' selected':'')},
        button,h('div',{class:'fm-actions'},
          convertible?add:null,
          !f.folder&&(!disabled||mark)?star:null,
          this.location==='recent'?action('x',tr('Убрать из недавних','Remove from recent'),()=>void this.actions.removeRecent(f.path),'fm-hover'):null))
    })
    this.list.classList.toggle('adding',this.converterOpen)
    this.list.replaceChildren(column,...rows)
    if(!entries.length){
      const empty=this.error||(filter?tr('Совпадений нет','No matches'):this.location==='stars'?tr('Нажмите звезду рядом с файлом, чтобы добавить его сюда.','Star a file to find it here.'):this.location==='recent'?tr('Откройте папку слева или перетащите документ в окно.','Choose a folder or drop a document here.'):tr('В папке нет файлов','Folder is empty'))
      this.list.append(h('div',{class:'fm-empty'},glyph(this.location==='stars'?'star':'folder',30),empty,
        !filter?action('drive',tr('Этот компьютер','This PC'),()=>void this.visit(''),'fm-new',true):null))
    }
    if(entries.length>this.count)this.list.append(action('down',tr('Показать ещё','Show more'),()=>{this.count+=100;this.rows()},'fm-new',true))
    this.status.textContent=tr('Элементов: ','Items: ')+entries.length
  }
  private converter(){
    const items=[...this.chosen.values()]
    const close=action('x',tr('Закрыть конвертер','Close converter')+' (Esc)',()=>this.closeConverter(),'fm-close')
    const heading=h('div',{class:'fm-heading'},glyph('convert',20),h('h2',null,tr('Конвертер','Converter')),close)
    if(!items.length){
      this.tools.replaceChildren(heading,h('div',{class:'fm-prompt'},
        h('strong',null,tr('Нажмите «+ Добавить» рядом с файлом в списке ниже.','Click “+ Add” beside a file below.')),
        h('span',null,'PDF ↔ DOCX     ·     XLSX ↔ CSV     ·     PNG, JPG, WebP')))
      return
    }
    const scroll=this.tools.querySelector('.fm-queue')?.scrollTop??0
    const queue=h('div',{class:'fm-queue'},items.map(item=>{
      const name=baseName(item.path)
      const choices=targets(item.path)
      const kind=EXT_KIND[extOf(name)]??'image'
      const format=choices.length===1?h('strong',{class:'fm-format'},item.format.toUpperCase()):
        h('select',{class:'input fm-format','aria-label':tr('Формат для ','Format for ')+name,
          onchange:(e:Event)=>{item.format=(e.target as HTMLSelectElement).value;this.converter()}},
          choices.map(v=>h('option',{value:v,selected:item.format===v},v.toUpperCase())))
      return h('div',{class:'fm-task'},
        h('span',{class:'kind-'+kind,html:icon(kind,20)}),
        h('strong',{class:'fm-filename',title:item.path},name),
        glyph('right',16),format,
        action('x',tr('Убрать ','Remove ')+name,()=>this.choose(item.path),'fm-remove'))
    }))
    const mode=h('select',{class:'input fm-pdf-mode','aria-label':tr('PDF в DOCX','PDF to DOCX')},
      h('option',{value:'text'},tr('Редактируемый текст','Editable text')),
      h('option',{value:'pages'},tr('Страницы как изображения','Pages as images')))
    mode.value=this.visual?'pages':'text'
    mode.onchange=()=>{this.visual=mode.value==='pages';this.converter()}
    const folder=this.location&&!['recent','stars'].includes(this.location)?this.location:''
    const dest=h('select',{class:'input fm-dest','aria-label':tr('Куда сохранить','Save to')},
      h('option',{value:''},tr('Рядом с оригиналом','Beside original')),
      folder?h('option',{value:folder},tr('В текущую папку','In this folder')):null,
      this.destination&&this.destination!==folder?h('option',{value:this.destination},this.name(this.destination)):null,
      h('option',{value:'pick'},tr('Выбрать папку…','Choose folder…')))
    dest.value=this.destination
    dest.title=this.destination||dest.options[0].text
    dest.onchange=async()=>{
      const path=dest.value==='pick'?await window.api.chooseFolder():dest.value
      if(path!==undefined)this.destination=path
      this.toolbar()
    }
    const formats=new Set(items.map(item=>item.format))
    const label=items.length===1?tr('Конвертировать в ','Convert to ')+items[0].format.toUpperCase():
      tr('Конвертировать все','Convert all')+' ('+items.length+')'
    const hint=formats.has('docx')?this.visual?
      tr('Текст останется частью изображения.','Text stays inside the page images.'):
      tr('Вёрстка может измениться. Сканы останутся изображениями без распознавания текста.','Layout may change. Scans stay as images without OCR.'):
      formats.has('pdf')?tr('Сложная вёрстка DOCX может измениться.','Complex DOCX layouts may change.'):
      formats.has('csv')?tr('В CSV попадёт только первый лист.','Only the first worksheet is exported.'):
      formats.has('xlsx')?tr('Макросы и часть оформления могут потеряться.','Macros and some formatting may be lost.'):
      tr('Оригиналы останутся без изменений.','Originals are preserved.')
    this.tools.replaceChildren(heading,queue,h('div',{class:'fm-options'},
      formats.has('docx')?h('label',{class:'fm-save'},items.length>1?'PDF':null,mode):null,
      h('label',{class:'fm-save'},glyph('folder',16),dest),
      action('convert',label,()=>void this.run(),'fm-run',true)),
      h('div',{class:'fm-hint'},hint))
    queue.scrollTop=scroll
  }

  private async run(){
    if(this.running||!this.chosen.size)return
    const paths=[...this.chosen.values()]
    const dest=this.destination
    this.running=true
    this.results.hidden=false
    this.results.replaceChildren()
    const progress=h('span',{role:'status'})
    let cancel=false
    this.tools.replaceChildren(h('div',{class:'fm-heading'},glyph('convert'),progress,action('x',tr('Остановить','Stop'),()=>{cancel=true},'fm-close',true)))
    this.rows()
    try{
      for(const [index,{path,format:ext}] of paths.entries()){
        if(cancel||this.disposed)break
        progress.textContent=(index+1)+' / '+paths.length+'   '+baseName(path)
        try{
          const {data,scans}=await convert(path,ext,this.visual)
          if(cancel||this.disposed)break
          const stem=stripExt(baseName(path))
          const folder=dest||dirName(path)
          let out=''
          for(let n=0;n<1000;n++){
            const name=stem+(n?' ('+n+')':'')+'.'+ext
            const target=folder.replace(/[\\/]$/,'')+'\\'+name
            try{await window.api.createCopy(target,data);out=target;break}
            catch(err){if(!String(err).includes('EEXIST'))throw err}
          }
          if(!out)throw Error(tr('Имя уже занято','Name already in use'))
          this.chosen.delete(key(path))
          this.results.append(h('div',{class:'fm-result'},glyph('check'),h('span',{title:out},baseName(out)+(scans?tr(' · страниц как изображений: ',' · image pages: ')+scans:'')),
            EXT_KIND[ext]?h('button',{class:'fm-link',onclick:()=>void this.actions.openPath(out)},tr('Открыть','Open')):null,
            action('folder',tr('Показать в папке','Show in folder'),()=>void window.api.reveal(out))))
        }catch(e){this.results.append(h('div',{class:'fm-failure'},baseName(path)+' — '+String(e)))}
        this.results.scrollTop=this.results.scrollHeight
      }
    }finally{
      this.running=false
      if(!this.disposed){
        if(!this.chosen.size||cancel)this.closeConverter()
        else this.toolbar()
        this.results.hidden=!this.results.childElementCount
        if(!this.results.hidden)this.results.prepend(action('x',tr('Скрыть результаты','Dismiss results'),()=>{this.results.hidden=true},'fm-dismiss'))
        await this.visit(this.location,false)
      }
    }
  }
}
