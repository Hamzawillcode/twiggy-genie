import { z } from 'zod'
import { pool } from './db.ts'
import { modifyProfile } from './auth.ts'
import { distanceKm } from './policy.ts'
import { AppError, cities, type Profile } from './shared.ts'

export type LocationOption = {
  id: string
  label: string
  city: typeof cities[number]
  kind: 'city' | 'area'
}

type AreaPreset = LocationOption & { lat: number; lng: number }

const areas: AreaPreset[] = [
  // Bengaluru (seed bbox: lat 12.9004..13.0425, lng 77.5157..77.6597)
  { id: 'blr-indiranagar', label: 'Indiranagar', city: 'Bengaluru', kind: 'area', lat: 12.9784, lng: 77.6408 },
  { id: 'blr-koramangala', label: 'Koramangala', city: 'Bengaluru', kind: 'area', lat: 12.9352, lng: 77.6245 },
  { id: 'blr-mg-road', label: 'MG Road', city: 'Bengaluru', kind: 'area', lat: 12.9756, lng: 77.6066 },
  { id: 'blr-jayanagar', label: 'Jayanagar', city: 'Bengaluru', kind: 'area', lat: 12.9250, lng: 77.5938 },
  { id: 'blr-malleshwaram', label: 'Malleshwaram', city: 'Bengaluru', kind: 'area', lat: 13.0031, lng: 77.5643 },
  { id: 'blr-basavanagudi', label: 'Basavanagudi', city: 'Bengaluru', kind: 'area', lat: 12.9406, lng: 77.5738 },
  // Mumbai (seed bbox: lat 19.0010..19.1404, lng 72.8033..72.9560)
  { id: 'bom-bandra-west', label: 'Bandra West', city: 'Mumbai', kind: 'area', lat: 19.0596, lng: 72.8295 },
  { id: 'bom-andheri-west', label: 'Andheri West', city: 'Mumbai', kind: 'area', lat: 19.1197, lng: 72.8464 },
  { id: 'bom-lower-parel', label: 'Lower Parel', city: 'Mumbai', kind: 'area', lat: 19.0055, lng: 72.8300 },
  { id: 'bom-dadar', label: 'Dadar', city: 'Mumbai', kind: 'area', lat: 19.0178, lng: 72.8478 },
  { id: 'bom-powai', label: 'Powai', city: 'Mumbai', kind: 'area', lat: 19.1176, lng: 72.9060 },
  { id: 'bom-ghatkopar', label: 'Ghatkopar', city: 'Mumbai', kind: 'area', lat: 19.0860, lng: 72.9081 },
  // Delhi (seed bbox: lat 28.5476..28.6888, lng 77.1333..77.2821)
  { id: 'del-connaught-place', label: 'Connaught Place', city: 'Delhi', kind: 'area', lat: 28.6315, lng: 77.2167 },
  { id: 'del-hauz-khas', label: 'Hauz Khas', city: 'Delhi', kind: 'area', lat: 28.5494, lng: 77.2001 },
  { id: 'del-karol-bagh', label: 'Karol Bagh', city: 'Delhi', kind: 'area', lat: 28.6517, lng: 77.1907 },
  { id: 'del-lajpat-nagar', label: 'Lajpat Nagar', city: 'Delhi', kind: 'area', lat: 28.5677, lng: 77.2433 },
  { id: 'del-defence-colony', label: 'Defence Colony', city: 'Delhi', kind: 'area', lat: 28.5733, lng: 77.2330 },
  { id: 'del-vasant-vihar', label: 'Vasant Vihar', city: 'Delhi', kind: 'area', lat: 28.5603, lng: 77.1612 },
  // Hyderabad (seed bbox: lat 17.3158..17.4671, lng 78.4113..78.5627)
  { id: 'hyd-banjara-hills', label: 'Banjara Hills', city: 'Hyderabad', kind: 'area', lat: 17.4156, lng: 78.4347 },
  { id: 'hyd-begumpet', label: 'Begumpet', city: 'Hyderabad', kind: 'area', lat: 17.4447, lng: 78.4664 },
  { id: 'hyd-secunderabad', label: 'Secunderabad', city: 'Hyderabad', kind: 'area', lat: 17.4399, lng: 78.4983 },
  { id: 'hyd-somajiguda', label: 'Somajiguda', city: 'Hyderabad', kind: 'area', lat: 17.4240, lng: 78.4586 },
  { id: 'hyd-himayatnagar', label: 'Himayatnagar', city: 'Hyderabad', kind: 'area', lat: 17.4021, lng: 78.4836 },
  { id: 'hyd-abids', label: 'Abids', city: 'Hyderabad', kind: 'area', lat: 17.3921, lng: 78.4763 },
  // Chennai (seed bbox: lat 13.0059..13.1567, lng 80.2166..80.3477)
  { id: 'maa-t-nagar', label: 'T. Nagar', city: 'Chennai', kind: 'area', lat: 13.0418, lng: 80.2341 },
  { id: 'maa-adyar', label: 'Adyar', city: 'Chennai', kind: 'area', lat: 13.0067, lng: 80.2570 },
  { id: 'maa-mylapore', label: 'Mylapore', city: 'Chennai', kind: 'area', lat: 13.0339, lng: 80.2676 },
  { id: 'maa-kilpauk', label: 'Kilpauk', city: 'Chennai', kind: 'area', lat: 13.0827, lng: 80.2414 },
  { id: 'maa-nungambakkam', label: 'Nungambakkam', city: 'Chennai', kind: 'area', lat: 13.0569, lng: 80.2425 },
  { id: 'maa-alwarpet', label: 'Alwarpet', city: 'Chennai', kind: 'area', lat: 13.0335, lng: 80.2500 },
  // Pune (seed bbox: lat 18.4526..18.5898, lng 73.7925..73.9398)
  { id: 'pnq-koregaon-park', label: 'Koregaon Park', city: 'Pune', kind: 'area', lat: 18.5362, lng: 73.8940 },
  { id: 'pnq-shivajinagar', label: 'Shivajinagar', city: 'Pune', kind: 'area', lat: 18.5308, lng: 73.8475 },
  { id: 'pnq-kothrud', label: 'Kothrud', city: 'Pune', kind: 'area', lat: 18.5074, lng: 73.8077 },
  { id: 'pnq-camp', label: 'Camp', city: 'Pune', kind: 'area', lat: 18.5122, lng: 73.8794 },
  { id: 'pnq-viman-nagar', label: 'Viman Nagar', city: 'Pune', kind: 'area', lat: 18.5679, lng: 73.9143 },
  { id: 'pnq-deccan', label: 'Deccan Gymkhana', city: 'Pune', kind: 'area', lat: 18.5167, lng: 73.8416 },
]

