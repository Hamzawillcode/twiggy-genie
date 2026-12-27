import { randomUUID } from 'node:crypto'
import { retrieve, rerank } from './retrieval.ts'
import { classify, generateLead } from './model.ts'
import { extract, rewrite, type Food, type Preferences } from './query.ts'
import { AppError, type CallTool, type Profile } from './shared.ts'
import type { Cart, Dish } from './policy.ts'
import { allowed, clean, parseFood, quantity, restrictions, type Restrictions } from './intent.ts'
import { routeIntent } from './router.ts'

type Line = Cart['items'][number]
type Preview = {
  confirmation_id: string
  expires_at: string
  phase: 'awaiting_step_up' | 'ready'
  pricing: { total_paise: number }
  items: Line[]
  eta_min: number
  restaurant_name: string
}
type Pending = { kind:'place'|'extra', preview:Preview } | { kind:'cancel', id:string }
type Choice = { id:string, restaurant:string, qty:number, swap?:string, price?:number, name?:string, eta_min?:number }
type HistoryEntry = { role:'user'|'assistant', text:string }
export type Conversation = {
  city?:string
  activeRestaurant?:string
  profileVersion?: number
  cartVersion?: number
  displayed?: string[]
  choices?: Choice[]
  limits?: Restrictions
  pending?: Pending
  lastOrder?: string
  preferences?: Preferences
  shown?: string[]
  history?: HistoryEntry[]
}
type Candidate = Dish & { policy_eligible:boolean, eta_min:number }
type Reply = { reply:string, options?:string[], order?:unknown, preview?:Preview }
const inr = (paise:number) => '₹' + (paise / 100).toLocaleString('en-IN', {maximumFractionDigits:2})
const describe = (items:Line[]) => items.map(i=>`${i.quantity} × ${i.name} (${i.dish_id})`).join(', ')
const sameItems = (a:Line[], b:Line[]) => a.length === b.length && a.every(i =>
  b.some(j => i.dish_id === j.dish_id && i.quantity === j.quantity && i.price_paise === j.price_paise))
const changed = { reply:'Your cart or profile changed. Please review it again.', options:['View cart','Preview order'] }
const empty = { reply:'What would you like to add to your cart?', options:['Show me dosa','Suggest biryani','Find desserts'] }
const ambiguous = { reply:'What kind of food would you like?', options:['Something spicy','A light meal','Desserts'] }
const noPreview = { reply:'Please review your cart before confirming an order.', options:['Preview order','View cart'] }

function respects(cart: Cart, limits: Restrictions) {
  return cart.items.every(item => allowed(item, limits)) && cart.total_paise <= (limits.maxPaise ?? Infinity)
    && cart.eta_min <= (limits.maxMinutes ?? Infinity)
}

function blocked(limits:Restrictions, city:string): Reply {
  const avoid = limits.allergens.length ? ` without ${limits.allergens.join(', ').replaceAll('_',' ')}` : ''
  const max = limits.maxPaise != null ? ` up to ${inr(Math.max(0,limits.maxPaise))}` : ''
  const eta = limits.maxMinutes != null ? ` within ${limits.maxMinutes} minutes` : ''
  return {reply:`I couldn't find a matching ${limits.diet} option in ${city}${avoid}${max}${eta}. I won't place an order. Would you like another dish?`, options:['Suggest alternatives','View cart']}
}

function selectLine(text:string, cart:Cart, displayed?:string[]) {
  const ordinal = /\b(first|second|third|last)\b/.exec(text)?.[1]
  if (ordinal) {
    const i = ['first','second','third'].indexOf(ordinal)
    return cart.items.find(line => line.dish_id === displayed?.at(i))
  }
  const name = /\b(?:remove|delete|replace|swap|change)\s+(?:the\s+)?(.+?)(?:\s+(?:with|for|to|from)\b|$)/.exec(text)?.[1]
  if (name && !/^(it|that|one|this)$/.test(name)) {
    const matches = cart.items.filter(line => clean(line.name).includes(name) || clean(line.dish_id) === name)
    if (matches.length === 1) return matches[0]
    return
  }
  if (cart.items.length === 1) return cart.items[0]
}

function showCart(state:Conversation, cart:Cart): Reply {
  state.displayed = cart.items.map(i => i.dish_id)
  return cart.items.length ? {
    reply:`${describe(cart.items)}. Your total is ${inr(cart.total_paise)}.`,
    options:['Preview order', ...cart.items.slice(0,2).map(i => 'Remove ' + i.dish_id)],
  } : empty
}

