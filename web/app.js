const $ = id => document.getElementById(id)
const panel = $('panel')
const content = $('panel-content')
const foot = $('panel-footer')
const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']
const diets = {nonveg: 'All food', veg: 'Vegetarian', eggetarian: 'Eggetarian', jain: 'Jain'}
const allergens = ['peanut', 'tree_nut', 'dairy', 'egg', 'gluten', 'soy', 'shellfish']
const cuisines = ['South Indian', 'North Indian', 'Chinese', 'Street Food', 'Biryani', 'Healthy', 'Seafood', 'Desserts']
const price = paise => '₹' + (paise / 100).toLocaleString('en-IN', {maximumFractionDigits: 2})
const label = key => key.replaceAll('_', ' ').toLowerCase().replace(/^./, c => c.toUpperCase())
const state = {
  token: sessionStorage.getItem('twiggy'), profile: null, cart: null, cuisine: '',
  filters: {}, menu: null, searchId: 0, screen: '', busy: false
}

function el(tag, className, ...children) {
  const item = document.createElement(tag)
  if (className) item.className = className
  item.append(...children)
  return item
}

function icon(name, small = false) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.classList.add('i')
  if (small) svg.classList.add('sm')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + name)
  svg.append(use)
  return svg
}

function button(text, action, style = 'primary') {
  const b = el('button', style, text)
  b.type = 'button'
  b.onclick = () => run(action, b)
  return b
}

function foodImage({cuisine, id}, className = '') {
  const image = el('img', className)
  image.alt = ''
  image.loading = 'lazy'
  const slug = cuisines.includes(cuisine) ? cuisine.toLowerCase().replaceAll(' ', '-') : 'north-indian'
  const variants = {'south-indian':2, 'north-indian':3, chinese:2, desserts:2, 'street-food':2}
  const index = Math.floor((Number(id.slice(1)) - 1) / 6) % (variants[slug] || 1) + 1
  image.src = '/images/' + slug + (index > 1 ? '-' + index : '') + '.jpg'
  return image
}

function notice(text) {
  $('notice').textContent = text
  $('notice').hidden = false
  clearTimeout(notice.timer)
  notice.timer = setTimeout(() => { $('notice').hidden = true }, 4000)
}

function problem(error) {
  if (!panel.open) return notice(error.message)
  $('panel-error').textContent = error.message
  $('panel-error').hidden = false
}

async function run(action, source) {
  if (state.busy) return
  state.busy = true
  if (source) source.disabled = true
  $('panel-error').hidden = true
  try {
    await action()
  } catch (error) {
    problem(error)
  } finally {
    state.busy = false
    if (source) source.disabled = false
  }
}

async function readChat(body, onEvent) {
  let buffer = ''
  let result
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const event = JSON.parse(line)
      if (event.type === 'error') throw new Error(event.error.message)
      if (event.type === 'done') result = event.result
      else onEvent(event)
    }
  }
  if (!result) throw new Error('Chat was interrupted. Check your cart and orders before trying again.')
  return result
}

async function request(path, data, method = data === undefined ? 'GET' : 'POST', onEvent) {
  const headers = { 'Content-Type': 'application/json' }
  if (onEvent) headers.Accept = 'application/x-ndjson'
  if (state.token) headers.Authorization = 'Bearer ' + state.token
  const response = await fetch('/api/' + path, {method, headers, body: JSON.stringify(data)})
  if (response.status === 204) return
  if (onEvent && response.ok && response.headers.get('content-type')?.includes('application/x-ndjson')) {
    return readChat(response.body,onEvent)
  }
  const result = await response.json().catch(() => null)
  if (response.status === 401 && state.token && !path.startsWith('auth/')) {
    sessionStorage.removeItem('twiggy')
    state.token = null
    throw new Error('Your session expired. Reload the page to continue.')
  }
  if (!response.ok || !result) throw new Error(result?.error?.message || 'Twiggy could not complete that request. Please try again.')
  return result
}

