import { z } from 'zod'
import { allergens, cities, diets, type Profile } from './shared.ts'
import { clean, parseFood, type Restrictions } from './intent.ts'
import type { classify } from './model.ts'

export const filters = z.strictObject({
  city:z.enum(cities),
  max_price:z.number().nonnegative().nullable(),
  max_eta_mins:z.number().int().nonnegative().nullable(),
  dietary:z.enum(diets),
  excluded_allergens:z.array(z.enum(allergens)),
  spice_level:z.enum(['mild','spicy','any']),
  cuisine:z.string().nullable(),
  semantic_query:z.string().max(1600)
})

export type Food = ReturnType<typeof parseFood>
export type Preferences = Pick<Food,'light'|'quick'|'filling'|'spicy'|'mild'|'topic'>
type Advice = Awaited<ReturnType<typeof classify>>

export function rewrite(text:string, prior:Preferences|undefined, advice:Advice) {
  const food = parseFood(text)
  const hasPriceBound = /\b(?:under|below|less than|within|up to|at most|max(?:imum)?|budget(?: of)?|upto|no more than)\s*(?:₹|rs\.?|inr)?\s*\d+/i.test(text)
  const hasEtaBound = /\b(?:under|below|within|in|by)\s*\d+\s*(?:mins?|minutes?)\b/i.test(text)
  const cheaper = /\b(?:cheaper|less expensive|more affordable|lower price)\b/.test(text) || (!hasPriceBound && !!prior && advice?.kind==='refine' && advice.preference==='cheaper')
  const alternatives = /^(?:suggest alternatives|anything else|other options|show more|more options|something else)(?: please)?\??$/.test(text)
  const constraintFollowUp = !!prior && (hasPriceBound || hasEtaBound) && !food.id && !food.restaurant && !food.topic && !food.light && !food.filling
  const refine = alternatives || cheaper || constraintFollowUp || (!!prior && advice?.kind==='refine' && !food.id && !food.restaurant && !food.light && !food.filling) || /^(?:make (?:it|that) (?:lighter|quicker|faster|spicier|milder)|faster|less spicy|milder|spicier)$/.test(text)
  if (refine) {
    const lighter = /\blighter\b/.test(text)
    const hotter = food.spicy || /\bspicier\b/.test(text)
    const milder = food.mild || /\bmilder\b/.test(text)
    if (prior) Object.assign(food,prior)
    food.buy=false
    food.topic = alternatives ? '' : prior?.topic ?? ''
    if (lighter) {food.light=true; food.filling=false}
    if (hotter || milder) {food.spicy=hotter; food.mild=milder}
    if (/\b(?:faster|quicker)\b/.test(text)) food.quick=true
  }
  if (advice && !food.id && !food.restaurant && ['discovery','refine'].includes(advice.kind)) {
    if (!food.light && !food.filling && (advice.preference==='light' || advice.preference==='filling')) food[advice.preference]=true
    if (advice.preference==='quick') food.quick=true
    if (!refine && advice.topic && food.topic && clean(advice.topic)!==food.topic) {
      food.topic=clean(advice.topic)
      food.buy=false
    }
  }
  const {light,quick,filling,spicy,mild,topic} = food
  return {food,cheaper,refine,constraintFollowUp,preferences:{light,quick,filling,spicy,mild,topic}}
}

export function extract(profile:Profile, limits:Restrictions, food:Food, cap:number) {
  const cuisine = /^(?:south indian|north indian|chinese|street food|healthy)$/.test(food.topic)
  return filters.parse({
    city:profile.city, max_price:Number.isFinite(cap)?cap/100:null,
    max_eta_mins:limits.maxMinutes??null, dietary:limits.diet, excluded_allergens:limits.allergens,
    spice_level:food.spicy?'spicy':food.mild?'mild':'any', cuisine:cuisine?food.topic:null,
    semantic_query:[food.topic, food.spicy && 'spicy', food.mild && 'mild', food.light && 'light meal',
      food.quick && 'quick', food.filling && 'hearty filling meal'].filter(Boolean).join(' ')
  })
}
