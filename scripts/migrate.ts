import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pool, transaction } from '../src/db.ts'

const digest = (v: Buffer) => createHash('sha256').update(v).digest('hex')

function seed(name: string, checksum: string) {
  const bytes = readFileSync('twiggy_genie_v1/'+name+'.json')
  if (digest(bytes) !== checksum) throw new Error('Unexpected v1 file: '+name)
  return bytes.toString('utf8')
}

try {
  await transaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(941012)')
    await db.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, checksum text NOT NULL)')
    for (const name of readdirSync('db').filter(n => /^\d+-.+\.sql$/.test(n)).sort()) {
      const file = readFileSync('db/'+name)
      const hash = digest(file)
      const previous = await db.query('SELECT checksum FROM migrations WHERE name=$1',[name])
      if (previous.rowCount) {
        if (hash !== previous.rows[0].checksum) throw new Error('Applied migration changed: '+name)
        continue
      }
      await db.query(file.toString('utf8'))
      await db.query('INSERT INTO migrations VALUES ($1,$2)',[name,hash])
    }
    if (!(await db.query("SELECT 1 FROM migrations WHERE name='catalog-v1'")).rowCount) {
      const restaurants = seed('restaurants','4b5456c2fc5d90e8f641a93bf0ed376503597e3eab25f3b7b5b1142235eaed08')
      const dishes = seed('dishes','c83e1dea36bc499cc46e5b01205694a7c3315d16720ab6caea08b3ed15b15c23')
      await db.query('INSERT INTO restaurants SELECT * FROM jsonb_populate_recordset(NULL::restaurants, $1::jsonb)',[restaurants])
      await db.query(`INSERT INTO dishes
        SELECT id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price*100,prep_minutes,rating
        FROM jsonb_to_recordset($1::jsonb) AS d(id text, restaurant_id text, name text, veg_type text,
          jain_friendly boolean, spice_level int, allergens text[], price int, prep_minutes int, rating float8)`,[dishes])
      await db.query("INSERT INTO migrations VALUES ('catalog-v1','v1')")
    }
    const { rows: [row] } = await db.query(`SELECT current_database() AS name, count(*)::int AS restaurants,
       sum(n)::int AS dishes, bool_and(n=25) AS complete FROM
      (SELECT r.id, count(d.id) n FROM restaurants r LEFT JOIN dishes d ON d.restaurant_id=r.id GROUP BY r.id) counts`)
    if (row.restaurants!==120 || !row.complete) throw new Error('Incomplete v1 catalog')
    process.stdout.write(JSON.stringify(row)+'\n')
  })
} finally { await pool.end() }
