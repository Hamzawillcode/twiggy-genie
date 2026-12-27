import { allergens, AppError, type Profile } from './shared.ts'

type Coordinates = { lat: number; lng: number }

export type Restaurant = Coordinates & {
  id: string
  name: string
  city: string
  cuisine: string
  is_open: boolean
  rating: number
  open_hours: string
  price_band: number
}

export type Dish = {
  id: string
  restaurant_id: string
  name: string
  veg_type: 'veg' | 'egg' | 'nonveg'
  jain_friendly: boolean
  spice_level: number
  allergens: string[]
  price_paise: number
  prep_minutes: number
  rating: number
}

export type Product = Dish & { restaurant: Restaurant }
export type Selection = { dish_id: string; quantity: number }

const acceptedDiets: Record<Profile['diet'], Dish['veg_type'][]> = {
  jain: ['veg'],
  veg: ['veg'],
  eggetarian: ['veg', 'egg'],
  nonveg: ['veg', 'egg', 'nonveg'],
}

const reasons = {
  RESTAURANT_CLOSED: 'This restaurant is closed.',
  CROSS_CITY_DELIVERY: 'This restaurant is outside your delivery city.',
  DIET_VIOLATION: 'This dish conflicts with your dietary preferences.',
  ALLERGEN_METADATA_UNKNOWN: 'This dish has incomplete allergen data.',
  ALLERGEN_CONFLICT: 'This dish contains an allergen on your profile.',
  BUDGET_EXCEEDED: 'The order would exceed your budget.',
}
type Reason = keyof typeof reasons

export function distanceKm(from: Coordinates, to: Coordinates) {
  const radians = Math.PI / 180
  const dLat = (to.lat - from.lat) * radians
  const dLng = (to.lng - from.lng) * radians
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(from.lat * radians) * Math.cos(to.lat * radians) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)))
}

export function travelMinutes(from: Coordinates, to: Coordinates) {
  return Math.ceil(distanceKm(from, to) * 60 / 20)
}

function overBudget(profile: Profile, total: number) {
  return profile.budget !== null && total > Math.round(profile.budget * 100)
}

export function restrictions(profile: Profile, dish: Product): Reason[] {
  const blocked: Reason[] = []
  if (!dish.restaurant.is_open) blocked.push('RESTAURANT_CLOSED')
  if (dish.restaurant.city !== profile.city) blocked.push('CROSS_CITY_DELIVERY')
  if (!acceptedDiets[profile.diet]?.includes(dish.veg_type) ||
    (profile.diet === 'jain' && dish.jain_friendly !== true)) {
    blocked.push('DIET_VIOLATION')
  }
  if (!Array.isArray(dish.allergens) || dish.allergens.some(tag => !allergens.some(key => key === tag))) {
    blocked.push('ALLERGEN_METADATA_UNKNOWN')
  } else if (dish.allergens.some(tag => profile.allergens.includes(tag))) {
    blocked.push('ALLERGEN_CONFLICT')
  }
  if (overBudget(profile, dish.price_paise)) blocked.push('BUDGET_EXCEEDED')
  return blocked
}

export function quote(profile: Profile, lines: Selection[], products: Map<string, Product>, version: number) {
  const warnings = new Set<Reason>()
  let restaurant: Restaurant | undefined
  let total = 0
  let prep = 0
  const items = lines.map(({dish_id, quantity}) => {
    const dish = products.get(dish_id)
    if (!dish) throw new AppError('NOT_FOUND', 'Dish not found.', 404)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      throw new AppError('INVALID_QUANTITY', 'Choose between 1 and 20 servings per dish.')
    }
    if (restaurant && restaurant.id !== dish.restaurant_id) {
      throw new AppError('CROSS_RESTAURANT_CART', 'Your cart already contains food from another restaurant.', 409)
    }
    restaurant = dish.restaurant
    for (const reason of restrictions(profile, dish)) warnings.add(reason)
    total += quantity * dish.price_paise
    prep = Math.max(prep, dish.prep_minutes)
    const { name, price_paise, spice_level, allergens, veg_type, jain_friendly } = dish
    return { dish_id, name, quantity, price_paise, spice_level, allergens, veg_type, jain_friendly }
  })
  if (overBudget(profile, total)) warnings.add('BUDGET_EXCEEDED')
  const cart = {
    cart_version: version,
    restaurant_id: restaurant?.id ?? null,
    restaurant_name: restaurant?.name ?? null,
    items,
    subtotal_paise: total,
    total_paise: total,
    eta_min: restaurant ? prep + travelMinutes(restaurant, profile) : 0,
    requires_high_value_step_up: total > 200000,
  }
  return { cart, warnings: [...warnings] }
}

export type Cart = ReturnType<typeof quote>['cart']

export function enforcePolicy(quoteResult: ReturnType<typeof quote>) {
  const reason = quoteResult.warnings[0]
  if (reason) throw new AppError(reason, reasons[reason], 409)
  return quoteResult.cart
}

const timeline = [
  [0, 'PLACED'],
  [15, 'ACCEPTED'],
  [90, 'PREPARING'],
  [180, 'OUT_FOR_DELIVERY'],
  [300, 'DELIVERED'],
] as const

export function progress(placed: Date, cancelled: Date | null, now: Date) {
  const elapsed = ((cancelled ?? now).getTime() - placed.getTime()) / 1000
  const history: { status: string; at: string }[] = timeline
    .filter(([seconds]) => seconds <= Math.max(elapsed, 0))
    .map(([seconds, status]) => ({ status, at: new Date(placed.getTime() + seconds * 1000).toISOString() }))
  if (cancelled) history.push({ status: 'CANCELLED', at: cancelled.toISOString() })
  const status = history.at(-1)!.status
  return { status, timeline: history, cancellable: status === 'PLACED' || status === 'ACCEPTED' }
}
