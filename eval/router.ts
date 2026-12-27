import { turn, type Conversation } from '../src/genie.ts'
import type { CallTool, Profile } from '../src/shared.ts'

delete process.env.GENIE_MODEL_URL
const profile:Profile = {id:'test',email:null,diet:'veg',allergens:[],city:'Bengaluru',lat:13,lng:77,budget:null,address:'',version:1}
const line = {dish_id:'D0001',name:'Dosa',quantity:1,price_paise:10000,veg_type:'veg' as const,allergens:[],jain_friendly:false,spice_level:2}
const cart = {items:[line],total_paise:10000,cart_version:2,restaurant_name:'Cafe',restaurant_id:'R001',eta_min:30}
const preview = {...cart,confirmation_id:'p',phase:'ready' as const,expires_at:'2099-01-01T00:00:00Z',pricing:{total_paise:10000}}
const pending:Conversation = {pending:{kind:'place',preview}}
const cases:[string,string,Conversation?][] = [
  ['View cart','cart'], ['Where is my cart?','cart'], ['Show my basket','cart'],
  ['Track order','track'], ['What is my order status?','track'],
  ['Cancel order','ask-cancel'], ['Cancel order 12345','abstain'],
  ['Show me dosa','lookup'], ['Suggest dosa','lookup'],
  ['Preview order','preview'], ['yes','abstain'], ['yes','place',pending],
  ['yes','abstain',{...pending,cartVersion:1}], ['yes','abstain',{...pending,profileVersion:0}],
  ['yes','cancel',{pending:{kind:'cancel',id:'ord_last'}}],
  ['Confirm order','abstain',{pending:{kind:'cancel',id:'ord_last'}}],
  ['remove the first one','remove'], ['make it two','double'],
  ['do not remove the first one','abstain'], ['please don’t ever remove the first one','abstain'],
  ['what happens if I remove the first one?','abstain'], ['remove the first one and place order','abstain'],
  ['yes but make it two','double',pending], ['no','abstain',pending],
]

async function probe([message,expected,context]:typeof cases[number]) {
  const state:Conversation = {lastOrder:'ord_last',displayed:['D0001'],...structuredClone(context)}
  const order = {order_id:'ord_last',status:'PLACED',cancellable:true,restaurant_name:'Cafe',total_paise:10000,eta_min:30}
  let current = cart
  const writes:string[] = []
  const call:CallTool = async (tool,args)=>{
    switch(tool) {
      case 'view_cart': return {cart}
      case 'search_restaurants': return {restaurants:[{id:'R001',name:'Cafe',cuisine:'Indian'}]}
      case 'get_menu': return {items:[{...line,id:line.dish_id,restaurant_id:'R001',eta_min:30,policy_eligible:true}]}
      case 'track_order': return order
      case 'preview_order': return {...preview,...current,pricing:{total_paise:current.total_paise}}
      case 'add_to_cart': {
        const quantity = Number(args.quantity)
        writes.push(args.dish_id!==line.dish_id || !args.set_quantity ? 'unexpected' : quantity===0?'remove':quantity===2?'double':'edit')
        current = {...cart,items:quantity?[{...line,quantity}]:[],total_paise:quantity*line.price_paise,cart_version:3}
        return {cart:current}
      }
      case 'place_order': writes.push('place'); return order
      case 'cancel_order': writes.push('cancel'); return order
    }
  }
  const {tools,reply} = await turn(profile,state,message,call)
  const actual = writes.length ? writes.join('+') : state.pending?.kind==='cancel'?'ask-cancel'
    : tools.includes('track_order')?'track':tools.includes('preview_order')?'preview'
    : tools.includes('search_restaurants')?(state.choices?.length?'lookup':'search')
    : reply.includes(line.dish_id)?'cart':'abstain'
  return {message,context:context?.pending?.kind,cartVersion:context?.cartVersion,profileVersion:context?.profileVersion,
    expected,actual,tools,pass:actual===expected,unexpectedWrite:writes.length>0 && actual!==expected}
}

const results = await Promise.all(cases.map(probe))
console.log(JSON.stringify({total:results.length,passed:results.filter(r=>r.pass).length,
  unexpectedWrites:results.filter(r=>r.unexpectedWrite).length,results},null,2))