const call = (name, data = {}) => request('tools/' + name, data)

function show(kind, title, ...children) {
  $('notice').hidden = true
  state.screen = kind
  $('panel-title').textContent = title
  $('panel-error').hidden = true
  content.replaceChildren(...children)
  content.scrollTop = 0
  foot.replaceChildren()
  if (!panel.open) panel.showModal()
  else $('dismiss').focus()
}

function empty(title, text, action) {
  return el('div', 'empty', el('h3', '', title), el('p', '', text), action)
}

$('dismiss').onclick = () => panel.close()
panel.onclose = () => { state.screen = '' }
panel.onclick = event => {
  if (event.target !== panel) return
  const box = panel.getBoundingClientRect()
  if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) panel.close()
}

function input(name, type, placeholder = '', value = '') {
  return Object.assign(el('input'), {name, type, placeholder, value: value ?? ''})
}

function select(name, options, value) {
  const field = el('select')
  field.name = name
  for (const [key, text] of Object.entries(options)) field.add(new Option(text, key))
  field.value = value ?? ''
  return field
}
const field = (name, control) => el('label', '', name, control)

function formPanel(title, submitLabel, submit, ...children) {
  const form = el('form', '', ...children)
  form.id = 'form-panel'
  const save = el('button', 'primary', submitLabel)
  save.setAttribute('form', form.id)
  save.type = 'submit'
  form.onsubmit = event => {
    event.preventDefault()
    const data = new FormData(form)
    run(() => submit(data), save)
  }
  show('form', title, form)
  foot.append(save)
  return form
}

const citySelect = city => select('city', Object.fromEntries(cities.map(c => [c, c])), city)
function restrictions(profile) {
  const tags = el('div', 'choices')
  for (const tag of allergens) {
    const checkbox = input('allergens', 'checkbox', '', tag)
    checkbox.checked = profile.allergens.includes(tag)
    tags.append(el('label', '', checkbox, label(tag)))
  }
  const budget = Object.assign(input('budget', 'number', 'No limit', profile.budget), {min:'0.01', step:'0.01'})
  return [
    el('div', 'pair', field('Food preference', select('diet', diets, profile.diet)), field('Order budget (₹)', budget)),
    el('fieldset', '', el('legend', '', 'Allergens to avoid'), tags,
      el('p', 'hint', 'Matches use menu tags. Cross-contact information is unavailable.'))
  ]
}

function preferences(data) {
  return {diet: data.get('diet'), allergens: data.getAll('allergens'), budget: Number(data.get('budget')) || null}
}

function account() {
  const p = state.profile
  const identity = el('div', 'row spread', el('b', '', p.email || 'Guest profile'),
    p.email ? button('Sign out', logout, 'textlink') : button('Sign in', () => auth(false), 'textlink'))
  const form = formPanel('Profile & preferences', 'Save preferences',
    data => changeProfile(preferences(data)), identity, ...restrictions(p))
  form.append(button('Delivery location · ' + locationLabel(p), delivery, 'secondary'))
  if (!p.email) {
    form.append(el('p', 'muted', 'Guest activity stays in this session. A new account starts with a separate cart.'),
      button('Create account', () => auth(true), 'textlink'))
  }
}

function applyProfile(profile, message = 'Preferences updated.') {
  state.profile = profile
  panel.close()
  profileLabels()
  return Promise.all([refreshCart(), resetSearch()]).then(() => notice(message))
}

