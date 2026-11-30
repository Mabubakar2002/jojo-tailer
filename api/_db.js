const { Pool } = require('pg');
const crypto = require('crypto');

let pool = null;
let initialized = false;

function getPool() {
  const connStr = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.POSTGRES_PRISMA_URL || '';
  if (!connStr) {
    throw new Error('Cloud database not connected yet. In Vercel Dashboard, open Storage -> Create Database -> Neon Postgres, connect it to this project, and Redeploy.');
  }
  if (!pool) {
    pool = new Pool({
      connectionString: connStr,
      ssl: { rejectUnauthorized: false },
      max: 5
    });
  }
  return pool;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  if (stored.startsWith('scrypt:')) {
    const [, salt, hashHex] = stored.split(':');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hashHex, 'hex'), Buffer.from(derived, 'hex'));
  }
  return password === stored;
}

async function ensureSchema() {
  const db = getPool();
  if (initialized) return db;

  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(60) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(30) NOT NULL DEFAULT 'admin',
      full_name VARCHAR(120) DEFAULT 'Shop Admin',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      token VARCHAR(64) PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS shop_settings (
      id INT PRIMARY KEY,
      shop_name VARCHAR(150) NOT NULL DEFAULT 'TailorPro PK',
      tagline VARCHAR(200) DEFAULT 'Master Tailors & Bespoke Stitching',
      phone VARCHAR(40) DEFAULT '0300-1234567',
      address TEXT NULL,
      location VARCHAR(255) DEFAULT 'Lahore, Pakistan',
      logo_text VARCHAR(20) DEFAULT '✂',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS customers (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      phone VARCHAR(30) DEFAULT '',
      address TEXT NULL,
      measurements TEXT NULL,
      notes TEXT NULL,
      created_by_worker VARCHAR(120) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      order_no VARCHAR(30) NOT NULL UNIQUE,
      customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      garment VARCHAR(100) NOT NULL DEFAULT 'Shalwar Kameez',
      quantity INT NOT NULL DEFAULT 1,
      rate NUMERIC(12,2) NOT NULL DEFAULT 0.00,
      total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
      paid NUMERIC(12,2) NOT NULL DEFAULT 0.00,
      delivery_date VARCHAR(20) NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'Booked',
      measurements TEXT NULL,
      design_images TEXT NULL,
      notes TEXT NULL,
      booked_by_worker VARCHAR(120) NULL,
      assigned_worker VARCHAR(120) NULL,
      stage_history TEXT NULL,
      public_comment TEXT NULL,
      internal_note TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      client_uid VARCHAR(64) NULL UNIQUE,
      order_id INT NULL REFERENCES orders(id) ON DELETE SET NULL,
      customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      amount NUMERIC(12,2) NOT NULL,
      method VARCHAR(40) DEFAULT 'Cash',
      notes VARCHAR(255) NULL,
      paid_at VARCHAR(20) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id SERIAL PRIMARY KEY,
      client_uid VARCHAR(64) NULL UNIQUE,
      title VARCHAR(150) NOT NULL,
      amount NUMERIC(12,2) NOT NULL,
      category VARCHAR(80) DEFAULT 'General',
      notes TEXT NULL,
      expense_date VARCHAR(20) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await db.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS design_images TEXT NULL`);

  await db.query(
    `INSERT INTO shop_settings (id, shop_name, tagline, phone, address, location, logo_text)
     VALUES (1, 'TailorPro PK', 'Master Tailors & Bespoke Stitching', '0300-1234567', 'Shop #12, Main Market, Gulberg', 'Lahore, Pakistan', '✂')
     ON CONFLICT (id) DO NOTHING`
  );

  const adminExists = await db.query('SELECT id FROM users WHERE username = $1 LIMIT 1', ['admin']);
  if (adminExists.rows.length === 0) {
    await db.query(
      'INSERT INTO users (username, password_hash, role, full_name) VALUES ($1, $2, $3, $4)',
      ['admin', hashPassword('admin123'), 'admin', 'Shop Admin']
    );
  }

  initialized = true;
  return db;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      map[k] = v;
    }
  });
  return map;
}

function decodeJson(raw, fallback = {}) {
  if (!raw) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    const d = JSON.parse(raw);
    return d && typeof d === 'object' ? d : fallback;
  } catch (_) {
    return fallback;
  }
}

function generateOrderNo() {
  const d = new Date();
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const rnd = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
  return `TP-${yy}${mm}${dd}-${rnd}`;
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function nowTimeStr() {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
}

const MEASUREMENT_KEYS = [
  'lambai', 'teera', 'chest', 'waist', 'hip',
  'shoulder', 'sleeve', 'collar', 'shalwar_length', 'shalwar_paincha', 'silai'
];

function cleanMeasurements(obj) {
  const out = {};
  const src = obj && typeof obj === 'object' ? obj : {};
  MEASUREMENT_KEYS.forEach(k => { out[k] = String(src[k] ?? '').trim(); });
  return out;
}

module.exports = {
  ensureSchema,
  verifyPassword,
  parseCookies,
  decodeJson,
  generateOrderNo,
  todayStr,
  nowTimeStr,
  cleanMeasurements
};