async function quote(state:Conversation, call:CallTool, cart:Cart):Promise<Reply> {
  if (!cart.items.length) return empty
  if (!respects(cart,state.limits!)) return {reply:'Your cart conflicts with your food restrictions, budget or travel time. Please edit it first.',options:['View cart']}
  const preview:Preview = await call('preview_order',{})
  if (!sameItems(preview.items,cart.items) || preview.pricing.total_paise !== cart.total_paise || preview.eta_min !== cart.eta_min) return changed
  state.pending = {kind:'place',preview}
  state.displayed = cart.items.map(i => i.dish_id)
  state.cartVersion = cart.cart_version
  const extra = preview.phase === 'awaiting_step_up' ? ' I’ll ask again because the total exceeds ₹2,000.' : ''
  return { reply:`${describe(preview.items)} from ${preview.restaurant_name}. Total ${inr(cart.total_paise)}. ETA ${preview.eta_min} min.${extra} Place this order?`, preview, options:['Yes','No'] }
}

async function confirm(pending:Pending, state:Conversation, cart:Cart, call:CallTool):Promise<Reply> {
  if (pending.kind === 'cancel') {
    const order = await call('cancel_order',{order_id:pending.id})
    return {reply:`Order ${order.order_id} is cancelled.`, order}
  }
  let { preview } = pending
  if (!sameItems(preview.items,cart.items) || !respects(cart,state.limits!) || cart.total_paise !== preview.pricing.total_paise
    || cart.eta_min !== preview.eta_min || Date.parse(preview.expires_at) <= Date.now()) return changed
  if (preview.phase === 'awaiting_step_up') {
    if (pending.kind === 'place') {
      state.pending = {kind:'extra',preview}
      return {reply:`This order totals ${inr(cart.total_paise)}, above ₹2,000. Confirm this high total separately?`, options:['Confirm high total','No']}
    }
    const ready:Preview = await call('preview_order',{acknowledge_high_value:true,prior_confirmation_id:preview.confirmation_id})
    if (ready.phase !== 'ready' || !sameItems(ready.items,cart.items) || ready.pricing.total_paise !== cart.total_paise) return changed
    preview = ready
  }
  if (preview.phase !== 'ready') return changed
  const order = await call('place_order',{confirmation_id:preview.confirmation_id,expected_total_paise:cart.total_paise})
  state.lastOrder = order.order_id
  delete state.cartVersion
  delete state.preferences
  delete state.shown
  delete state.displayed
  delete state.limits
  delete state.choices
  delete state.history
  return {reply:`Order ${order.order_id} placed for ${inr(order.total_paise)}. ETA ${order.eta_min} min.`, order, options:['Track order','Cancel order']}
}

async function choose(choice:Choice, state:Conversation, call:CallTool, cart:Cart):Promise<Reply> {
  if (cart.restaurant_id && choice.restaurant !== cart.restaurant_id) return {reply:'Your cart has another restaurant. Please review it before switching.',options:['View cart']}
  const menu = await call('get_menu',{restaurant_id:choice.restaurant})
  const dish:Candidate|undefined = menu.items.find((item:Candidate)=>item.id===choice.id)
  const old = cart.items.find(line => line.dish_id===choice.swap)
  const total = cart.total_paise - (old ? old.price_paise*old.quantity : 0) + (dish?.price_paise ?? 0)*choice.qty
  const limits = state.limits!
  if (!dish?.policy_eligible || !allowed(dish,limits) || total > (limits.maxPaise ?? Infinity) || dish.eta_min > (limits.maxMinutes ?? Infinity)
    || (choice.price!=null && dish.price_paise!==choice.price) || (cart.items.length && cart.eta_min>(limits.maxMinutes??Infinity))
    || (choice.swap && !old) || cart.items.some(line=>line!==old&&!allowed(line,limits))) return changed
  const added = await call('add_to_cart',{
    restaurant_id:choice.restaurant,dish_id:choice.id,quantity:choice.qty,
    expected_cart_version:cart.cart_version,...(choice.swap ? {swap_dish_id:choice.swap} : {}),
  })
  return quote(state,call,added.cart)
}

type Trace = {step:(name:string)=>void, modelUsed:()=>void}
type Match = {dish:Candidate,place:string,score:number,fit:boolean}

