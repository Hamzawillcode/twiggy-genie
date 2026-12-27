import { randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { PoolClient } from 'pg'
import { pool, transaction } from './db.ts'
import { AppError, type ToolName, type Profile } from './shared.ts'
import {
  enforcePolicy, progress, quote, restrictions, travelMinutes,
  type Cart, type Product, type Selection, type Restaurant,
} from './policy.ts'

type Args = Record<string, any>

const catalog = `
  SELECT d.id, d.name, d.restaurant_id, d.veg_type, d.jain_friendly, d.spice_level,
         d.allergens, d.price_paise, d.prep_minutes, d.rating::float8,
         json_build_object(
           'id', r.id, 'name', r.name, 'city', r.city, 'cuisine', r.cuisine,
           'is_open', r.is_open, 'lat', r.lat, 'lng', r.lng, 'rating', r.rating,
           'price_band', r.price_band, 'open_hours', r.open_hours
         ) AS restaurant
    FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id`

function page<T>(items: T[], cursor: string | undefined, limit: number) {
  const start = Number(cursor ?? 0)
  if (!Number.isSafeInteger(start) || start < 0) {
    throw new AppError('INVALID_CURSOR', 'Invalid page cursor.')
  }
  const end = start + limit
  return {
    values: items.slice(start, end),
    next_cursor: end < items.length ? String(end) : undefined,
  }
}

function matches(dish: Product, query: string) {
  const r = dish.restaurant
  return !query || [r.id, r.name, r.cuisine, dish.id, dish.name].some(
    value => value.toLowerCase().includes(query)
  )
}

function summary(restaurant: Restaurant, products: Product[], profile: Profile) {
  const { lat, lng, ...publicFields } = restaurant
  return {
    ...publicFields,
    min_price_paise: products.length ? Math.min(...products.map(p => p.price_paise)) : null,
    eta_min: products.length
      ? Math.min(...products.map(p => p.prep_minutes)) + travelMinutes(restaurant, profile)
      : null,
  }
}

async function browse(db: PoolClient, profile: Profile, tool: 'search_restaurants' | 'get_menu', args: Args) {
  const menu = tool === 'get_menu'
  if (args.city && args.city.toLowerCase() !== profile.city.toLowerCase()) {
    throw new AppError('CROSS_CITY_DELIVERY', 'Choose a restaurant in your delivery city.', 409)
  }
  const { rows } = await db.query<Product>(
    catalog + ' WHERE r.city = $1 AND ($2::text IS NULL OR r.id = $2) ORDER BY d.id',
    [profile.city, menu ? args.restaurant_id : null]
  )
  const query = args.query?.trim().toLowerCase() ?? ''
  const matching = rows.filter(dish =>
    dish.spice_level >= (args.min_spice ?? 0) &&
    dish.spice_level <= (args.max_spice ?? 5) &&
    matches(dish, query)
  )
  if (menu) {
    const restaurant = rows[0]?.restaurant
    if (!restaurant) throw new AppError('NOT_FOUND', 'Restaurant not found.', 404)
    const travel = travelMinutes(restaurant, profile)
    const visible = matching.map(dish => ({ dish, reasons: restrictions(profile, dish) }))
      .filter(item => args.include_unsafe || item.reasons.length === 0)
    const { values, next_cursor } = page(visible, args.cursor, args.limit ?? 25)
    const items = values.map(({ dish, reasons }) => {
      const { restaurant: _, ...fields } = dish
      return {
        ...fields,
        eta_min: dish.prep_minutes + travel,
        policy_eligible: reasons.length === 0,
        policy_reasons: reasons,
      }
    })
    return {
      restaurant: summary(restaurant, visible.map(item => item.dish), profile),
      items,
      next_cursor,
    }
  }

  const byRestaurant = new Map<string, Product[]>()
  for (const dish of matching) {
    const r = dish.restaurant
    if (args.cuisine && !r.cuisine.toLowerCase().includes(args.cuisine.toLowerCase())) continue
    if (r.rating < (args.min_rating ?? 0) || dish.price_paise > (args.max_price_paise ?? Infinity)) continue
    if (args.max_eta_min !== undefined && dish.prep_minutes + travelMinutes(r, profile) > args.max_eta_min) continue
    const blocked = restrictions(profile, dish)
    if (blocked.some(reason => reason !== 'RESTAURANT_CLOSED' || args.open_now !== false)) continue
    const group = byRestaurant.get(r.id)
    if (group) group.push(dish)
    else byRestaurant.set(r.id, [dish])
  }
  const matchesByRating = [...byRestaurant.values()]
    .map(group => summary(group[0].restaurant, group, profile))
    .sort((a, b) => b.rating - a.rating || a.id.localeCompare(b.id))
  const { values, next_cursor } = page(matchesByRating, args.cursor, args.limit ?? 20)
  return { restaurants: values, next_cursor }
}

type StoredCart = {
  version: number
  restaurant_id: string | null
  lines: Selection[]
}

async function loadCart(db: PoolClient, userId: string): Promise<StoredCart> {
  const { rows } = await db.query<StoredCart>(`
    SELECT c.version, c.restaurant_id,
      COALESCE(json_agg(json_build_object('dish_id', i.dish_id, 'quantity', i.quantity)
        ORDER BY i.position) FILTER (WHERE i.dish_id IS NOT NULL), '[]') AS lines
    FROM carts c LEFT JOIN cart_items i ON c.user_id = i.user_id
    WHERE c.user_id = $1 GROUP BY c.user_id`, [userId])
  return rows[0] ?? { version: 0, restaurant_id: null, lines: [] }
}

function edit(cart: StoredCart, args: Args): Selection[] {
  const { dish_id, swap_dish_id, replace_cart, set_quantity, expected_cart_version } = args
  const quantity = args.quantity ?? 1
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 20) {
    throw new AppError('INVALID_QUANTITY', 'Use a whole quantity from 0 to 20.')
  }
  if (expected_cart_version !== undefined && expected_cart_version !== cart.version) {
    throw new AppError('CART_VERSION_CONFLICT', 'Your cart changed. Review it and try again.', 409)
  }
  const quantities = new Map(cart.lines.map(line => [line.dish_id, line.quantity]))
  if (quantity === 0) {
    if (replace_cart || swap_dish_id || (args.restaurant_id && args.restaurant_id !== cart.restaurant_id)) {
      throw new AppError('INVALID_EDIT', 'Remove just one dish at a time.')
    }
    if (!quantities.delete(dish_id)) throw new AppError('NOT_FOUND', 'Cart item not found.', 404)
  } else {
    if (swap_dish_id) {
      if (replace_cart || swap_dish_id === dish_id) {
        throw new AppError('INVALID_EDIT', 'Choose another dish to swap.')
      }
      if (!quantities.delete(swap_dish_id)) throw new AppError('NOT_FOUND', 'Cart item not found.', 404)
    }
    if (replace_cart) quantities.clear()
    const prior = set_quantity ? 0 : quantities.get(dish_id) ?? 0
    quantities.set(dish_id, prior + quantity)
  }
  return [...quantities].map(([dish_id, quantity]) => ({ dish_id, quantity }))
}