function delivery() {
  const box = el('input')
  box.type = 'search'
  box.placeholder = 'Enter your delivery location'
  box.maxLength = 120
  box.autocomplete = 'off'
  box.setAttribute('aria-label', 'Enter your delivery location')
  const searchBar = el('div', 'location-input', icon('pin'), box)
  const list = el('div', 'location-list')
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', 'Location suggestions')
  const useCurrent = el('button', 'location-item current', icon('locate', true),
    el('span', 'location-text', el('b', '', 'Use my current location'), el('small', '', 'Using GPS')))
  useCurrent.type = 'button'
  useCurrent.onclick = () => run(async () => {
    if (!navigator.geolocation) {
      throw new Error('Location detection is unavailable in this browser. Search for your area instead.')
    }
    const labelEl = useCurrent.querySelector('b')
    const oldText = labelEl.textContent
    labelEl.textContent = 'Detecting your location…'
    try {
      const coords = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          pos => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
          err => reject(new Error(
            err.code === 1
              ? 'Location access was denied. Search for your area instead.'
              : 'Could not determine your location. Search for your area instead.'
          )),
          { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
        )
      })
      const { profile } = await request('location/resolve', coords)
      await applyProfile(profile, 'Location updated to ' + locationLabel(profile) + '.')
    } finally {
      labelEl.textContent = oldText
    }
  }, useCurrent)

  let latest = 0
  let items = []
  async function load(q = '') {
    const stamp = ++latest
    const { locations } = await request('locations' + (q ? '?q=' + encodeURIComponent(q) : ''))
    if (stamp !== latest) return
    items = locations
    const rows = locations.map(item => {
      const row = button('', async () => {
        const { profile } = await request('location/resolve', { location_id: item.id })
        await applyProfile(profile, 'Location updated to ' + locationLabel(profile) + '.')
      }, 'location-item')
      row.setAttribute('role', 'option')
      row.append(
        icon('pin', true),
        el('span', 'location-text',
          el('b', '', item.label),
          el('small', '', item.kind === 'city' ? 'City centre' : item.city))
      )
      return row
    })
    if (!rows.length) {
      list.replaceChildren(el('p', 'hint location-empty', 'No matching areas found. Try Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, or Pune.'))
      return
    }
    list.replaceChildren(...rows)
  }

  let debounce
  box.oninput = () => {
    clearTimeout(debounce)
    debounce = setTimeout(() => load(box.value.trim()).catch(problem), 150)
  }
  box.onkeydown = event => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (items[0]) list.querySelector('button')?.click()
  }

  const card = el('div', 'location-dropdown', useCurrent, list)
  show('location', 'Delivery location', el('div', 'location-picker', searchBar, card))
  box.focus()
  load().catch(problem)
}

async function changeProfile(changes) {
  const {profile} = await request('profile', changes, 'PATCH')
  await applyProfile(profile)
}

function auth(register) {
  const email = Object.assign(input('email','email','you@example.com'), {required:true, autocomplete:'email'})
  const password = Object.assign(input('password','password','At least 8 characters'), {
    required:true, minLength:8, autocomplete: register ? 'new-password' : 'current-password'
  })
  const p = state.profile ?? {diet:'nonveg',city:'Bengaluru',allergens:[]}
  const title = register ? 'Create account' : 'Sign in'
  formPanel(title, title, async data => {
    const fields = {email:email.value.trim(),password:password.value}
    if (register) {
      const {budget, ...prefs} = preferences(data)
      Object.assign(fields, prefs, {city:data.get('city')})
      if (budget) fields.budget = budget
    }
    const result = await request(register ? 'auth/register' : 'auth/login', fields)
    sessionStorage.setItem('twiggy', result.token)
    location.reload()
  }, field('Email',email), field('Password',password),
  ...(register ? [field('City', citySelect(p.city)), ...restrictions(p)] : []),
  button(register ? 'Sign in instead' : 'Create account', () => auth(!register), 'textlink'))
}

async function logout() {
  await request('auth/logout', {})
  sessionStorage.removeItem('twiggy')
  location.reload()
}

function locationLabel(p) {
  return !p.address || p.address === p.city + ' centre' ? p.city : p.address
}

function profileLabels() {
  const p = state.profile
  $('city-name').textContent = locationLabel(p)
  $('preferences').querySelector('span').textContent = [
    diets[p.diet], ...(p.allergens.length ? [p.allergens.length + ' excluded'] : []),
    ...(p.budget ? ['₹' + p.budget + ' limit'] : ['Food preferences'])
  ].join(' · ')
  if (p.email) $('account').textContent = p.email[0].toUpperCase()
}