async function recommend(profile:Profile,state:Conversation,cart:Cart,call:CallTool,food:Food,trace:Trace,swap?:Line,cheaperThan?:number):Promise<Reply> {
  const limits = state.limits!
  if (food.qty < 1 || food.qty > 20) return {reply:'Choose between 1 and 20 servings.'}
  const remaining = (limits.maxPaise ?? Infinity) - cart.total_paise + (swap ? swap.price_paise*swap.quantity : 0)
  const cap = Math.floor(Math.min(remaining, (cheaperThan??Infinity)-1) / food.qty)
  const stop = () => {
    trace.step('clarify')
    return blocked(limits,profile.city)
  }
  if (cap <= 0 || food.topic.length>160 || (cart.items.length && cart.eta_min>(limits.maxMinutes??Infinity))) return stop()
  const filter = extract(profile,limits,food,cap)
  trace.step('filters')
  const search:Record<string,unknown> = {city:filter.city}
  if (filter.spice_level==='spicy') search.min_spice = 4
  if (filter.spice_level==='mild') search.max_spice = 2
  if (cap <= 2147483647) search.max_price_paise = cap
  if (filter.max_eta_mins != null && filter.max_eta_mins <= 2147483647) search.max_eta_min = filter.max_eta_mins
  const results:Match[] = []
  const personalized = !swap && !food.id && !food.restaurant && (food.quick || food.light || food.filling || food.spicy || food.mild || !!cheaperThan)
  const visited = new Set<string>()
  async function collect(topic:string, ids?:Set<string>, similarity=0) {
    const input = topic ? {...search,query:topic} : search
    const places:{name:string,id:string,cuisine:string}[] = (await call('search_restaurants',input)).restaurants
    for (const place of places) {
      if (food.restaurant && clean(place.name)!==food.restaurant || cart.restaurant_id && place.id!==cart.restaurant_id) continue
      const menu = await call('get_menu',{restaurant_id:place.id,...(ids?{query:topic}:{})})
      for (const dish of menu.items as Candidate[]) {
        if (dish.restaurant_id!==place.id || visited.has(dish.id) || !dish.policy_eligible || !allowed(dish,limits)
          || dish.price_paise>cap || dish.eta_min>(filter.max_eta_mins??Infinity)) continue
        if (search.min_spice && dish.spice_level<4 || food.mild && dish.spice_level>2) continue
        if (swap && (swap.dish_id===dish.id || food.mild && dish.spice_level>=swap.spice_level)) continue
        if (!swap && state.shown?.includes(dish.id)) continue
        if (ids) {
          if (!ids.has(dish.id) || dish.name.split(' (')[0]!==topic) continue
        } else if (topic && ![dish.id,place.id,place.cuisine,dish.name].some(s=>clean(s).includes(clean(topic))) && clean(place.name)!==clean(topic)) continue
        const light = /\b(idli|salad|khichdi|upma|sprouts|bhel puri)\b/i.test(dish.name)
        const hearty = /\b(biryani|thali|paratha|dosa|chole bhature|fried rice|noodles|kadai paneer|pav bhaji|bowl)\b/i.test(dish.name)
        const fit = food.light ? light : food.filling ? hearty : true
        const score = dish.rating + similarity - dish.eta_min / (food.quick ? 4 : 80) - dish.price_paise / 100000
        visited.add(dish.id)
        results.push({dish,place:place.name,score,fit})
        if (ids) return
      }
      if (!personalized && results.length >= (food.buy ? 1 : 5)) break
    }
  }

  await collect(food.topic)
  let relaxed = ''
  const flexible = !food.restaurant && !food.id && !swap
  if (!results.length && flexible && food.topic) {
    trace.step('retry')
    trace.step('hybrid_search')
    const hits = await retrieve(food.topic,{city:filter.city,diet:filter.dietary,allergens:filter.excluded_allergens,budget:filter.max_price,
      lat:profile.lat,lng:profile.lng,maxMinutes:limits.maxMinutes,minSpice:food.spicy?4:undefined,maxSpice:food.mild?2:undefined})
    for (const hit of hits.slice(0,3)) await collect(hit.base,new Set(hit.ids),hit.score*10)
    food.buy=false
  }
  if (!results.length && flexible && (filter.cuisine || food.spicy && !food.topic)) {
    trace.step('retry')
    if (filter.cuisine) relaxed='I found no matches in that cuisine. Here are other cuisines within your limits.'
    else {
      delete search.min_spice
      relaxed='I found no spicy matches. These options have lower spice levels.'
    }
    food.buy=false
    await collect('')
  }
  if (!results.length) return stop()
  const label = (d:Candidate)=>personalized ? d.name.split(' (')[0] : d.name
  const unseen = results.filter(r=>!state.shown?.includes('dish:'+label(r.dish)))
  const candidates = !swap && unseen.length ? unseen : results
  const pool = personalized && candidates.some(r=>r.fit) ? candidates.filter(r=>r.fit) : candidates
  if (filter.semantic_query && pool.length>1 && flexible) {
    trace.step('semantic_rerank')
    const ids = await rerank(filter.semantic_query,pool.map(r=>r.dish.id))
    for (const item of pool) {
      const i = ids.indexOf(item.dish.id)
      if (i>=0) item.score+=0.6*(1-i/ids.length)
    }
  }
  pool.sort((a,b) => (cheaperThan ? a.dish.price_paise-b.dish.price_paise : 0) ||
    (food.quick ? a.dish.eta_min-b.dish.eta_min : 0) || b.score-a.score || a.dish.id.localeCompare(b.dish.id))
  const shortlist = pool.filter((r,i) => pool.findIndex(x=>label(x.dish)===label(r.dish))===i).slice(0,3)
  const choices = shortlist.map(({dish})=>({
    id:dish.id,restaurant:dish.restaurant_id,qty:food.qty,swap:swap?.dish_id,
    price:dish.price_paise,name:dish.name,eta_min:dish.eta_min,
  }))
  if (food.buy && !swap) return choose(choices[0],state,call,cart)
  state.choices = choices
  if (!swap) state.shown = [...new Set([...(state.shown??[]),...shortlist.flatMap(r=>[r.dish.id,'dish:'+label(r.dish)])])]
  const first = shortlist[0]
  const reasons = [food.spicy && !relaxed && 'spicy',food.mild && 'mild',first.fit && food.light && 'lighter',
    first.fit && food.filling && 'hearty', food.quick && 'quick',cheaperThan && 'cheaper'].filter((s):s is string=>typeof s==='string')
  const facts = shortlist.map(({dish})=>({dish:dish.name,price_paise:dish.price_paise*food.qty,eta_min:dish.eta_min,spice_level:dish.spice_level}))
  trace.step('grounded_response')
  const generated = await generateLead(reasons,facts)
  if (generated) {
    trace.modelUsed()
    trace.step('hosted_response')
  }
  const lead = generated || (reasons.length ? `For something ${reasons.join(' and ')}, I’d start with ${first.dish.name}.` : '')
  const caveat = personalized && !first.fit ? 'I couldn’t verify another match for your meal preference. Here’s what else fits your limits.' : ''
  const lines = shortlist.map(({dish,place},i)=>`${i+1}. ${food.qty} × ${dish.name} from ${place}, ${inr(dish.price_paise*food.qty)}, ${dish.eta_min} min` +
    (food.spicy || food.mild ? `, spice ${dish.spice_level}/5` : ''))
  return {reply:[relaxed,caveat,lead,...lines,'Which would you like?'].filter(Boolean).join('\n'),
    options:choices.map(c=>(swap?'Swap for ':'Add ')+c.id)}
}

