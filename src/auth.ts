import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { pool, transaction } from './db.ts'
import { AppError, allergens, cities, diets, type Profile } from './shared.ts'

const derive = promisify(scrypt)
const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(256)
})
const city = z.string().trim().transform(value =>
  cities.find(c => c.toLowerCase() === value.toLowerCase())).pipe(z.enum(cities))
const profileFields = z.strictObject({
  city, diet: z.enum(diets),
  allergens: z.array(z.enum(allergens)).max(7).transform(a => [...new Set(a)]),
  budget: z.number().positive().max(99999999).refine(n=>Math.abs(n*100-Math.round(n*100))<1e-6).nullable().optional(),
  address: z.string().trim().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
})
const registration = profileFields.extend(credentials.shape)
const evaluation = profileFields.omit({address:true, lat:true, lng:true})
const update = profileFields.partial()
type Changes = z.infer<typeof update>
const fields = 'id, email, diet, city, allergens, budget::float8, address, lat, lng, version'
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const unauthorized = () => new AppError('UNAUTHORIZED','Sign in again.',401)

async function destination(db: PoolClient, city: string, changes: Changes, current?: Profile) {
  const {lat,lng} = changes
  if ((lat === undefined) !== (lng === undefined))
    throw new AppError('INVALID_ADDRESS','Supply both latitude and longitude.')
  const sameCity = current?.city === city
  let coordinates = {lat, lng}
  if (lat === undefined) {
    coordinates = sameCity ? current : (await db.query(
      'SELECT avg(lat) AS lat,avg(lng) AS lng FROM restaurants WHERE city=$1',[city])).rows[0]
  }
  return {
    lat: coordinates.lat, lng: coordinates.lng,
    address: changes.address?.trim() || (sameCity ? current.address : city+' centre')
  }
}

async function issue(db: PoolClient, profile: Profile) {
  const token = (profile.email ? 'twg_' : 'twg_eval_')+randomBytes(32).toString('base64url')
  await db.query(`INSERT INTO sessions(token_hash,user_id,expires_at)
    VALUES($1,$2,clock_timestamp()+$3::interval)`,[digest(token),profile.id,profile.email?'7 days':'24 hours'])
  return {token,profile}
}

export async function register(body: unknown, guest=false) {
  const details = guest ? evaluation.parse(body) : registration.parse(body)
  const email = 'email' in details ? details.email : null
  let hash = null
  if ('password' in details && typeof details.password === 'string') {
    const salt = randomBytes(16).toString('hex')
    const key = await derive(details.password, salt, 64) as Buffer
    hash = salt+':'+key.toString('hex')
  }
  return transaction(async db => {
    const dest = await destination(db,details.city,details)
    const result = await db.query<Profile>(`INSERT INTO users
      (email,password_hash,diet,allergens,city,budget,address,lat,lng)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (email) DO NOTHING RETURNING ${fields}`,
      [email,hash,details.diet,details.allergens,details.city,details.budget??null,dest.address,dest.lat,dest.lng])
    if (!result.rowCount) throw new AppError('EMAIL_TAKEN','That email is already registered.',409)
    return issue(db,result.rows[0])
  })
}

export async function login(body: unknown) {
  const {email,password} = credentials.parse(body)
  const {rows:[account]} = await pool.query<Profile & {password_hash:string}>(
    'SELECT '+fields+',password_hash FROM users WHERE email=$1',[email])
  const [salt,hash] = account?.password_hash.split(':') ?? ['missing','00'.repeat(64)]
  const key = await derive(password,salt,64) as Buffer
  if (!timingSafeEqual(key,Buffer.from(hash,'hex')) || !account)
    throw new AppError('INVALID_CREDENTIALS','The email or password is incorrect.',401)
  const {password_hash: _,...profile} = account
  return transaction(db=>issue(db,profile))
}

export async function authenticate(header?: string) {
  const token = /^Bearer (\S{1,256})$/i.exec(header??'')?.[1]
  if (!token) throw unauthorized()
  const {rows:[profile]} = await pool.query<Profile>(
    'SELECT '+fields+' FROM users WHERE id=(SELECT user_id FROM sessions WHERE token_hash=$1 AND expires_at>now())',
    [digest(token)])
  if (!profile) throw unauthorized()
  return {profile,token}
}

export async function logout(token: string) {
  await pool.query('DELETE FROM sessions WHERE token_hash=$1',[digest(token)])
}

export async function modifyProfile(userId: string, body: unknown) {
  const changes = update.parse(body)
  return transaction(async db => {
    const {rows:[p]} = await db.query<Profile>('SELECT '+fields+' FROM users WHERE id=$1 FOR UPDATE',[userId])
    const city = changes.city ?? p.city
    const dest = await destination(db, city, changes, p)
    const updated = await db.query<Profile>(`UPDATE users SET diet=$2,allergens=$3,city=$4,budget=$5,
      address=$6,lat=$7,lng=$8,version=version+1 WHERE id=$1 RETURNING ${fields}`,
      [userId,changes.diet??p.diet,changes.allergens??p.allergens,city,
        changes.budget===undefined?p.budget:changes.budget,dest.address,dest.lat,dest.lng])
    return updated.rows[0]
  })
}