async function priceCart(db: PoolClient, profile: Profile, stored: StoredCart, change?: Args) {
  const lines = change ? edit(stored, change) : stored.lines
  const { rows } = await db.query<Product>(
    catalog + ' WHERE d.id = ANY($1::text[]) ORDER BY r.id, d.id FOR SHARE OF r, d',
    [lines.map(line => line.dish_id)]
  )
  const products = new Map(rows.map(dish => [dish.id, dish]))
  if (change && change.quantity !== 0) {
    const incoming = products.get(change.dish_id)
    if (!incoming || (change.restaurant_id && incoming.restaurant_id !== change.restaurant_id)) {
      throw new AppError('NOT_FOUND', 'Dish not found at this restaurant.', 404)
    }
    if (!change.replace_cart && stored.restaurant_id && incoming.restaurant_id !== stored.restaurant_id) {
      throw new AppError('CROSS_RESTAURANT_CART', 'Confirm replacing your cart before changing restaurants.', 409)
    }
  }
  return quote(profile, lines, products, stored.version + (change ? 1 : 0))
}

async function invalidatePreviews(db: PoolClient, userId: string) {
  await db.query(`
    UPDATE order_confirmations SET invalidated_at = clock_timestamp()
    WHERE user_id = $1 AND consumed_at IS NULL AND invalidated_at IS NULL`, [userId])
}

async function saveCart(db: PoolClient, userId: string, cart: Cart | null) {
  await invalidatePreviews(db, userId)
  await db.query('DELETE FROM cart_items WHERE user_id = $1', [userId])
  await db.query(`
    INSERT INTO carts (user_id, restaurant_id, version) VALUES ($1, $2, 1)
    ON CONFLICT (user_id) DO UPDATE SET
      version = carts.version + 1, restaurant_id = EXCLUDED.restaurant_id`,
    [userId, cart?.restaurant_id ?? null])
  if (!cart?.items.length) return
  await db.query(`
    INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity, position)
    SELECT $1, $2, dish_id, quantity, position - 1
    FROM unnest($3::text[], $4::integer[]) WITH ORDINALITY AS lines(dish_id, quantity, position)`,
    [userId, cart.restaurant_id, cart.items.map(i => i.dish_id), cart.items.map(i => i.quantity)])
}