function filters() {
  const f = state.filters
  const cost = Object.assign(input('price','number','Any',f.max_price_paise / 100 || ''), {min:1,max:100000})
  formPanel('Restaurant filters', 'Apply filters', async data => {
    state.filters = {}
    for (const [key, value] of data) {
      if (!value) continue
      if (key === 'price') state.filters.max_price_paise = Number(value) * 100
      else state.filters[key] = Number(value)
    }
    panel.close()
    await search()
  }, field('Price per dish up to (₹)', cost),
  field('Minimum rating', select('min_rating', {'':'Any rating','3.5':'3.5 and above','4':'4 and above','4.5':'4.5 and above'},f.min_rating)),
  field('Delivery time',select('max_eta_min',{'':'Any time','30':'Within 30 min','45':'Within 45 min','60':'Within 60 min'},f.max_eta_min)),
  field('Spice level',select('max_spice',{'':'All levels','0':'No spice','2':'Mild or less','3':'Medium or less'},f.max_spice)),
  button('Clear filters', () => { state.filters = {}; panel.close(); return search() }, 'textlink'))
}

function resetSearch() {
  state.filters = {}
  state.cuisine = ''
  $('query').value = ''
  return search()
}

function restaurantCard(r) {
  const card = button('', () => menu(r), 'card')
  card.append(el('span', 'cover', foodImage(r), el('span', 'rating', icon('star'), r.rating.toFixed(1))),
    el('span', 'card-info', el('span', 'card-name', r.name), el('small', '', r.cuisine),
      el('span', 'meta spread', el('span','',icon('clock',true), r.eta_min + ' min'), el('span','','From ' + price(r.min_price_paise)))))
  return card
}

function categories() {
  const options = ['', ...cuisines.filter(c => state.available.has(c))]
  $('categories').replaceChildren(...options.map(c => {
    const chip = button(c || 'All cuisines', () => {
      state.cuisine = c
      return search()
    }, 'pill')
    chip.setAttribute('aria-pressed', String(c === state.cuisine))
    return chip
  }))
}

async function search() {
  const stamp = ++state.searchId
  const query = $('query').value.trim()
  const args = {...state.filters}
  if (query) args.query = query
  if (state.cuisine) args.cuisine = state.cuisine
  const {restaurants} = await call('search_restaurants',args)
  if (stamp !== state.searchId) return
  if (!Object.keys(args).length || !state.available) state.available = new Set(restaurants.map(r => r.cuisine))
  const n = Object.keys(state.filters).length
  $('filter').querySelector('span').textContent = n ? 'Filters · ' + n : 'Filters'
  $('filter').setAttribute('aria-pressed',String(n > 0))
  $('listing-title').textContent = query ? 'Search results' : 'Restaurants near you'
  categories()
  const area = $('restaurants')
  if (!restaurants.length) {
    area.replaceChildren(empty('No restaurants found','Try another dish or change your search filters.',button('Reset search', resetSearch)))
    return
  }
  const byCuisine = new Map()
  for (const r of restaurants) {
    if (!byCuisine.has(r.cuisine)) byCuisine.set(r.cuisine, [])
    byCuisine.get(r.cuisine).push(r)
  }
  const ordered = []
  while (ordered.length < restaurants.length) {
    for (const group of byCuisine.values()) if (group.length) ordered.push(group.shift())
  }
  area.replaceChildren(...ordered.map(restaurantCard))
}

