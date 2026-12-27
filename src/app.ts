import express, {type ErrorRequestHandler} from 'express'
import { setImmediate } from 'node:timers/promises'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { authenticate, register, login, logout, modifyProfile } from './auth.ts'
import { searchLocations, resolveLocation } from './locations.ts'
import { listOrders } from './commerce.ts'
import { pool } from './db.ts'
import { action, mcp, throughMcp, publicError } from './mcp.ts'
import { AppError, type Profile } from './shared.ts'
import { chat } from './genie.ts'
import { retrievalStatus } from './retrieval.ts'

export const app = express()
app.disable('x-powered-by')
// Render terminates HTTPS. Only trust the nearest hop, never the entire forwarded chain.
if (process.env.RENDER==='true' && process.env.RENDER_EXTERNAL_URL) app.set('trust proxy',1)
const publicUrl = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL
export const origin = publicUrl ? new URL(publicUrl) : undefined
app.use(helmet({
  contentSecurityPolicy: {directives: {
    defaultSrc:["'self'"],imgSrc:["'self'","data:"],fontSrc:["'self'"],
    connectSrc:["'self'"],scriptSrc:["'self'"],objectSrc:["'none'"],
    upgradeInsecureRequests:origin?.protocol==='https:'?[]:null,
  }},
  strictTransportSecurity:origin?.protocol==='https:'?{}:false
}))
app.use((req,res,next) => {
  const port = req.socket.localPort
  const localHosts = ['localhost','127.0.0.1','[::1]'].map(host => host+':'+port)
  const allowedOrigins = localHosts.map(h=>'http://'+h)
  const host = req.get('host')
  const source = req.get('origin')
  if (!host || (!localHosts.includes(host) && origin?.host!==host) ||
     (source && !allowedOrigins.includes(source) && source!==origin?.origin)) {
    throw new AppError('FORBIDDEN_ORIGIN','Unrecognized host or origin.',403)
  }
  if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) res.set('Cache-Control','no-store')
  next()
})
app.get('/health',async (_req,res)=>{
  const ready = await pool.query("SELECT 1 FROM migrations WHERE name='catalog-v1'")
  res.status(ready.rowCount?200:503).json({status:ready.rowCount?'ready':'initializing',retrieval:retrievalStatus()})
})
app.use(express.static('web',{index:'index.html'}))
app.use(express.json({limit:'64kb'}))
const limiter = (limit:number) => rateLimit({windowMs:60000,limit,standardHeaders:'draft-7',legacyHeaders:false,
  message:{error:{code:'TOO_MANY_REQUESTS',message:'Please wait a minute before trying again.'}}})
app.post('/api/eval/token',limiter(150),async (req,res)=>{
  if (process.env.ENABLE_EVAL_API==='false') throw new AppError('DISABLED','Evaluation access is disabled.',403)
  const {token} = await register(req.body,true)
  res.json({token})
})
app.post('/api/auth/register',limiter(20),async(req,res)=>{res.status(201).json(await register(req.body))})
app.post('/api/auth/login',limiter(30),async(req,res)=>{res.json(await login(req.body))})

app.use(['/api','/mcp'],async(req,res,next)=>{
  const {profile,token} = await authenticate(req.get('authorization'))
  res.locals.profile = profile
  res.locals.token = token
  next()
})
app.post('/api/auth/logout',async(_req,res)=>{
  await logout(res.locals.token)
  res.json({ok:true})
})
app.get('/api/profile',(_req,res)=>{res.json({profile:res.locals.profile})})
app.patch('/api/profile',async(req,res)=>{
  res.json({profile:await modifyProfile(res.locals.profile.id,req.body)})
})
app.get('/api/locations',(req,res)=>{
  const query = typeof req.query.q==='string'?req.query.q.slice(0,120):undefined
  res.json({locations:searchLocations(query,res.locals.profile.city)})
})
app.post('/api/location/resolve',async(req,res)=>{
  res.json({profile:await resolveLocation(res.locals.profile.id,req.body)})
})
app.get('/api/orders',async(_req,res)=>{res.json({orders:await listOrders(res.locals.profile.id)})})
app.post('/api/tools/:name',async(req,res)=>{
  res.json(await action(res.locals.profile.id,req.params.name,req.body??{}))
})
app.get('/api/restaurants',async(req,res)=>{
  const input:Record<string,unknown> = {...req.query}
  for (const field of ['limit','min_rating','max_eta_min','max_price_paise','min_spice','max_spice']) {
    if (typeof input[field]==='string') input[field] = Number(input[field])
  }
  if (input.open_now==='true'||input.open_now==='false') input.open_now=input.open_now==='true'
  res.json(await action(res.locals.profile.id,'search_restaurants',input))
})
app.get('/api/restaurants/:id/menu',async(req,res)=>{
  res.json(await action(res.locals.profile.id,'get_menu',{restaurant_id:req.params.id}))
})
app.get('/api/cart',async(_req,res)=>{res.json(await action(res.locals.profile.id,'view_cart',{}))})
app.post('/api/cart/items',async(req,res)=>{res.json(await action(res.locals.profile.id,'add_to_cart',req.body))})
app.post('/api/orders/preview',async(req,res)=>{res.json(await action(res.locals.profile.id,'preview_order',req.body??{}))})
app.post('/api/orders',async(req,res)=>{res.json(await action(res.locals.profile.id,'place_order',req.body))})
app.get('/api/orders/:id',async(req,res)=>{res.json(await action(res.locals.profile.id,'track_order',{order_id:req.params.id}))})
app.post('/api/orders/:id/cancel',async(req,res)=>{res.json(await action(res.locals.profile.id,'cancel_order',{order_id:req.params.id}))})
app.post('/api/chat',limiter(200),async(req,res)=>{
  const {message} = z.strictObject({message:z.string().trim().min(1).max(1500)}).parse(req.body)
  const profile: Profile = res.locals.profile
  const run = (onStep?:(name:string)=>void) => throughMcp(req.socket.localPort!, res.locals.token,
    call=>chat(profile,message,call,onStep))
  res.vary('Accept')
  if (req.accepts(['application/json','application/x-ndjson'])!=='application/x-ndjson') {
    res.json(await run())
    return
  }
  res.type('application/x-ndjson').set('X-Accel-Buffering','no')
  const send = (event:unknown) => {
    if (!res.destroyed) res.write(JSON.stringify(event)+'\n')
  }
  try {
    const result = await run(name=>send({type:'step',name}))
    // Only stream text that has passed the grounding checks.
    for (const text of result.reply.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      if (res.destroyed) return
      send({type:'delta',text})
      await setImmediate()
    }
    send({type:'done',result})
  } catch (e) {
    if (!res.headersSent) throw e
    const {code,message} = publicError(e)
    send({type:'error',error:{code,message}})
  }
  res.end()
})
app.post('/mcp',async(req,res)=>{await mcp(req,res,res.locals.profile.id)})
app.all('/mcp',(_req,res)=>{res.set('Allow','POST').sendStatus(405)})
app.use((_req,res)=>{res.status(404).json({error:{code:'NOT_FOUND',message:'Not found.'}})})
const errors: ErrorRequestHandler = (e,_req,res,next)=>{
  if (res.headersSent) return next(e)
  const {code,message,status} = publicError(e)
  if (status===401) res.set('WWW-Authenticate','Bearer')
  res.status(status).json({error:{code,message}})
}
app.use(errors)