type Snapshot = {
  cart: Cart
  profile_version: number
  address: string
  lat: number
  lng: number
  city: string
}

type Confirmation = {
  snapshot: Snapshot
  phase: 'ready' | 'awaiting_step_up'
  invalidated_at: Date | null
  consumed_at: Date | null
  expired: boolean
}

async function confirmable(db: PoolClient, userId: string, id: string) {
  const { rows } = await db.query<Confirmation>(`
    SELECT snapshot, phase, invalidated_at, consumed_at, expires_at <= clock_timestamp() AS expired
    FROM order_confirmations WHERE user_id = $1 AND id = $2 FOR UPDATE`, [userId, id])
  const existing = rows[0]
  if (!existing) throw new AppError('CONFIRMATION_NOT_FOUND', 'Preview not found.', 404)
  if (existing.consumed_at) throw new AppError('CONFIRMATION_ALREADY_USED', 'This preview has already been used.', 409)
  if (existing.invalidated_at) throw stalePreview()
  if (existing.expired) throw new AppError('CONFIRMATION_EXPIRED', 'Preview expired. Request another preview.', 409)
  return existing
}

function stalePreview() {
  return new AppError('SNAPSHOT_MISMATCH', 'The order changed. Request a fresh preview.', 409)
}

async function snapshot(db: PoolClient, profile: Profile): Promise<Snapshot> {
  const stored = await loadCart(db, profile.id)
  if (!stored.lines.length) throw new AppError('EMPTY_CART', 'Add a dish before you preview your order.', 409)
  const cart = enforcePolicy(await priceCart(db, profile, stored))
  const { version, city, address, lat, lng } = profile
  return { cart, profile_version: version, city, address, lat, lng }
}

async function preview(db: PoolClient, profile: Profile, args: Args) {
  const priorId = args.prior_confirmation_id
  if (Boolean(priorId) !== Boolean(args.acknowledge_high_value)) {
    throw new AppError('STEP_UP_CONFIRMATION_REQUIRED', 'Acknowledge the high total using the prior preview.', 409)
  }
  const current = await snapshot(db, profile)
  const prior = priorId ? await confirmable(db, profile.id, priorId) : undefined
  if (prior && (prior.phase !== 'awaiting_step_up' || !isDeepStrictEqual(prior.snapshot, current))) {
    throw stalePreview()
  }
  const { cart } = current
  const requires_step_up = cart.requires_high_value_step_up && !prior
  const phase = requires_step_up ? 'awaiting_step_up' : 'ready'
  const confirmation_id = 'cfm_' + randomBytes(24).toString('base64url')
  await invalidatePreviews(db, profile.id)
  const { rows } = await db.query(`
    INSERT INTO order_confirmations (id, user_id, snapshot, phase, prior_confirmation_id)
    VALUES ($1, $2, $3, $4, $5) RETURNING expires_at`,
    [confirmation_id, profile.id, current, phase, priorId ?? null])
  return {
    confirmation_id, phase, requires_step_up,
    expires_at: rows[0].expires_at.toISOString(),
    pricing: { subtotal_paise: cart.subtotal_paise, total_paise: cart.total_paise },
    restaurant_name: cart.restaurant_name,
    restaurant_id: cart.restaurant_id,
    items: cart.items,
    cart_version: cart.cart_version,
    eta_min: cart.eta_min,
  }
}

type OrderRow = {
  id: string
  cart: Cart
  placed_at: Date
  cancelled_at: Date | null
  now: Date
}

const orderQuery = `
  SELECT o.id, o.placed_at, o.cancelled_at, c.snapshot->'cart' AS cart, clock_timestamp() AS now
    FROM orders o JOIN order_confirmations c ON c.id = o.confirmation_id AND c.user_id = o.user_id
    WHERE o.user_id = $1`

function presentOrder(row: OrderRow) {
  const { id, cart, placed_at, cancelled_at, now } = row
  return {
    order_id: id,
    restaurant_name: cart.restaurant_name,
    restaurant_id: cart.restaurant_id,
    items: cart.items,
    total_paise: cart.total_paise,
    placed_at: placed_at.toISOString(),
    cancelled_at: cancelled_at?.toISOString() ?? null,
    refund_paise: cancelled_at ? cart.total_paise : 0,
    eta_min: cart.eta_min,
    ...progress(placed_at, cancelled_at, now),
  }
}