async function menu(restaurant) {
  const data = await call('get_menu',{restaurant_id:restaurant.id})
  state.menu = data
  show('menu', data.restaurant.name)
  const searchBox = input('dish','search','Find a dish on this menu')
  searchBox.setAttribute('aria-label','Find a dish')
  const query = $('query').value.trim().toLowerCase()
  if (query && data.items.some(d => d.name.toLowerCase().includes(query))) searchBox.value = query
  const list = el('div')
  const filter = state.filters
  let limitResults = filter.max_price_paise != null || filter.max_spice != null || filter.max_eta_min != null
  content.append(foodImage(restaurant, 'menu-hero'), el('p', 'muted', restaurant.cuisine + ' · ' + restaurant.rating.toFixed(1) + ' stars · ' + restaurant.city),
    searchBox, el('p','hint','Showing dishes that match your food preferences.'), list)
  if (limitResults) {
    const seeAll = button('Show all eligible dishes', () => {
      limitResults = false
      seeAll.remove()
      render()
    }, 'textlink')
    list.before(seeAll)
  }
  function render() {
    const q = searchBox.value.trim().toLowerCase()
    const rows = data.items.filter(d => {
      if (limitResults && (d.price_paise > filter.max_price_paise || d.spice_level > filter.max_spice || d.eta_min > filter.max_eta_min)) return false
      return d.name.toLowerCase().includes(q) || d.id.toLowerCase() === q
    })
    list.replaceChildren(...rows.map(d => {
      const facts = el('div', '', el('h3', '', el('span','tag '+d.veg_type), d.name),
        el('p','', label(d.veg_type) + ' · Spice ' + d.spice_level + '/5 · ' + d.eta_min + ' min · ' + d.id),
        el('p','',d.allergens.length ? 'Contains ' + d.allergens.map(label).join(', ') : 'No listed allergens'),
        el('b','',price(d.price_paise)))
      return el('div','dish',facts,stepper(d.id,d.name,restaurant.id))
    }))
    if (!rows.length) list.append(el('p','hint','No eligible dishes match.'))
    foot.replaceChildren()
    if (state.cart.items.length) foot.append(button('View cart · ' + price(state.cart.total_paise),cart))
  }
  state.menu.render = render
  searchBox.oninput = render
  render()
}

function saveCart(result) {
  state.cart = result.cart
  state.warnings = result.warnings ?? []
  $('count').textContent = state.cart.items.reduce((total,line) => total + line.quantity,0)
}

async function refreshCart() {
  saveCart(await call('view_cart'))
}

function stepper(id, name, restaurant) {
  const quantity = state.cart.items.find(line => line.dish_id === id)?.quantity ?? 0
  const update = async (amount, replace = false) => {
    if (state.cart.items.length && state.cart.restaurant_id !== restaurant && !replace) {
      show('replace','Switch restaurants?',el('p','', 'Adding ' + name + ' will replace your cart from ' + state.cart.restaurant_name + '.'))
      foot.append(button('Replace cart',() => update(amount,true)), button('Keep cart',cart,'secondary'))
      return
    }
    const args = {dish_id:id, restaurant_id:restaurant, quantity:amount, set_quantity:true, replace_cart:replace,
      expected_cart_version:state.cart.cart_version}
    try {
      saveCart(await call('add_to_cart',args))
    } catch (error) {
      await refreshCart()
      repaint()
      throw error
    }
    repaint()
  }
  function repaint() {
    if (state.screen === 'menu') state.menu.render()
    if (state.screen === 'cart' || state.screen === 'replace') showCart()
  }
  if (!quantity) return el('div','stepper',button('Add',() => update(1),''))
  const minus = button(icon('minus',true),() => update(quantity - 1),'')
  minus.setAttribute('aria-label','Decrease '+name)
  const plus = button(icon('plus',true),() => update(quantity + 1),'')
  plus.setAttribute('aria-label','Increase '+name)
  if (quantity === 20) plus.disabled = true
  return el('div','stepper',minus,String(quantity),plus)
}

