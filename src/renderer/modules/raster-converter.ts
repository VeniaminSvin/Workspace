import {h} from '../core/dom'
import {getLang} from '../core/i18n'
const tr=(ru:string,en:string)=>getLang()==='ru'?ru:en
export const formats=['png','jpg','webp']
export async function decode(data:Uint8Array){
  const bitmap=await createImageBitmap(new Blob([data.slice()]))
  try{
    const c=h('canvas',{width:bitmap.width,height:bitmap.height})
    if(c.width*c.height>48000000||Math.max(c.width,c.height)>16384)throw Error(tr('Слишком большое изображение','Image too large'))
    c.getContext('2d')!.drawImage(bitmap,0,0)
    return c
  }finally{bitmap.close()}
}
export async function encode(c:HTMLCanvasElement,ext:string){
  if(ext==='jpeg')ext='jpg'
  if(!formats.includes(ext))throw Error(tr('Выберите PNG, JPEG или WebP','Choose PNG, JPEG or WebP'))
  const mime=ext==='jpg'?'image/jpeg':'image/'+ext
  let out=c
  if(ext==='jpg'){
    out=h('canvas',{width:c.width,height:c.height})
    const ctx=out.getContext('2d')!
    ctx.fillStyle='#fff'
    ctx.fillRect(0,0,c.width,c.height)
    ctx.drawImage(c,0,0)
  }
  const blob=await new Promise<Blob|null>(resolve=>out.toBlob(resolve,mime,.94))
  if(!blob||blob.type!==mime)throw Error(mime)
  return new Uint8Array(await blob.arrayBuffer())
}