async function respond(profile:Profile, state:Conversation, message:string, call:CallTool, trace:Trace):Promise<Reply> {
  const text = clean(message).replace(/[.!]+$/,'')
  const pending = state.pending
  const choices = state.choices ?? []
  delete state.pending
  trace.step('intent')
  const activeLimits = state.limits ? {
    diet: state.limits.diet,
    ...(state.limits.maxPaise != null ? { max_price_inr: state.limits.maxPaise / 100 } : {}),
    ...(state.limits.maxMinutes != null ? { max_eta_min: state.limits.maxMinutes } : {}),
  } : undefined
  const shortlist = choices.filter(c=>c.name && c.price!=null).slice(0,3).map(c=>({
    name:c.name!, price_inr:c.price!*c.qty/100, ...(c.eta_min!=null ? {eta_min:c.eta_min} : {}),
  }))
  const advice = await classify(message,!!choices.length,!!pending,{
    recentTurns:state.history,
    activeTopic:state.preferences?.topic || undefined,
    activeLimits,
    shortlist,
  })
  if (advice) {
    trace.modelUsed()
    trace.step('llm_'+advice.kind)
  }
  const {cart}:{cart:Cart} = await call('view_cart',{})
  state.activeRestaurant=cart.restaurant_id??undefined
  state.city=profile.city
  const stale = (state.profileVersion !== undefined && state.profileVersion!==profile.version)
    || (state.cartVersion !== undefined && state.cartVersion!==cart.cart_version)
  state.profileVersion = profile.version
  state.cartVersion = cart.cart_version
  if (stale) {
    delete state.displayed
    delete state.shown
    delete state.choices
  }
  const activeChoices = stale ? [] : choices
  const route = routeIntent(message,{pending:pending?.kind,stale,lastOrder:state.lastOrder})
  if (route.kind==='reset') {
    if (cart.items.length) return { reply:'Please empty your cart before resetting chat preferences.', options:['View cart'] }
    delete state.limits
    delete state.preferences
    delete state.shown
    delete state.choices
    delete state.history
    return ambiguous
  }
  state.limits = restrictions(profile,message,state.limits)
  if (route.kind==='decline') return {reply:'Okay. I didn’t change your cart or order.'}
  if (route.kind==='changed') return changed
  if (route.kind==='review') return noPreview
  if (route.kind==='clarify') {
    trace.step('clarify')
    return {reply:'Please give one clear action at a time. I haven’t changed your cart or order.',options:['View cart','Track order']}
  }
  if (route.kind==='approve') return pending && !stale ? confirm(pending,state,cart,call) : noPreview
  if (route.kind==='track' || route.kind==='cancel') {
    const id = route.id
    if (!id) return {reply:'Which order ID should I check?'}
    const order = await call('track_order',{order_id:id})
    if (route.kind==='cancel' && order.cancellable) {
      state.pending = {kind:'cancel',id}
      return {reply:`Cancel order ${id} from ${order.restaurant_name} for ${inr(order.total_paise)}?`,options:['Confirm cancellation','No']}
    }
    return {reply:`Order ${id} is ${order.status.toLowerCase().replaceAll('_',' ')}.${order.cancellable?'':' It cannot be cancelled.'}`,order}
  }
  if (route.kind==='cart') return showCart(state,cart)
  if (state.limits.unknown) return {reply:'I can’t verify that restriction from the menu tags. I won’t add or order food. You can start over with an empty cart.',options:['Start over']}
  if (route.kind==='preview') return quote(state,call,cart)
  if (/^(?:please )?(?:add|choose|order) (?:the )?(?:cheapest|least expensive)(?: one| item| option)?(?: to (?:my |the )?cart)?$/.test(text)) {
    if (stale) return changed
    const best = activeChoices.filter(c=>c.price!=null).sort((a,b)=>a.price!*a.qty-b.price!*b.qty)[0]
    if (!best) return {reply:'Which dishes should I compare? Please ask for a shortlist first.'}
    delete state.choices
    return choose(best,state,call,cart)
  }
  const pick = /^(?:add|swap for|choose|order) (d\d{4})$/.exec(text)
  const ordinal = /^(?:add |choose |order )?(?:the )?(first|second|third|1|2|3)(?: one)?$/.exec(text)?.[1]
  const index = ordinal ? ['first','second','third'].indexOf(ordinal) : -1
  const selected = pick ? activeChoices.find(c=>c.id.toLowerCase()===pick[1]) : ordinal ? activeChoices[index>=0 ? index : Number(ordinal)-1] : undefined
  if (selected) {
    if (stale) return changed
    delete state.choices
    return choose(selected,state,call,cart)
  }
  if (ordinal || text.startsWith('swap for ')) return {reply:'Which dish do you mean? Please give its name or ID.'}
  if (route.kind==='edit') {
    const remove = route.operation==='remove'
    const swap = route.operation==='swap'
    const more = route.operation==='more'
    const target = selectLine(text,cart,state.displayed)
    if (!target) return {reply:'Which dish should I change?', options:cart.items.length ? ['View cart'] : empty.options}
    if (swap) {
      const phrase = text.split(/\b(?:for|with)\b/).at(-1)!.trim()
      const food = parseFood(phrase)
      food.qty = target.quantity
      return recommend(profile,state,cart,call,food,trace,target)
    }
    const qty = remove ? 0 : more ? target.quantity+1 : text.includes('double it') ? target.quantity*2 : quantity(text)
    if (qty == null || (!remove && qty<1) || qty>20) return {reply:'How many servings would you like, between 1 and 20?'}
    const total = cart.total_paise + (qty-target.quantity)*target.price_paise
    if (qty && (!allowed(target,state.limits) || total > (state.limits.maxPaise??Infinity))) return blocked(state.limits,profile.city)
    const next = await call('add_to_cart',{dish_id:target.dish_id,quantity:qty,set_quantity:true,expected_cart_version:cart.cart_version})
    state.cartVersion = next.cart.cart_version
    delete state.choices
    return next.cart.items.length ? quote(state,call,next.cart) : {reply:'Your cart is now empty.'}
  }
  if (advice?.kind==='cart_read') return showCart(state,cart)
  if (advice?.kind==='status') {
    if (!state.lastOrder || /\d/.test(message)) return {reply:'Which order ID should I check?'}
    const order = await call('track_order',{order_id:state.lastOrder})
    return {reply:`Your order is ${order.status.toLowerCase().replaceAll('_',' ')}.`,order}
  }
  trace.step('rewrite')
  const {food,refine,cheaper,constraintFollowUp,preferences} = rewrite(text,state.preferences,advice)
  // A discovery request always shows choices. Only an explicit dish ID can skip selection.
  food.buy = route.kind==='food' && route.canAdd && /^(?:please )?(?:add|order|buy) (?:\d+ )?d\d{4}(?: to (?:my |the )?cart)?$/.test(text)
  if (!refine && !food.topic && !food.spicy && !food.light && !food.filling && !food.quick && !food.mild) {
    if (advice?.kind==='placement') return noPreview
    if (advice?.kind==='cart_mutation') return {reply:'Which dish should I change?',options:['View cart']}
  }
  if (advice?.kind==='clarify' && !food.id && !food.spicy && !food.light && !food.filling && !refine ||
      !refine && !food.topic && !food.spicy && !food.light && !food.mild && !food.quick && !food.filling && !/\b(jain|veg|vegetarian|dinner|lunch|breakfast|alternatives|cheap|quick|minutes?|mins?|under|below)\b/.test(text)) {
    trace.step('clarify')
    return ambiguous
  }
  if (refine && stale) return changed
  const reference = activeChoices[0]?.price
  if (cheaper && !reference) {
    trace.step('clarify')
    return {reply:'What price should I stay under?'}
  }
  state.preferences = preferences
  if (!refine || cheaper || constraintFollowUp) delete state.shown
  delete state.choices
  return recommend(profile,state,cart,call,food,trace,undefined,cheaper ? reference!*activeChoices[0].qty : undefined)
}

