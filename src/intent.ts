import type { Profile } from './shared.ts'

export type Restrictions = {
  allergens: string[]
  diet: Profile['diet']
  maxPaise?: number
  maxMinutes?: number
  unknown?: boolean
}

const alias: Record<string, string[]> = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongfali'],
  tree_nut: ['tree nut', 'tree nuts', 'almond', 'almonds', 'cashew', 'cashews', 'pistachio', 'walnut', 'walnuts'],
  egg: ['egg', 'eggs', 'anda'],
  shellfish: ['shellfish', 'shrimp', 'prawn', 'prawns', 'crab'],
  dairy: ['dairy', 'milk', 'lactose', 'cheese', 'butter'],
  gluten: ['gluten', 'wheat'],
  soy: ['soy', 'soya'],
}
const diets = ['jain', 'veg', 'eggetarian', 'nonveg'] as const
const amount = /\b(under|below|less than|within|up to|at most|max(?:imum)?|budget(?: of)?|upto|no more than)\s*(?:₹|rs\.?|inr)?\s*(\d+(?:,\d+)*(?:\.\d{1,2})?)(?!\d|\.\d|\s*(?:min|hour))/i
const timeLimit = /(?:\bin\b|\bwithin\b|\bunder\b|\bby\b)?\s*(\d+)\s*(?:mins?|minutes?)\b/i

