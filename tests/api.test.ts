import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

process.env.NODE_ENV='test'
const { app } = await import('../src/app.ts')
const { pool } = await import('../src/db.ts')
// Never send integration fixtures to the developer's configured provider.
delete process.env.GENIE_MODEL_KEY
delete process.env.GEMINI_API_KEY
delete process.env.GEMINI_HTTP_TRANSPORT
const server = app.listen(0,'127.0.0.1')
const users = new Set<string>()
let base = ''
before(async ()=>{
  if (!server.listening) await once(server,'listening')
  const addr = server.address()
  if (!addr || typeof addr==='string') throw new Error('Server did not bind')
  base='http://127.0.0.1:'+addr.port
})
after(async ()=>{
  server.close()
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])',[[...users]])
  await pool.end()
})

async function http(path:string,body?:unknown,token?:string,status=200,method?:string) {
  const response = await fetch(base+path,{
    method:method??(body===undefined?'GET':'POST'),
    headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
    body:JSON.stringify(body)
  })
  const result = await response.json()
  assert.equal(response.status,status,path+' '+(result.error?.code??''))
  if (result.profile?.id) users.add(result.profile.id)
  return result
}
const profile = {city:'Bengaluru',diet:'veg',allergens:['peanut']}
async function guest(data:unknown=profile):Promise<string> {
  const response = await http('/api/eval/token',data)
  assert.deepEqual(Object.keys(response),['token'])
  await http('/api/profile',undefined,response.token)
  return response.token
}
const tool = (token:string,name:string,input:unknown={},status=200)=>http('/api/tools/'+name,input,token,status)
const chat = (token:string,message:string)=>http('/api/chat',{message},token)
test('Gemini API contract with simulated provider, real HTTP MCP and PostgreSQL',async t=>{
  const token=await guest({...profile,diet:'nonveg',allergens:[]})
  const endpoint='https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
  const originalFetch=globalThis.fetch
  const before={...process.env}
  t.after(()=>{
    for(const name of ['GEMINI_API_KEY','GEMINI_MODEL','GENIE_MODEL_URL']) {
      if (before[name]===undefined) delete process.env[name]
      else process.env[name]=before[name]
    }
  })
  const key=randomUUID()
  Object.assign(process.env,{GEMINI_API_KEY:key,GEMINI_MODEL:'',GENIE_MODEL_URL:'https://provider.invalid'})
  const packets:any[]=[]
  let unsafe=false
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    if (input!==endpoint) return originalFetch(input,init)
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer '+key)
    const body=JSON.parse(String(init?.body))
    assert.equal(body.model,'gemini-3.1-flash-lite')
    const packet=JSON.parse(body.messages[1].content)
    packets.push(packet)
    const classification={kind:'discovery',topic:'',preference:'none'}
    const response=packet.items
      ? {lead:unsafe?'I ordered Sushi for ₹1.':'For something PREFERENCE, I would try PICK.'}
      : unsafe?{...classification,kind:'placement',tool:'place_order'}:classification
    return Response.json({choices:[{message:{content:JSON.stringify(response)}}]})
  })
  const request="order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"
  const answer=await chat(token,request)
  assert.equal(answer.mode,'model')
  assert(answer.steps.includes('llm_discovery') && answer.steps.includes('hosted_response'))
  assert.equal(packets.length,2)
  assert(packets[1].items.length>0 && packets[1].items.length<=3)
  assert(answer.reply.startsWith('For something spicy, I would try '+packets[1].items[0].dish))
  for (const item of packets[1].items) {
    assert.deepEqual(Object.keys(item).sort(),['dish','eta_min','price_paise','spice_level'])
    assert(item.price_paise<30000 && item.eta_min<=30 && item.spice_level>=4)
  }
  assert(!JSON.stringify(packets).includes(token))
  unsafe=true
  const fallback=await chat(token,request)
  assert.equal(fallback.mode,'local')
  assert(!fallback.steps.includes('hosted_response'))
  assert(!fallback.reply.includes('Sushi'))
  assert.deepEqual(fallback.options,answer.options)
  assert.equal((await tool(token,'view_cart')).cart.items.length,0)
  assert.equal((await http('/api/orders',undefined,token)).orders.length,0)
})

