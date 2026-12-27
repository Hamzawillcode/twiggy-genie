import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { pool, transaction } from '../src/db.ts'

try {
  const catalog = await transaction(async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const restaurants = await db.query('SELECT id,name,city,cuisine,description,lat,lng,is_open,rating FROM restaurants ORDER BY id')
    const dishes = await db.query(`SELECT id,restaurant_id,name,veg_type,jain_friendly,allergens,spice_level,prep_minutes,rating,price_paise/100.0::float8 AS price
      FROM dishes ORDER BY id`)
    if (!restaurants.rowCount || !dishes.rowCount) throw new Error('Seed the catalog first.')
    return {restaurants:restaurants.rows,dishes:dishes.rows}
  })
  mkdirSync('.local/rag',{recursive:true})
  const path = '.local/rag/catalog.json'
  writeFileSync(path+'.'+process.pid,JSON.stringify(catalog))
  renameSync(path+'.'+process.pid,path)
  console.log('Exported',catalog.restaurants.length,'restaurants and',catalog.dishes.length,'dishes')
} finally { await pool.end() }
