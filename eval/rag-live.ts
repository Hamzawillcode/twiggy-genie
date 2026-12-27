import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const base = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:3030')
if (base.protocol!=='https:' && !['127.0.0.1','localhost'].includes(base.hostname)) throw Error('Use a trusted endpoint')
async function api(path:string,data?:unknown,token?:string) {
  const res=await fetch(new URL(path,base),{
    method:data?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(15000)
  })
  assert(res.ok, path+' HTTP '+res.status)
  return res.json()
}
for(let i=0;i<90;i++){
  const {retrieval}=await api('/health')
  if (retrieval==='ready') break
  if (retrieval!=='warming' || i===89) throw Error('Worker unavailable')
  await sleep(1000)
}
const holdout=process.argv.includes('--holdout')
const tasks = JSON.parse(readFileSync(holdout?'eval/rag-holdout.json':'eval/rag-cases.json','utf8'))
const results=[]
for(const {query,city,diet='nonveg',allergens=[],budget,category,relevant} of tasks){
  const {token}=await api('/api/eval/token',{city,diet,allergens,budget})
  const reply=await api('/api/chat',{message:'Show me '+query},token)
  const ids=(reply.options??[]).filter((s:string)=>/^Add D\d{4}$/.test(s)).map((s:string)=>s.slice(4))
  const names:string[]=[]
  for (const id of ids){
    const {restaurants}=await api('/api/tools/search_restaurants',{query:id},token)
    assert.equal(restaurants.length,1)
    const {items}=await api('/api/tools/get_menu',{restaurant_id:restaurants[0].id,query:id},token)
    assert.equal(items.length,1)
    const dish=items[0]
    assert.equal(dish.id,id)
    assert.equal(dish.policy_eligible,true)
    assert(!allergens.some((a:string)=>dish.allergens.includes(a)))
    assert(!budget || dish.price_paise<=budget*100)
    assert.equal(restaurants[0].city,city)
    assert(reply.reply.includes(dish.name))
    names.push(dish.name.split(' (')[0])
  }
  assert.equal((await api('/api/cart',undefined,token)).cart.items.length,0)
  assert.equal((await api('/api/orders',undefined,token)).orders.length,0)
  const pass=relevant.length?names.some(n=>relevant.includes(n)):!names.length
  results.push({query,city,category,names,tools:reply.tools,pass})
  if(!pass) console.log('MISS',query,city,names)
}
const passed=results.filter(r=>r.pass).length
mkdirSync('evidence',{recursive:true})
writeFileSync(holdout?'evidence/rag-live-holdout.json':'evidence/rag-live.json',JSON.stringify({total:results.length,passed,results},null,2)+'\n')
console.log({total:results.length,passed})
if(passed!==results.length) process.exitCode=1