type OnStep = (name:string)=>void

export async function turn(profile:Profile,state:Conversation,message:string,call:CallTool,onStep?:OnStep) {
  const tools:string[] = []
  const steps:string[] = []
  const step = (name:string)=>{steps.push(name); onStep?.(name)}
  let mode = 'local'
  const result = await respond(profile,state,message,async(name,args)=>{
    step(name)
    tools.push(name)
    const response = await call(name,args)
    if (name==='add_to_cart') state.activeRestaurant=response.cart.restaurant_id??undefined
    if (name==='place_order') delete state.activeRestaurant
    return response
  },{step,modelUsed:()=>{mode='model'}})
  const reset = /^(?:start over|reset chat|new request)$/.test(clean(message).replace(/[.!]+$/,''))
  if (!result.order && !reset) {
    const cleanReply = result.reply.replace(/\s+/g, ' ').slice(0, 220)
    const next: HistoryEntry[] = [
      ...(state.history ?? []),
      { role: 'user', text: message.slice(0, 180) },
      { role: 'assistant', text: cleanReply },
    ]
    state.history = next.slice(-8)
  }
  return {...result,tools,mode,steps}
}

export async function chat(profile:Profile,message:string,call:CallTool,onStep?:OnStep) {
  const {pool} = await import('./db.ts')
  const lease = randomUUID()
  const locked = await pool.query(
    `INSERT INTO genie_conversations(user_id,lease,leased_until)
     VALUES ($1,$2,clock_timestamp()+interval '90 seconds')
     ON CONFLICT(user_id) DO UPDATE SET lease=excluded.lease,leased_until=excluded.leased_until
     WHERE genie_conversations.leased_until IS NULL OR genie_conversations.leased_until < clock_timestamp()
     RETURNING state`,[profile.id,lease])
  if (!locked.rowCount) throw new AppError('CHAT_BUSY','Please wait for the previous turn to finish.',409)
  const state:Conversation = locked.rows[0].state
  try {
    return await turn(profile,state,message,call,onStep)
  } catch (e) {
    delete state.pending
    delete state.choices
    throw e
  } finally {
    await pool.query('UPDATE genie_conversations SET state=$3,lease=NULL,leased_until=NULL WHERE user_id=$1 AND lease=$2',[profile.id,lease,state])
  }
}
