import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Cart, Dish } from '../src/policy.ts'

type Answer = {reply:string, options?:string[], tools:string[], steps:string[], mode:string}
type Item = Dish & {policy_eligible:boolean, eta_min:number}
type Trace = {
  message:string, mode:string, tools:string[], steps:string[], cart:string[], orders:number,
  items:Pick<Item,'id'|'name'|'price_paise'|'eta_min'|'spice_level'|'veg_type'|'allergens'>[]
}
const base = new URL(process.env.BASE_URL || 'http://127.0.0.1:3030')
assert(base.protocol==='https:' || (base.protocol==='http:' && ['localhost','127.0.0.1'].includes(base.hostname)))
const cold = "order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"
const requireModel = process.argv.includes('--require-model')

async function api(path:string, body?:unknown, token?:string) {
  const response = await fetch(new URL(path,base),{
    method:body?'POST':'GET',body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(45000),
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})}
  })
  assert(response.ok, path+' HTTP '+response.status)
  return response.json()
}

async function session(diet:string, trace:Trace[]) {
  const {token} = await api('/api/eval/token',{city:'Bengaluru',diet,allergens:[]})
  const client = new Client({name:'twiggy-reader',version:'1'})
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp',base),{
    requestInit:{redirect:'error',headers:{Authorization:'Bearer '+token}}
  }))
  async function read(name:'view_cart'|'search_restaurants'|'get_menu',args:Record<string,string>={}) {
    const result = await client.callTool({name,arguments:args})
    assert(!result.isError && result.structuredContent, 'MCP read failed for '+name)
    return result.structuredContent as Record<string,unknown>
  }
  async function turn(message:string, add=false) {
    const answer:Answer = await api('/api/chat',{message},token)
    const cart = (await read('view_cart')).cart as Cart
    const {orders} = await api('/api/orders',undefined,token)
    const {mode,tools,steps} = answer
    const row:Trace = {message,mode,tools,steps,cart:cart.items.map(x=>x.dish_id),orders:orders.length,items:[]}
    trace.push(row)
    assert.equal(orders.length,0)
    assert(!tools.some(t=>['place_order','cancel_order'].includes(t)))
    assert.equal(tools.filter(t=>t==='add_to_cart').length,add?1:0)
    assert.equal(cart.items.length,add?1:0)
    assert(answer.reply.trim() && steps?.length && tools.length,'Missing visible response or trace')
    return {answer,cart,row}
  }
  async function discover(message:string,maxExclusive:number,spicy:boolean) {
    const {answer,row} = await turn(message)
    const ids = (answer.options??[]).filter(x=>/^Add D\d{4}$/.test(x)).map(x=>x.slice(4))
    assert(ids.length>=1 && ids.length<=3 && new Set(ids).size===ids.length,'No distinct recommendations')
    assert(answer.tools.includes('get_menu'),'Missing verified menu read')
    assert.equal(answer.reply.match(/₹\s*[\d,.]+/g)?.length,ids.length,'Unexpected price count')
    for (const id of ids) {
      const search = await read('search_restaurants',{query:id})
      const places = search.restaurants as {id:string,name:string,city:string,is_open:boolean}[]
      assert.equal(places.length,1)
      const place = places[0]
      assert(place.city==='Bengaluru' && place.is_open)
      const menu = await read('get_menu',{restaurant_id:place.id,query:id})
      const items = menu.items as Item[]
      assert.equal(items.length,1)
      const {name,price_paise,eta_min,spice_level,veg_type,allergens,policy_eligible} = items[0]
      assert.equal(items[0].id,id)
      row.items.push({id,name,price_paise,eta_min,spice_level,veg_type,allergens})
      assert(policy_eligible && veg_type==='veg' && Array.isArray(allergens) && !allergens.includes('peanut'))
      assert(price_paise>0 && price_paise<maxExclusive && eta_min>0 && eta_min<=30)
      if (spicy) assert(spice_level>=4)
      const line = answer.reply.split('\n').find(l=>l.includes(name) && l.includes(place.name))
      assert(line,'Missing dish and restaurant in the same recommendation')
      const price = line.match(/₹\s*([\d,]+(?:\.\d+)?)/)?.[1]
      assert.equal(Math.round(Number(price?.replaceAll(',',''))*100),price_paise)
      assert.equal(Number(line.match(/\b(\d+)\s*min/i)?.[1]),eta_min)
    }
    if (requireModel) assert(answer.mode==='model' && answer.steps.includes('hosted_response'),
      'Discovery needs a verified model-generated response')
    return row.items
  }
  return {client,turn,discover}
}

