import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { Profile } from './shared.ts'
import { travelMinutes } from './policy.ts'

const coordinates = z.array(z.object({
  id:z.string().regex(/^R\d{3}$/), lat:z.number().min(-90).max(90), lng:z.number().min(-180).max(180)
}))
let locations:z.infer<typeof coordinates> = []
const dishIds = z.array(z.string().regex(/^D\d{4}$/)).max(3000)
const packet = z.object({
  id: z.number().int(),
  ranked: dishIds.optional(),
  hits: z.array(z.object({
    base: z.string().regex(/^[a-zA-Z ]{2,60}$/),
    ids: dishIds,
    score: z.number()
  })).max(3).optional()
})
type Packet = z.infer<typeof packet>
type Conditions = Pick<Profile,'city'|'diet'|'budget'|'allergens'> & {minSpice?:number,maxSpice?:number}
type Filters = Conditions & {lat?:number,lng?:number,maxMinutes?:number}
type Request = {profile:Conditions & {maxPrep?:Record<string,number>}} | {ids:string[]}
let worker: ReturnType<typeof spawn> | undefined
let sequence = 0
let ready = false
let retryAfter = 0
const pending = new Map<number,(result?:Packet)=>void>()

export function startRetrieval() {
  if (worker || Date.now()<retryAfter || process.env.RAG_ENABLED==='false' ||
      (process.env.NODE_ENV==='test' && process.env.RAG_ENABLED!=='true') ||
      !existsSync('.local/rag/index.npz')) return
  const child = spawn(process.env.RAG_PYTHON || 'python',['-B','-u','-m','rag.worker'],{
    windowsHide:true, stdio:['pipe','pipe','inherit'],
    env:{...process.env, HF_HUB_OFFLINE:'1', RAG_DOWNLOAD:'0', PYTHONUTF8:'1',
      DATABASE_URL:'',TEST_DATABASE_URL:'',GENIE_MODEL_KEY:'',GEMINI_API_KEY:''}
  })
  worker=child
  const startup=setTimeout(()=>child.kill(),90000)
  const reset=()=>{
    if (worker!==child) return
    clearTimeout(startup)
    ready=false
    worker=undefined
    retryAfter=Date.now()+30000
    for (const resolve of pending.values()) resolve()
    pending.clear()
  }
  child.once('error',reset)
  child.once('exit',reset)
  child.stdin.on('error',()=>child.kill())
  createInterface({input:child.stdout}).on('line',line=>{
    if (worker!==child) return
    try {
      const value=JSON.parse(line)
      if (value.ready===true) {
        locations=coordinates.parse(value.locations)
        clearTimeout(startup)
        ready=true
        return
      }
      const response=packet.parse(value)
      pending.get(response.id)?.(response)
    } catch {child.kill()}
  })
}

export const retrievalStatus = () => ready?'ready':worker?'warming':'literal'
export function stopRetrieval() {worker?.kill()}

export async function retrieve(query:string, filters:Filters) {
  const {city,diet,budget,allergens,maxMinutes,lat,lng,minSpice,maxSpice}=filters
  let maxPrep:Record<string,number>|undefined
  if (maxMinutes!=null) {
    if (lat==null || lng==null) return []
    maxPrep=Object.fromEntries(locations.map(r=>[r.id,maxMinutes-travelMinutes(r,{lat,lng})]))
  }
  const profile={city,diet,budget,allergens,maxPrep,minSpice,maxSpice}
  return (await request(query,{profile}))?.hits ?? []
}

export async function rerank(query:string, ids:string[]):Promise<string[]> {
  if (!ids.length || ids.length>3000) return []
  const ranked=(await request(query,{ids}))?.ranked
  const expected=new Set(ids)
  if (!ranked || ranked.length!==ids.length || !ranked.every(id=>expected.delete(id))) return []
  return ranked
}

async function request(query:string, body:Request):Promise<Packet|undefined> {
  startRetrieval()
  if (!ready || !worker?.stdin || pending.size>=16 || !query.trim() || query.length>160) return
  const input=worker.stdin
  const id=++sequence
  return new Promise(resolve=>{
    const timeout=setTimeout(()=>{
      pending.get(id)?.()
      worker?.kill()
    },3500)
    pending.set(id,result=>{
      clearTimeout(timeout)
      pending.delete(id)
      resolve(result)
    })
    input.write(JSON.stringify({id,query,...body})+'\n')
  })
}
