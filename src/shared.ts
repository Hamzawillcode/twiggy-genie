export const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const
export const diets = ['veg', 'jain', 'eggetarian', 'nonveg'] as const
export const allergens = ['peanut','tree_nut','egg','shellfish','dairy','gluten','soy'] as const
export const toolNames = [
  'search_restaurants','get_menu','add_to_cart','view_cart',
  'preview_order','place_order','track_order','cancel_order',
] as const
export type ToolName = typeof toolNames[number]
export type CallTool = (name: ToolName, args: Record<string, unknown>) => Promise<any>
export type Profile = {
  id: string
  email: string | null
  diet: typeof diets[number]
  allergens: string[]
  city: string
  budget: number | null
  address: string
  lat: number
  lng: number
  version: number
}

export class AppError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}
