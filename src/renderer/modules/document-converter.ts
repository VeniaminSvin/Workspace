import { getLang } from '../core/i18n'
import { baseName } from '../core/dom'

export async function docxToPdf(bytes:Uint8Array,path:string){
  const [{DocxReader},{Editor},{buildExtensions},{buildPrintHtml,pdfOptions}]=await Promise.all([
    import('./word/docx-import'),import('@tiptap/core'),import('./word/extensions'),import('./word/print')
  ])
  const {doc,setup}=await new DocxReader().read(bytes)
  const editor=new Editor({element:document.createElement('div'),extensions:buildExtensions(),content:doc,editable:false})
  try{
    const html=buildPrintHtml(editor,setup,{headingPages:[],tocTitle:getLang()==='ru'?'Оглавление':'Contents',title:baseName(path)})
    return await window.api.printToPdf(html,pdfOptions(setup))
  }finally{editor.destroy()}
}

type Line={y:number;right:number;size:number;text:string;bold:boolean}
export async function pdfToDocx(bytes:Uint8Array,visual:boolean){
  const [{openPdf},{Document,ImageRun,Packer,Paragraph,TextRun,PageOrientation}]=await Promise.all([import('./pdf/pdfjs'),import('docx')])
  const pdf=await openPdf(bytes,async()=>null)
  try{
    const sections=[]
    let scans=0
    for(let n=1;n<=pdf.numPages;n++){
      const page=await pdf.getPage(n)
      const view=page.getViewport({scale:1})
      const lines:Line[]=[]
      if(!visual){
        const {items,styles}=await page.getTextContent()
        for(const item of items){
          if(!('str' in item)||!item.str.trim())continue
          const [x,y]=view.convertToViewportPoint(item.transform[4],item.transform[5])
          const size=Math.max(6,Math.min(48,item.height||12))
          const previous=lines.at(-1)
          const right=x+item.width
          if(previous&&Math.abs(previous.y-y)<size*.32&&x>=previous.right-size*.4){
            const gap=x-previous.right
            previous.text+=(gap>size*1.6?'    ':gap>size*.14?' ':'')+item.str
            previous.right=right
          }else{
            lines.push({text:item.str,y,right,size,bold:/bold/i.test(styles[item.fontName]?.fontFamily??'')})
          }
        }
      }
      const children=[]
      const width=Math.round(view.width*20),height=Math.round(view.height*20)
      const margin=lines.length?Math.min(520,Math.round(width*.05)):100
      if(lines.length){
        for(const [i,line] of lines.entries()){
          const gap=i?line.y-lines[i-1].y:0
          children.push(new Paragraph({
            spacing:{after:0,before:Math.round(Math.max(0,Math.min(16,gap-line.size*1.25))*16)},
            children:[new TextRun({text:line.text,size:Math.round(line.size*1.9),bold:line.bold,font:'Calibri'})]
          }))
        }
      }else{
        scans++
        const canvas=document.createElement('canvas')
        const viewport=page.getViewport({scale:Math.min(2,2400/Math.max(view.width,view.height))})
        canvas.width=Math.ceil(viewport.width)
        canvas.height=Math.ceil(viewport.height)
        try{
          await page.render({canvas,viewport}).promise
          const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',.94))
          if(!blob)throw Error('PDF '+n)
          const scale=Math.min((width-2*margin)/15/view.width,(height-2*margin-400)/15/view.height)
          const run=new ImageRun({type:'jpg',data:new Uint8Array(await blob.arrayBuffer()),transformation:{
            width:Math.max(1,Math.floor(view.width*scale)),height:Math.max(1,Math.floor(view.height*scale))}})
          children.push(new Paragraph({spacing:{after:0,before:0},children:[run]}))
        }finally{canvas.width=canvas.height=0}
      }
      sections.push({properties:{page:{
        size:{width:Math.min(width,height),height:Math.max(width,height),orientation:width>height?PageOrientation.LANDSCAPE:PageOrientation.PORTRAIT},
        margin:{top:margin,bottom:margin,left:margin,right:margin}
      }},children})
      page.cleanup()
    }
    const data=new Uint8Array(await Packer.toArrayBuffer(new Document({sections})))
    return {data,scans}
  }finally{await pdf.loadingTask.destroy()}
}