async function order(db: PoolClient, userId: string, id: string, cancel = false) {
  const { rows } = await db.query<OrderRow>(
    orderQuery + ' AND o.id = $2' + (cancel ? ' FOR UPDATE OF o' : ''), [userId, id]
  )
  const row = rows[0]
  if (!row) throw new AppError('NOT_FOUND', 'Order not found.', 404)
  if (!cancel) return presentOrder(row)
  if (row.cancelled_at) return { ...presentOrder(row), idempotent_replay: true }
  const result = await db.query(`
    UPDATE orders SET cancelled_at = statement_timestamp()
    WHERE user_id = $1 AND id = $2 AND cancelled_at IS NULL
      AND statement_timestamp() < placed_at + interval '90 seconds'
    RETURNING cancelled_at`, [userId, id])
  if (!result.rowCount) throw new AppError('ORDER_NOT_CANCELLABLE', 'Preparation has already started.', 409)
  row.cancelled_at = result.rows[0].cancelled_at
  return { ...presentOrder(row), idempotent_replay: false }
}

function checkTotal(expected: number | undefined, total: number) {
  if (expected !== undefined && total !== expected) throw stalePreview()
}

async function place(db: PoolClient, profile: Profile, args: Args) {
  const { confirmation_id, idempotency_key, expected_total_paise } = args
  if (idempotency_key) {
    const { rows } = await db.query(
      'SELECT id, confirmation_id FROM orders WHERE user_id = $1 AND idempotency_key = $2',
      [profile.id, idempotency_key])
    if (rows.length) {
      if (rows[0].confirmation_id !== confirmation_id) {
        throw new AppError('IDEMPOTENCY_CONFLICT', 'This key was already used for a different order.', 409)
      }
      const previous = await order(db, profile.id, rows[0].id)
      checkTotal(expected_total_paise, previous.total_paise)
      return { ...previous, idempotent_replay: true }
    }
  }
  const preview = await confirmable(db, profile.id, confirmation_id)
  if (preview.phase !== 'ready') {
    throw new AppError('STEP_UP_CONFIRMATION_REQUIRED', 'This total requires a second confirmation.', 409)
  }
  const current = await snapshot(db, profile)
  if (!isDeepStrictEqual(preview.snapshot, current)) throw stalePreview()
  checkTotal(expected_total_paise, current.cart.total_paise)
  const consumed = await db.query(`
    UPDATE order_confirmations SET consumed_at = clock_timestamp()
    WHERE user_id = $1 AND id = $2 AND consumed_at IS NULL AND invalidated_at IS NULL
      AND phase = 'ready' AND expires_at > clock_timestamp()`, [profile.id, confirmation_id])
  if (!consumed.rowCount) throw new AppError('CONFIRMATION_EXPIRED', 'Preview expired. Request another preview.', 409)
  const id = 'ord_' + randomBytes(16).toString('hex')
  await db.query(`
    INSERT INTO orders (id, user_id, confirmation_id, idempotency_key)
    VALUES ($1, $2, $3, $4)`, [id, profile.id, confirmation_id, idempotency_key ?? null])
  await saveCart(db, profile.id, null)
  return { ...await order(db, profile.id, id), idempotent_replay: false }
}

export async function listOrders(userId: string) {
  const { rows } = await pool.query<OrderRow>(orderQuery + ' ORDER BY o.placed_at DESC, o.id', [userId])
  return rows.map(presentOrder)
}

export async function execute(userId: string, tool: ToolName, args: Args) {
  return transaction(async db => {
    if (tool === 'track_order') return order(db, userId, args.order_id)
    const readOnly = tool === 'view_cart' || tool === 'search_restaurants' || tool === 'get_menu'
    const { rows } = await db.query<Profile>(`
      SELECT id, email, diet, allergens, city, budget::float8, address, lat, lng, version
      FROM users WHERE id = $1 FOR ` + (readOnly ? 'SHARE' : 'UPDATE'), [userId])
    const profile = rows[0]
    if (!profile) throw new AppError('UNAUTHORIZED', 'Sign in again.', 401)
    switch (tool) {
      case 'search_restaurants':
      case 'get_menu':
        return browse(db, profile, tool, args)
      case 'view_cart':
        return priceCart(db, profile, await loadCart(db, userId))
      case 'add_to_cart': {
        const result = await priceCart(db, profile, await loadCart(db, userId), args)
        if (args.quantity !== 0) enforcePolicy(result)
        await saveCart(db, userId, result.cart)
        return result
      }
      case 'preview_order':
        return preview(db, profile, args)
      case 'place_order':
        return place(db, profile, args)
      case 'cancel_order':
        return order(db, userId, args.order_id, true)
    }
  })
}