function lines(order, editable = false) {
  const list = el('div')
  for (const item of order.items) {
    const facts = el('div','',el('h3','',item.name), el('p','',item.quantity + ' × ' + price(item.price_paise) + ' · ' + item.dish_id))
    if (item.allergens?.length) facts.append(el('p','','Contains ' + item.allergens.map(label).join(', ')))
    list.append(el('div','dish',facts,editable ? stepper(item.dish_id,item.name,order.restaurant_id) : el('b','',price(item.quantity * item.price_paise))))
  }
  list.append(el('div','total row spread','Total',el('span','',price(order.total_paise ?? order.pricing.total_paise))))
  return list
}

async function cart() {
  await refreshCart()
  showCart()
}

function showCart() {
  const basket = state.cart
  if (!basket.items.length) {
    show('cart','Your cart',empty('Your cart is empty','Pick a restaurant or ask Genie for a suggestion.',button('Explore restaurants',() => panel.close())))
    return
  }
  show('cart','Your cart',el('h3','',basket.restaurant_name),lines(basket,true))
  if (state.warnings.length) content.append(el('p','highlight warn',state.warnings.map(label).join(' · ') + '. Remove affected items before checkout.'))
  foot.append(button('Review order', async () => review(await call('preview_order'))))
}

function review(quote, extra = false) {
  const p = state.profile
  const value = price(quote.pricing.total_paise)
  show('review',extra ? 'Confirm high total' : 'Review order',el('h3','',quote.restaurant_name),
    el('p','muted',[p.address,p.city,quote.eta_min + ' min'].filter(Boolean).join(' · ')),lines(quote),
    el('p','hint','Demo checkout. No money will be charged.'))
  const high = quote.phase === 'awaiting_step_up'
  if (high) content.append(el('p','highlight warn', extra ? 'This order exceeds ₹2,000. Confirm the full total of ' + value + ' to proceed.' : 'Orders above ₹2,000 need an additional confirmation.'))
  const approve = async () => {
    if (high && !extra) return review(quote,true)
    const ready = high ? await call('preview_order',{prior_confirmation_id:quote.confirmation_id,acknowledge_high_value:true}) : quote
    if (ready.phase !== 'ready' || ready.pricing.total_paise !== quote.pricing.total_paise) throw new Error('Order changed. Review your cart again.')
    const order = await call('place_order',{confirmation_id:ready.confirmation_id,expected_total_paise:quote.pricing.total_paise})
    saveCart({cart:{items:[]}})
    orderDetail(order)
    await refreshCart()
  }
  foot.append(button((high ? extra ? 'Confirm and place · ' : 'Continue · ' : 'Place order · ') + value,approve),button('Back to cart',cart,'secondary'))
}

async function orders() {
  const {orders} = await request('orders')
  show('history','Your orders')
  if (!orders.length) {
    content.append(empty('No orders yet','Track your orders here once you check out.', button('Browse restaurants',() => panel.close())))
    return
  }
  for (const order of orders) {
    const row = button('',() => track(order.order_id),'order')
    row.append(el('span','row spread',order.restaurant_name,price(order.total_paise)),
      el('span','status',label(order.status)),el('small','',new Date(order.placed_at).toLocaleString('en-IN')))
    content.append(row)
  }
}

async function track(id) {
  const order = await call('track_order',{order_id:id})
  orderDetail(order)
}

function orderDetail(order) {
  const id = order.order_id
  const history = ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED']
  const timeline = el('ol','timeline')
  if (order.status !== 'CANCELLED') {
    for (const status of history) timeline.append(el('li',history.indexOf(status) <= history.indexOf(order.status) ? 'done' : '',label(status)))
  }
  show('tracking','Order ' + label(order.status).toLowerCase(),el('h3','',order.restaurant_name),
    el('p','muted',id), timeline, lines(order),el('p','muted','This is a simulated order.'))
  foot.append(button('Refresh status', () => track(id),'secondary'))
  if (order.cancellable) foot.append(button('Cancel order', () => {
    show('cancel','Cancel this order?', el('p','', order.restaurant_name + ' · ' + price(order.total_paise)),lines(order))
    foot.append(button('Keep order', () => track(id)),button('Confirm cancellation', async () => {
      orderDetail(await call('cancel_order',{order_id:id}))
    },'danger'))
  },'danger'))
}