const cityOptions: LocationOption[] = cities.map(city => ({
  id: 'city-' + city.toLowerCase(),
  label: city,
  city,
  kind: 'city',
}))

const areasById = new Map(areas.map(area => [area.id, area]))
const citiesById = new Map(cityOptions.map(option => [option.id, option]))

const byId = z.strictObject({ location_id: z.string().trim().min(1).max(64) })
const byCoords = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
})
const resolveInput = z.union([byId, byCoords])

const MAX_CITY_DISTANCE_KM = 50
const AREA_MATCH_KM = 4

export function searchLocations(rawQuery: string | undefined, activeCity: string): LocationOption[] {
  const query = rawQuery?.trim().toLowerCase() ?? ''
  if (!query) {
    const localAreas = areas
      .filter(area => area.city === activeCity)
      .map(({ id, label, city, kind }) => ({ id, label, city, kind }))
    return [...localAreas, ...cityOptions]
  }
  const matchingCities = cityOptions.filter(option => option.city.toLowerCase().includes(query))
  const matchingAreas = areas
    .filter(area => area.label.toLowerCase().includes(query) || area.city.toLowerCase().includes(query))
    .sort((a, b) => Number(b.city === activeCity) - Number(a.city === activeCity) || a.label.localeCompare(b.label))
    .map(({ id, label, city, kind }) => ({ id, label, city, kind }))
  return [...matchingCities, ...matchingAreas].slice(0, 12)
}

export async function resolveLocation(userId: string, body: unknown): Promise<Profile> {
  const input = resolveInput.parse(body)
  if ('location_id' in input) {
    const area = areasById.get(input.location_id)
    if (area) {
      return modifyProfile(userId, {
        city: area.city,
        address: area.label,
        lat: area.lat,
        lng: area.lng,
      })
    }
    const cityOption = citiesById.get(input.location_id)
    if (cityOption) {
      const { rows } = await pool.query<{ lat: number; lng: number }>(
        'SELECT avg(lat) AS lat, avg(lng) AS lng FROM restaurants WHERE city = $1',
        [cityOption.city]
      )
      return modifyProfile(userId, {
        city: cityOption.city,
        address: cityOption.city + ' centre',
        lat: rows[0].lat,
        lng: rows[0].lng,
      })
    }
    throw new AppError('NOT_FOUND', 'Location not found. Pick a supported area or city.', 404)
  }

  const { rows } = await pool.query<{ city: typeof cities[number]; lat: number; lng: number }>(
    'SELECT city, avg(lat) AS lat, avg(lng) AS lng FROM restaurants GROUP BY city'
  )
  const ranked = rows
    .map(row => ({ city: row.city, km: distanceKm(input, row) }))
    .sort((a, b) => a.km - b.km)
  const nearest = ranked[0]
  if (!nearest || nearest.km > MAX_CITY_DISTANCE_KM) {
    throw new AppError(
      'LOCATION_OUT_OF_SERVICE_AREA',
      'We do not deliver near your current location yet. Search for Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, or Pune.',
      422
    )
  }
  const nearestArea = areas
    .filter(area => area.city === nearest.city)
    .map(area => ({ area, km: distanceKm(input, area) }))
    .sort((a, b) => a.km - b.km)[0]
  const address = nearestArea && nearestArea.km <= AREA_MATCH_KM
    ? nearestArea.area.label
    : 'Current location'
  return modifyProfile(userId, {
    city: nearest.city,
    address,
    lat: input.lat,
    lng: input.lng,
  })
}