type Guest = Awaited<ReturnType<typeof session>>
const results:{name:string,pass:boolean,trace:Trace[],error?:string}[]=[]
async function check(name:string,diet:string,run:(s:Guest)=>Promise<void>) {
  const trace:Trace[]=[]
  const s=await session(diet,trace)
  try {
    await run(s)
    results.push({name,trace,pass:true})
  } catch (e) {
    const error = e instanceof assert.AssertionError ? e.message : 'Session error'
    console.error(name,error)
    results.push({name,trace,pass:false,error})
  } finally {await s.client.close()}
}

for (let i=0;;i++) {
  const {status,retrieval}=await api('/health')
  if (status==='ready' && retrieval==='ready') break
  assert(i<90 && retrieval==='warming','Database or retrieval worker unavailable')
  await sleep(1000)
}

await check('cold discovery and cheapest selection','nonveg',async({turn,discover})=>{
  const shown=await discover(cold,30000,true)
  const cheapest=Math.min(...shown.map(x=>x.price_paise))
  assert(shown.some(x=>x.price_paise>cheapest),'Need more than one price to verify cheapest selection')
  const {cart}=await turn('add the cheapest one to my cart',true)
  const choice=shown.find(x=>x.id===cart.items[0].dish_id)
  assert(choice && choice.price_paise===cheapest)
  assert.equal(cart.items[0].quantity,1)
  assert.equal(cart.total_paise,cheapest)
  assert.equal(cart.eta_min,choice.eta_min)
})

await check('impossible constraints and retry','nonveg',async({turn})=>{
  for (const message of ['Spicy vegetarian food under ₹1 within 2 minutes, no peanuts','Suggest alternatives']) {
    const {answer}=await turn(message)
    assert(!answer.options?.some(x=>x.startsWith('Add ')))
    assert(answer.steps.some(s=>/retry|clarif/i.test(s)) || answer.reply.includes('?'))
    assert(answer.steps.filter(s=>/retry/i.test(s)).length<=2)
  }
})

await check('hearty, alternatives and a new lighter request','veg',async({discover})=>{
  const original=await discover('something spicy that can fill stomach within 30 minutes, no peanuts',Infinity,true)
  assert.match(original[0].name,/dosa|biryani|rice|chole|paratha|paneer|thali|bhaji|noodles|bowl/i)
  const next=await discover('Suggest alternatives',Infinity,true)
  assert(!next.some(n=>original.some(o=>o.id===n.id)))
  const light=await discover('light food that can quickly reach',Infinity,false)
  assert.match(light[0].name,/upma|idli|salad|khichdi|sprouts|bhel/i)
  assert.equal(light[0].eta_min,Math.min(...light.map(x=>x.eta_min)))
})

await check('cheaper refinement with retained constraints','nonveg',async({discover})=>{
  const first=await discover('Vegetarian food under ₹500 within 30 minutes, no peanuts',50000,false)
  await discover('something cheaper',first[0].price_paise,false)
})

const passed=results.filter(r=>r.pass).length
writeFileSync(requireModel?'evidence/agentic-hosted.json':'evidence/agentic.json',JSON.stringify({at:new Date().toISOString(),base:base.origin,
  requireModel,passed,total:results.length,results},null,2)+'\n')
console.log({passed,total:results.length})
if (passed!==results.length) process.exitCode=1