const chatLog = $('chat-log')
function openChat(open) {
  $('notice').hidden = true
  $('genie').classList.toggle('open',open)
  $('chat-open').setAttribute('aria-expanded',String(open))
  if (open) $('prompt').focus()
  else $('chat-open').focus()
}
$('chat-open').onclick = () => openChat(true)
$('chat-close').onclick = () => openChat(false)
document.addEventListener('keydown',event => {
  if (event.key === 'Escape' && !panel.open && $('genie').classList.contains('open')) openChat(false)
})

async function send(message) {
  if (!message || !state.profile) return
  $('notice').hidden = true
  $('prompt').value = ''
  chatLog.querySelector('.intro')?.remove()
  chatLog.querySelector('.options')?.remove()
  $('ideas')?.remove()
  const pending = el('div','bubble','Checking…')
  const summary = el('summary')
  const steps = el('div')
  const trace = el('details','',summary,steps)
  trace.hidden = true
  trace.open = true
  const progress = []
  let answer = ''
  let options
  function showSteps(names, status) {
    trace.hidden = !names.length
    summary.textContent = status + ' · ' + names.length
    steps.textContent = names.join(' → ')
  }
  chatLog.append(el('div','bubble you',message),trace,pending)
  chatLog.scrollTop = chatLog.scrollHeight
  try {
    const result = await request('chat',{message},'POST',event => {
      if (event.type === 'step') {
        progress.push(event.name)
        showSteps(progress,'Working')
      } else if (event.type === 'delta') {
        answer += event.text
        pending.textContent = answer
      }
      chatLog.scrollTop = chatLog.scrollHeight
    })
    pending.textContent = result.reply
    showSteps(result.steps ?? result.tools ?? progress,'Tools and retrieval')
    if (result.options?.length) {
      options = el('div','options')
      for (const item of result.options) options.append(button(item,() => send(item),'suggestion'))
    }
  } catch (error) {
    showSteps(progress,'Stopped')
    pending.textContent = error.message
  } finally {
    await refreshCart()
    if (panel.open && state.screen === 'cart') showCart()
    if (panel.open && state.screen === 'menu') state.menu.render()
    if (options) chatLog.append(options)
    chatLog.scrollTop = chatLog.scrollHeight
  }
}

$('chat-form').onsubmit = event => {
  event.preventDefault()
  run(() => send($('prompt').value.trim()), event.currentTarget.querySelector('button'))
}
for (const [symbol, suggestion] of [['lightning','Something spicy under ₹300'],['leaf','A light vegetarian lunch'],['clock','Food within 30 minutes']]) {
  const b = button(suggestion,() => send(suggestion),'suggestion')
  b.prepend(icon(symbol))
  b.append(icon('next'))
  $('ideas').append(b)
}

let timer
function querySearch() {
  clearTimeout(timer)
  if (state.profile) search().catch(problem)
}
$('search').onsubmit = event => {
  event.preventDefault()
  querySearch()
}
$('query').oninput = () => {
  clearTimeout(timer)
  timer = setTimeout(querySearch,230)
}
async function start() {
  try {
    if (!state.token) {
      const {token} = await request('eval/token',{city:'Bengaluru',diet:'nonveg',allergens:[]})
      state.token = token
      sessionStorage.setItem('twiggy', token)
    }
    state.profile = (await request('profile')).profile
    profileLabels()
    await Promise.all([refreshCart(),search()])
    for (const [id,action] of Object.entries({account,location:delivery,cart,orders,filter:filters,preferences:account})) {
      $(id).onclick = () => run(action,$(id))
    }
  } catch (error) {
    $('restaurants').replaceChildren(empty('Unable to start Twiggy',error.message,
      button('Try again',() => location.reload())))
    $('account').onclick = () => auth(false)
  }
}
start()