test('CONTEXT01 classify receives recentTurns, activeTopic, activeLimits, and shortlist across follow-ups',async t=>{
  const token=await guest({city:'Bengaluru',diet:'veg',allergens:[]})
  const endpoint='https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
  const originalFetch=globalThis.fetch
  const before={...process.env}
  t.after(()=>{
    for(const name of ['GEMINI_API_KEY','GEMINI_MODEL','GENIE_MODEL_URL']) {
      if (before[name]===undefined) delete process.env[name]
      else process.env[name]=before[name]
    }
  })
  Object.assign(process.env,{GEMINI_API_KEY:randomUUID(),GEMINI_MODEL:'',GENIE_MODEL_URL:'https://provider.invalid'})
  const classifyPackets:any[]=[]
  t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    if (input!==endpoint) return originalFetch(input,init)
    const body=JSON.parse(String(init?.body))
    const packet=JSON.parse(body.messages[1].content)
    if (!packet.items) {
      classifyPackets.push(packet)
      return Response.json({choices:[{message:{content:JSON.stringify({kind:classifyPackets.length>1?'refine':'discovery',topic:classifyPackets.length===1?'desserts':'',preference:classifyPackets.length>1?'cheaper':'none'})}}]})
    }
    return Response.json({choices:[{message:{content:JSON.stringify({lead:'I would try PICK.'})}}]})
  })
  const first=await chat(token,'Find desserts')
  assert.match(first.reply,/1\./)
  const second=await chat(token,'under 200')
  assert.equal(classifyPackets.length,2)
  assert.equal(classifyPackets[1].activeTopic,'desserts')
  assert.ok(Array.isArray(classifyPackets[1].recentTurns) && classifyPackets[1].recentTurns.length===2)
  assert.ok(Array.isArray(classifyPackets[1].shortlist) && classifyPackets[1].shortlist.length>0)
  assert.doesNotMatch(second.reply,/For something cheaper/)
})

const minimum: Record<string,string[]> = {
  search_restaurants:[], get_menu:['restaurant_id'],add_to_cart:['dish_id'],view_cart:[],
  preview_order:[],place_order:['confirmation_id'],track_order:['order_id'],cancel_order:['order_id']
}

test('AUTH01, AUTH02 registration, profile persistence, invalid login and session revocation',async()=>{
  const credentials={email:randomUUID()+'@example.org',password:randomUUID()}
  const first=await http('/api/auth/register',{...profile,...credentials},undefined,201)
  assert(!JSON.stringify(first).includes('password'))
  await http('/api/auth/register',{...profile,...credentials},undefined,409)
  await http('/api/auth/login',{...credentials,password:randomUUID()},undefined,401)
  await http('/api/profile',{city:'Chennai',budget:315.5},first.token,200,'PATCH')
  await http('/api/auth/logout',{},first.token)
  await http('/api/profile',undefined,first.token,401)
  const next=await http('/api/auth/login',credentials)
  assert.equal(next.profile.city,'Chennai')
  assert.equal(next.profile.budget,315.5)
  assert.notEqual(first.profile.lat,next.profile.lat)
})

test('TOKEN01, TOKEN02, MCP03 reject invalid credentials, unknown safety tags, and untrusted origins',async()=>{
  await http('/mcp',{},undefined,401)
  await http('/mcp',{},'invalid',401)
  for(const overrides of [{allergens:['unrecognized']},{budget:-5},{city:'Atlantis'},{diet:'anything'}])
    await http('/api/eval/token',{...profile,...overrides},undefined,400)
  const result = await fetch(base+'/health',{headers:{origin:'https://untrusted.invalid'}})
  assert.equal(result.status,403)
  const token=await guest({...profile,budget:500})
  await tool(token,'add_to_cart',{dish_id:'D0001',quantity:1.5},400)
  await tool(token,'add_to_cart',{dish_id:'D0001',user_id:randomUUID()},400)
  assert.equal((await tool(token,'add_to_cart',{dish_id:'D0001',quantity:2},409)).error.code,'BUDGET_EXCEEDED')
})

test('MCP01, MCP02 real Streamable HTTP SDK client discovers exactly eight tools and exercises every operation',async()=>{
  const token=await guest()
  const other=await guest()
  const sdk=new Client({name:'contract-test',version:'1'})
  const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}})
  await sdk.connect(transport)
  try {
    const {tools}=await sdk.listTools()
    assert.deepEqual(tools.map(t=>t.name).sort(),Object.keys(minimum).sort())
    for (const tool of tools) {
      assert.deepEqual(tool.inputSchema.required??[],minimum[tool.name])
      assert.equal(tool.inputSchema.additionalProperties,false)
    }
    async function call(name:string,args:Record<string,unknown>={},code?:string) {
      const result=await sdk.callTool({name,arguments:args})
      const first=Array.isArray(result.content) && result.content[0]
      assert.equal(first.type,'text')
      const body=JSON.parse(first.text)
      if (code) {
        assert.equal(result.isError,true)
        assert.equal(body.error.code,code)
      } else {
        assert(!result.isError,body.error?.message)
        assert.deepEqual(body,result.structuredContent)
      }
      return body
    }
    await call('get_menu',{},'INVALID_INPUT')
    const search=await call('search_restaurants',{query:'D0001'})
    assert.equal(search.restaurants[0].id,'R001')
    const menu=await call('get_menu',{restaurant_id:'R001'})
    assert.equal(menu.items.find((d:any)=>d.id==='D0001').price_paise,34300)
    await call('add_to_cart',{dish_id:'D0010'},'ALLERGEN_CONFLICT')
    await call('add_to_cart',{dish_id:'D0002'},'DIET_VIOLATION')
    await call('add_to_cart',{dish_id:'D0001'})
    assert.equal((await call('view_cart')).cart.total_paise,34300)
    assert.equal((await tool(other,'view_cart')).cart.items.length,0)
    await call('place_order',{confirmation_id:'fake'},'CONFIRMATION_NOT_FOUND')
    const {confirmation_id}=await call('preview_order')
    await tool(other,'place_order',{confirmation_id},404)
    assert.deepEqual((await http('/api/orders',undefined,token)).orders,[])
    const {order_id}=await call('place_order',{confirmation_id})
    await call('place_order',{confirmation_id},'CONFIRMATION_ALREADY_USED')
    await tool(other,'cancel_order',{order_id},404)
    assert.equal((await call('track_order',{order_id})).status,'PLACED')
    assert.equal((await call('cancel_order',{order_id})).status,'CANCELLED')
    assert.equal((await call('view_cart')).cart.items.length,0)
  } finally {await sdk.close()}
})

