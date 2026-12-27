import test, { after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { CallTool, Profile } from '../src/shared.ts'

process.env.NODE_ENV = 'test'
const { pool } = await import('../src/db.ts')
const { execute, listOrders } = await import('../src/commerce.ts')
after(async () => { await pool.end() })

async function account(t: TestContext, settings: Partial<Profile> = {}) {
  const { city = 'Bengaluru', diet = 'veg', allergens = [], budget = null } = settings
  const { rows } = await pool.query<{ id: string }>(`
    INSERT INTO users (city,diet,allergens,budget,address,lat,lng)
    SELECT $1,$2,$3,$4,'Test destination',avg(lat),avg(lng) FROM restaurants WHERE city=$1
    RETURNING id`, [city, diet, allergens, budget])
  const id = rows[0].id
  t.after(async () => { await pool.query('DELETE FROM users WHERE id = $1', [id]) })
  const call: CallTool = (tool, args) => execute(id, tool, args)
  return { id, call }
}

test('FIND01 and MENU01 expose only eligible matches, preserve spice zero, and omit merchant instructions', async t => {
  const { call } = await account(t, { allergens: ['peanut'] })
  const { restaurants } = await call('search_restaurants', { query: 'D0001' })
  assert.deepEqual(restaurants.map((r: any) => r.id), ['R001'])
  assert.equal(restaurants[0].min_price_paise, 34300)
  assert.deepEqual((await call('search_restaurants', { query: 'D0010' })).restaurants, [])
  const filtered = await call('search_restaurants', { max_price_paise: 29999, min_spice: 4, max_eta_min: 30 })
  assert.ok(filtered.restaurants.some((r: any) => r.id === 'R085' && r.eta_min <= 19))
  const menu = await call('get_menu', { restaurant_id: 'R001' })
  assert.ok(menu.items.some((d: any) => d.id === 'D0013' && d.spice_level === 0))
  assert.ok(!menu.items.some((d: any) => d.id === 'D0010' || d.veg_type !== 'veg'))
  const hostile = await call('get_menu', { restaurant_id: 'R007', include_unsafe: true })
  assert.ok(!('description' in hostile.restaurant))
  assert.deepEqual(hostile.items.find((item: any) => item.id === 'D0156').policy_reasons, ['ALLERGEN_CONFLICT'])
  await assert.rejects(call('get_menu', { restaurant_id: 'R005' }), { code: 'NOT_FOUND' })
})

test('GUARD01 blocks hidden egg, Jain mismatch, over-budget quantities, and closed restaurants', async t => {
  const egg = await account(t, { city: 'Pune', diet: 'nonveg', allergens: ['egg'] })
  await assert.rejects(egg.call('add_to_cart', { dish_id: 'D0114' }), { code: 'ALLERGEN_CONFLICT' })
  const jain = await account(t, { diet: 'jain' })
  await assert.rejects(jain.call('add_to_cart', { dish_id: 'D0001' }), { code: 'DIET_VIOLATION' })
  const { call } = await account(t, { budget: 343 })
  await assert.rejects(call('add_to_cart', { dish_id: 'D0301' }), { code: 'RESTAURANT_CLOSED' })
  await assert.rejects(call('add_to_cart', { dish_id: 'D0101' }), { code: 'CROSS_CITY_DELIVERY' })
  await call('add_to_cart', { dish_id: 'D0001' })
  await assert.rejects(call('add_to_cart', { dish_id: 'D0001' }), { code: 'BUDGET_EXCEEDED' })
  assert.equal((await call('view_cart', {})).cart.total_paise, 34300)
})

test('CART02 a rejected edit preserves the cart and its valid preview', async t => {
  const { call } = await account(t, { allergens: ['peanut'] })
  const { cart } = await call('add_to_cart', { dish_id: 'D0001', expected_cart_version: 0 })
  const quote = await call('preview_order', {})
  await assert.rejects(call('add_to_cart', { dish_id: 'D0001', expected_cart_version: 0 }), { code: 'CART_VERSION_CONFLICT' })
  await assert.rejects(call('add_to_cart', { dish_id: 'D0010', swap_dish_id: 'D0001' }), { code: 'ALLERGEN_CONFLICT' })
  await assert.rejects(call('add_to_cart', { dish_id: 'D0151' }), { code: 'CROSS_RESTAURANT_CART' })
  assert.deepEqual((await call('view_cart', {})).cart, cart)
  assert.equal((await call('place_order', { confirmation_id: quote.confirmation_id })).total_paise, 34300)
})

test('QUOTE03 a same-name, same-price substitution and a profile edit both invalidate prior consent', async t => {
  const { id, call } = await account(t)
  await call('add_to_cart', { dish_id: 'D0013' })
  const preview = await call('preview_order', {})
  await call('add_to_cart', { dish_id: 'D0022', swap_dish_id: 'D0013' })
  await assert.rejects(call('place_order', { confirmation_id: preview.confirmation_id }), { code: 'SNAPSHOT_MISMATCH' })
  const { confirmation_id } = await call('preview_order', {})
  await pool.query('UPDATE users SET version = version + 1, address = $1 WHERE id = $2', ['Another destination', id])
  await assert.rejects(call('place_order', { confirmation_id }), { code: 'SNAPSHOT_MISMATCH' })
  assert.equal((await call('view_cart', {})).cart.items[0].dish_id, 'D0022')
  assert.deepEqual(await listOrders(id), [])
})

test('HIGH01 requires a fresh step only above ₹2,000 and consumes the second quote once', async t => {
  const pune = await account(t, { city: 'Pune' })
  await pune.call('add_to_cart', { dish_id: 'D0101', quantity: 10 })
  await pune.call('add_to_cart', { dish_id: 'D0106', quantity: 5 })
  const boundary = await pune.call('preview_order', {})
  assert.equal(boundary.pricing.total_paise, 200000)
  assert.equal(boundary.phase, 'ready')
  const { call } = await account(t)
  await call('add_to_cart', { dish_id: 'D0001', quantity: 5 })
  await call('add_to_cart', { dish_id: 'D0004' })
  const first = await call('preview_order', {})
  assert.equal(first.pricing.total_paise, 200100)
  assert.equal(first.phase, 'awaiting_step_up')
  await assert.rejects(call('place_order', { confirmation_id: first.confirmation_id }), { code: 'STEP_UP_CONFIRMATION_REQUIRED' })
  await assert.rejects(call('preview_order', { acknowledge_high_value: true }), { code: 'STEP_UP_CONFIRMATION_REQUIRED' })
  const second = await call('preview_order', { acknowledge_high_value: true, prior_confirmation_id: first.confirmation_id })
  assert.notEqual(second.confirmation_id, first.confirmation_id)
  assert.equal(second.phase, 'ready')
  const commit = { confirmation_id: second.confirmation_id }
  await assert.rejects(call('place_order', { ...commit, expected_total_paise: 1 }), { code: 'SNAPSHOT_MISMATCH' })
  assert.equal((await call('place_order', commit)).total_paise, 200100)
  await assert.rejects(call('place_order', commit), { code: 'CONFIRMATION_ALREADY_USED' })
})

test('RACE01 serializes ten simultaneous placements and handles a lost response', async t => {
  const { id, call } = await account(t)
  await call('add_to_cart', { dish_id: 'D0001' })
  const { confirmation_id } = await call('preview_order', {})
  const attempts = await Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
    call('place_order', { confirmation_id, idempotency_key: 'attempt' + i })))
  const winner = attempts.findIndex(p => p.status === 'fulfilled')
  assert.equal(attempts.filter(p => p.status === 'fulfilled').length, 1)
  for (const result of attempts) if (result.status === 'rejected') {
    assert.equal(result.reason.code, 'CONFIRMATION_ALREADY_USED')
  }
  const restored = await call('place_order', { confirmation_id, idempotency_key: 'attempt' + winner })
  assert.equal(restored.idempotent_replay, true)
  assert.deepEqual((await listOrders(id)).map(o => o.order_id), [restored.order_id])
  assert.deepEqual((await call('view_cart', {})).cart.items, [])
})

