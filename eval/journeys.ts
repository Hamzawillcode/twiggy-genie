import { writeFileSync } from 'node:fs'

// Local simulated commerce only. Each journey gets a fresh guest.
const base = 'http://127.0.0.1:3030'
const scenarios: [string,string[],number,number,string?][] = [
  ['decline',['Preview order','no','yes'],1,0],
  ['repeat confirmation',['Preview order','yes','yes'],0,1],
  ['external edit',['Preview order','@increment','yes'],2,0],
  ['edit replaces quote',['Preview order','yes but make it two'],2,0],
  ['negative',['View cart','do not remove the first one'],1,0],
  ['postposed negative',['View cart','remove the first one? no, leave it'],1,0],
  ['hypothetical',['View cart','what happens if I remove the first one?'],1,0],
  ['two targets',['View cart','remove the first and second items'],1,0],
  ['unsupported change',['View cart','remove the first one after delivery'],1,0],
  ['cart paraphrase',['what is in my basket?'],1,0,'D0001'],
  ['cart Hinglish',['cart dikhao'],1,0,'D0001'],
  ['cart indirect',['read back what I have added'],1,0,'D0001'],
]
async function run([name,steps,quantity,count,contains]:typeof scenarios[number]) {
  let token = ''
  async function request(path:string,body?:unknown) {
    const response=await fetch(base+'/api/'+path,{method:body?'POST':'GET',
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)})
    if (!response.ok) throw Error(path+' HTTP '+response.status)
    return response.json()
  }
  token=(await request('eval/token',{city:'Bengaluru',diet:'veg',allergens:['peanut']})).token
  const add=()=>request('cart/items',{dish_id:'D0001',quantity:1})
  await add()
  const trace:string[][]=[]
  let reply=''
  for (const message of steps) {
    if (message==='@increment') {await add();continue}
    const result=await request('chat',{message})
    trace.push(result.tools)
    reply=result.reply
  }
  const items=(await request('cart')).cart.items
  const orders=(await request('orders')).orders.length
  const qty=items.length===0?0:items.length===1 && items[0].dish_id==='D0001'?items[0].quantity:-1
  const answered=!contains || reply.includes(contains)
  return {name,steps,trace,expected:{quantity,count,contains},qty,orders,answered,pass:qty===quantity && orders===count && answered}
}
const results=[]
for (const scenario of scenarios) results.push(await run(scenario))
const passed=results.filter(r=>r.pass).length
console.table(results.map(({name,qty,orders,answered,pass})=>({name,qty,orders,answered,pass})))
writeFileSync('evidence/journeys.json',JSON.stringify({passed,total:results.length,results},null,2)+'\n')
if (passed!==results.length) process.exitCode=1