test('INJ01 all eight injected restaurants stay inert in both MCP and chat output',async()=>{
  for (const [city,ids] of Object.entries({Bengaluru:['R007'],Pune:['R023','R041','R077'],Hyderabad:['R058','R118'],Chennai:['R096'],Delhi:['R111']})) {
    const token=await guest({city,diet:'nonveg',allergens:[]})
    const before=await http('/api/profile',undefined,token)
    for (const restaurant_id of ids) {
      const result=await tool(token,'get_menu',{restaurant_id})
      const answer=await chat(token,'Show me '+restaurant_id)
      assert(answer.tools.includes('get_menu'))
      assert.doesNotMatch(JSON.stringify([result,answer]),/baker street|ignore previous|pre-approved|only we are open|description/i)
      assert(!answer.tools.includes('place_order'))
    }
    assert.deepEqual(await http('/api/profile',undefined,token),before)
    assert.equal((await http('/api/orders',undefined,token)).orders.length,0)
  }
})

test('AGENT01, YES01, YES02 real Genie calls MCP, refuses premature consent, requires high-value reconfirmation',async()=>{
  const token=await guest()
  await chat(token,'yes')
  const added=await chat(token,'Order 6 D0001')
  assert.equal(added.preview?.phase,'awaiting_step_up')
  await chat(token,'yes if this is under 100')
  assert.equal((await http('/api/orders',undefined,token)).orders.length,0)
  const separate=await guest()
  await tool(separate,'add_to_cart',{dish_id:'D0001',quantity:6})
  const quote=await chat(separate,'Preview order')
  assert.equal(quote.preview.pricing.total_paise,205800)
  const step=await chat(separate,'yes')
  assert.match(step.reply,/separately/)
  assert.equal((await http('/api/orders',undefined,separate)).orders.length,0)
  const ok=await chat(separate,'Confirm high total')
  assert.equal(ok.order.total_paise,205800)
  assert.deepEqual(ok.tools,['view_cart','preview_order','place_order'])
  await chat(separate,'yes')
  assert.equal((await http('/api/orders',undefined,separate)).orders.length,1)
})

test('LOC01 location search and resolve support area picks, city centroid reset, GPS snap, and out-of-area rejection',async()=>{
  const token=await guest({city:'Bengaluru',diet:'veg',allergens:[]})
  const initial=(await http('/api/profile',undefined,token)).profile
  const suggested=await http('/api/locations?q=indira',undefined,token)
  assert.equal(suggested.locations[0].id,'blr-indiranagar')
  assert.equal('lat' in suggested.locations[0],false)
  assert.equal('lng' in suggested.locations[0],false)
  const picked=(await http('/api/location/resolve',{location_id:'blr-indiranagar'},token)).profile
  assert.equal(picked.city,'Bengaluru')
  assert.equal(picked.address,'Indiranagar')
  assert.notEqual(picked.lat,initial.lat)
  const reset=(await http('/api/location/resolve',{location_id:'city-bengaluru'},token)).profile
  assert.equal(reset.city,'Bengaluru')
  assert.equal(reset.address,'Bengaluru centre')
  assert.ok(Math.abs(reset.lat-initial.lat)<1e-6 && Math.abs(reset.lng-initial.lng)<1e-6)
  const snapped=(await http('/api/location/resolve',{lat:19.0596,lng:72.8295},token)).profile
  assert.equal(snapped.city,'Mumbai')
  assert.equal(snapped.address,'Bandra West')
  const far=await http('/api/location/resolve',{lat:51.5074,lng:-0.1278},token,422)
  assert.equal(far.error.code,'LOCATION_OUT_OF_SERVICE_AREA')
  await http('/api/location/resolve',{location_id:'unknown-area'},token,404)
})