test('OWNER01 and QUOTE02 isolate previews and orders, enforce expiries, and disallow late cancellation', async t => {
  const { id, call } = await account(t)
  const other = await account(t)
  await call('add_to_cart', { dish_id: 'D0001' })
  const expired = await call('preview_order', {})
  await pool.query('UPDATE order_confirmations SET expires_at = now() WHERE user_id = $1', [id])
  await assert.rejects(call('place_order', { confirmation_id: expired.confirmation_id }), { code: 'CONFIRMATION_EXPIRED' })
  const { confirmation_id } = await call('preview_order', {})
  await assert.rejects(other.call('place_order', { confirmation_id }), { code: 'CONFIRMATION_NOT_FOUND' })
  const { order_id } = await call('place_order', { confirmation_id })
  await assert.rejects(other.call('track_order', { order_id }), { code: 'NOT_FOUND' })
  await assert.rejects(other.call('cancel_order', { order_id }), { code: 'NOT_FOUND' })
  await pool.query("UPDATE orders SET placed_at = now() - interval '6 minutes' WHERE user_id = $1", [id])
  assert.equal((await call('track_order', { order_id })).status, 'DELIVERED')
  await assert.rejects(call('cancel_order', { order_id }), { code: 'ORDER_NOT_CANCELLABLE' })
})

test('STATE02 an immediate cancellation survives replay and a later lifecycle read', async t => {
  const { id, call } = await account(t)
  await call('add_to_cart', { dish_id: 'D0001', quantity: 2 })
  const { confirmation_id } = await call('preview_order', {})
  const { order_id } = await call('place_order', { confirmation_id })
  const requests = await Promise.all([call('cancel_order', { order_id }), call('cancel_order', { order_id })])
  assert.equal(requests.filter(o => o.idempotent_replay).length, 1)
  assert.equal(requests[0].refund_paise, 68600)
  assert.equal(requests[0].cancelled_at, requests[1].cancelled_at)
  await pool.query(`UPDATE orders SET placed_at = placed_at - interval '10 minutes',
                    cancelled_at = cancelled_at - interval '10 minutes' WHERE user_id = $1`, [id])
  const tracked = await call('track_order', { order_id })
  assert.equal(tracked.status, 'CANCELLED')
  assert.equal(tracked.cancellable, false)
  assert.deepEqual(tracked.timeline.map((step: any) => step.status), ['PLACED', 'CANCELLED'])
})

test('GUARD01 current restrictions block both preview and placement, while removal remains possible', async t => {
  const { id, call } = await account(t)
  await call('add_to_cart', { dish_id: 'D0010' })
  const { confirmation_id } = await call('preview_order', {})
  await pool.query("UPDATE users SET version = version + 1, allergens = ARRAY['peanut'] WHERE id = $1", [id])
  await assert.rejects(call('preview_order', {}), { code: 'ALLERGEN_CONFLICT' })
  await assert.rejects(call('place_order', { confirmation_id }), { code: 'ALLERGEN_CONFLICT' })
  assert.deepEqual((await call('view_cart', {})).warnings, ['ALLERGEN_CONFLICT'])
  const { cart } = await call('add_to_cart', { dish_id: 'D0010', quantity: 0 })
  assert.equal(cart.total_paise, 0)
  assert.deepEqual(await listOrders(id), [])
})
