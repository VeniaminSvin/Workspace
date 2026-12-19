import {extOf,h} from '../core/dom'
import {getLang} from '../core/i18n'



const tr=(a:string,b:string)=>getLang()==='ru'?a:b
const button=(text:string,onclick:()=>void)=>h('button',{class:'btn',onclick},text)

export const pictures=['png','jpg','jpeg','webp']
const sheets=['xls','xlsx','csv']
export function targets(path:string){
  const source=extOf(path)
  if(source==='pdf')return ['docx']
  if(source==='docx')return ['pdf']
  if(pictures.includes(source))return ['png','jpg','webp'].filter(x=>x!==source.replace('jpeg','jpg'))
  if(sheets.includes(source))return ['xlsx','csv'].filter(x=>x!==source)
  return []
}

export async function convert(path:string,ext:string,visual=false):Promise<{data:Uint8Array|string;scans?:number}>{
  if(!targets(path).includes(ext))throw Error(tr('Несовместимые форматы','Incompatible formats'))
  const bytes=await window.api.readFile(path)
  const from=extOf(path)
  if(from==='pdf')return (await import('../modules/document-converter')).pdfToDocx(bytes,visual)
  if(from==='docx')return {data:await (await import('../modules/document-converter')).docxToPdf(bytes,path)}
  if(pictures.includes(from)){
    const {decode,encode}=await import('../modules/raster-converter')
    const canvas=await decode(bytes)
    try{return {data:await encode(canvas,ext)}}finally{canvas.width=0}
  }
  const api=await import('../modules/excel/xlsx')
  const locale=getLang()==='ru'?'ru-RU':'en-US'
  const wb=from==='csv'?api.importCsv(api.decodeTableText(bytes),locale):
    (await (from==='xls'?api.importXls:api.importXlsx)(bytes,locale)).wb
  try{return {data:ext==='csv'?api.exportCsv(wb,wb.sheets[0]):await api.exportXlsx(wb)}}
  finally{wb.hf?.destroy()}
}

export function updates(version:string,portable:boolean){
  const result=h('div',{class:'muted small',role:'status'})
  const check=button(tr('Проверить обновления','Check for updates'),async()=>{
    check.disabled=true
    result.textContent='GitHub…'
    try{
      const latest=await window.api.latest()
      const a=latest.split('.').map(Number), b=version.split('.').map(Number)
      const i=a.findIndex((v,j)=>v!==b[j])
      if(i<0||a[i]<b[i])result.textContent=tr('Установлена актуальная версия','Up to date')
      else {
        const base='https://github.com/VeniaminSvin/Workspace/releases/'
        const file='Workspace-'+latest+'-Windows-x64'+(portable?'.zip':'-Setup.exe')
        result.replaceChildren(h('div',{class:'browser-bar'},
          button(tr('Скачать ','Download ')+latest+(portable?' · ZIP':' · EXE'),()=>void window.api.openExternal(base+'download/v'+latest+'/'+file)),
          button(tr('Что нового','Release notes'),()=>void window.api.openExternal(base+'tag/v'+latest))),
          tr('Сохраните файлы и закройте Workspace перед обновлением.','Save your files and close Workspace before updating.'))
      }
    }catch{result.textContent=tr('GitHub недоступен. Повторите позже.','GitHub unavailable. Retry later.')}
    finally{check.disabled=false}
  })
  return h('div',{class:'converter'},check,result)
}