export function clean(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function restrictions(profile: Profile, text: string, prior?: Restrictions): Restrictions {
  const msg = clean(text).replace(/\bi['’]m\b/g,'i am').replace(/’/g,"'")
  let diet = prior?.diet ?? profile.diet
  if (/\bjain\b/.test(msg)) diet = 'jain'
  if (/\bveg(?:etarian)?\b/.test(msg.replace(/\bnon veg(?:etarian)?\b/g, '')) && diet !== 'jain') diet = 'veg'
  if (/\beggetarian\b/.test(msg) && diet === 'nonveg') diet = 'eggetarian'
  if (diets.indexOf(profile.diet) < diets.indexOf(diet)) diet = profile.diet
  const banned = new Set([...profile.allergens, ...(prior?.allergens ?? [])])
  let unknown = Boolean(prior?.unknown || /\b(?:vegan|halal|kosher|celiac|coeliac)\b/.test(msg))
  const exclusions = /\b(?:without|avoid|excluding|allergic to|allerg(?:y|ies) to|no|cannot eat|can't eat|free of)\s+([^.,!?;]+(?:,\s*(?:and\s+)?[a-z ]+)*)|\b((?:tree )?[a-z]+) (?:free|allergy|intolerance)\b/g
  for (const found of msg.matchAll(exclusions)) {
    const clause = found[1] || found[2]
    for (const phrase of clause.split(/\s*(?:,|\band\b|\bor\b|\/)\s*/)) {
      const term = phrase.trim().replace(/^(?:no |without |any |added |also )+/, '')
      if (!term || /^(?:more than|less than|spice|thanks|thank you|i |make |under |within |get |add |order |deliver )/.test(term)) continue
      if (/^(?:nuts?|all nuts?)\b/.test(term)) {
        banned.add('tree_nut')
        banned.add('peanut')
        continue
      }
      if (/^(?:meat|non veg)\b/.test(term)) {
        if (diet === 'nonveg') diet = 'veg'
        continue
      }
      const key = Object.keys(alias).find(k => alias[k].some(a => term === a || term.startsWith(a + ' ')))
      if (key) banned.add(key)
      else unknown = true
    }
  }
  const result: Restrictions = { diet, allergens: [...banned], unknown }
  const caps = [prior?.maxPaise, profile.budget == null ? undefined : Math.round(profile.budget * 100)]
  for (const budget of msg.matchAll(new RegExp(amount,'gi'))) {
    const strict = /^(under|below|less than)$/.test(budget[1])
    caps.push(Math.round(Number(budget[2].replaceAll(',', '')) * 100) - Number(strict))
  }
  const finite = caps.filter((v): v is number => typeof v === 'number')
  if (finite.length) result.maxPaise = Math.min(...finite)
  if (prior?.maxMinutes!==undefined) result.maxMinutes=prior.maxMinutes
  for (const eta of msg.matchAll(new RegExp(timeLimit,'gi'))) {
    const minutes = Number(eta[1]) - Number(/^under\b/.test(eta[0].trim()))
    result.maxMinutes = Math.min(result.maxMinutes??Infinity, Math.max(0,minutes))
  }
  if (result.maxMinutes!==undefined && !Number.isSafeInteger(result.maxMinutes)) result.unknown=true
  return result
}

type Food = { veg_type: string, jain_friendly: boolean, allergens: string[] }
export function allowed(food: Food, limits: Restrictions) {
  if (limits.unknown || !Array.isArray(food.allergens) || food.allergens.some(a => limits.allergens.includes(a))) return false
  if (food.veg_type === 'veg') return limits.diet !== 'jain' || food.jain_friendly === true
  if (food.veg_type === 'egg') return limits.diet === 'eggetarian' || limits.diet === 'nonveg'
  return food.veg_type === 'nonveg' && limits.diet === 'nonveg'
}

const counts: Record<string, number> = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10}
export function quantity(text: string) {
  const match = clean(text).replace(timeLimit,'').replace(amount,'')
    .match(/(?:^|\b(?:order|add|make(?: it| that)?|set(?: it)?(?: to)?|change(?: it)? to|get(?: me)?|for|want|need|quantity|x)\s+)(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/)
  return match ? counts[match[1]] ?? Number(match[1]) : undefined
}

export function approves(text: string) {
  return /^(?:yes(?: please| confirm| place (?:it|the order))?|confirm(?: order| high total| cancellation)?|place (?:it|the order|my order)|go ahead|haan order kar do)[.!]*$/.test(text.trim().toLowerCase().replace(/,\s+/g,' '))
}

export function parseFood(text: string) {
  const msg = clean(text).replace(/\bi['’]m\b/g,'i am')
  const mild = /\b(?:mild|less spicy|not spicy|no spice|low spice|non spicy|kam teekha)\b/.test(msg)
  const spicy = !mild && /\b(?:spicy|hot|teekha)\b/.test(msg)
  const restaurant = /\b(?:from|at|menu for|menu of)\s+([a-z][a-z ]+?\s+\d+)\b/.exec(msg)?.[1]
  const id = /\b[rd]\d{3,4}\b/.exec(msg)?.[0]?.toUpperCase()
  const cuisine = /\b(south indian|north indian|chinese|street food|desserts?|healthy|seafood)\b/.exec(msg)?.[1]
  const filling = /\b(?:fill (?:my |the )?(?:stomach|tummy|belly)|filling|hearty|very hungry|starving|full meal|pet bhar(?:ne wala)?)\b/
  const quick = /\b(?:quickly|quick|fast|soon|asap|in a hurry|jaldi|in no time)\b/
  const light = /\b(?:light|something small|not too heavy|halka)\b/
  const query = msg.replace(timeLimit, ' ').replace(amount, ' ')
    .replace(filling,' ').replace(quick,' ').replace(light,' ')
    .replace(/\b(?:reach(?:es)?(?: me)?|gets? here|arrive|to eat|on my stomach|easy on the stomach|feeling)\b/g,' ')
    .replace(/\bfor (?:the |my |our )?(?:office|family|team|friends|party|group)\b/g,' ')
    .replace(/\b(?:without|avoid|excluding|allergic to|no|allerg(?:y|ies) to|can't eat)\b.*$/, ' ')
    .replace(/\b(?:tree )?[a-z]+ (?:free|allergy|intolerance)\b/g, ' ')
    .replace(/\b(?:non veg|nonveg|eggetarian|vegetarian|veg|jain|something|anything|nice|good|tasty|yummy|quick|best|for|me|an?|some|the|i|am|want|would|like|please|could|you|can|show|find|get|recommend|suggest|give|bring|order|buy|add|to|my|cart|craving|hungry|food|meal|breakfast|lunch|dinner|snacks?|light|options?|spicy|hot|mild|not|less|very|that|arrives?|in|with|of|and|today|now|delivered|delivery|cheap|fast|popular|top|rated|one|two|three|four|five|six|seven|eight|nine|ten)\b/g, ' ')
    .replace(/[^a-z ]/g, ' ').replace(/\bbiryanis\b/g, 'biryani').replace(/\bdosas\b/g,'dosa').replace(/\s+/g,' ').trim()
  const topic = restaurant || id || (cuisine === 'dessert' ? 'desserts' : cuisine) || query
  const buy = /\b(?:order|buy|add|get me|bring me|send me)\b/.test(msg) && !/\b(?:don't|do not|never|stop|cancel|without ordering|no order|show|suggest|find|recommend)\b/.test(msg)
  return { topic, restaurant, id, spicy, mild, buy, light:light.test(msg), filling:filling.test(msg), quick:quick.test(msg), qty: quantity(text) ?? 1 }
}
