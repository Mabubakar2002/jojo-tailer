const crypto = require('crypto');
const {
  ensureSchema,
  verifyPassword,
  parseCookies,
  decodeJson,
  generateOrderNo,
  todayStr,
  nowTimeStr,
  cleanMeasurements
} = require('./_db');

function sendJson(res, data, status = 200) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise(resolve => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { resolve({}); }
    });
  });
}

async function getShopSettings(db) {
  const r = await db.query('SELECT * FROM shop_settings WHERE id = 1');
  return r.rows[0] || {
    shop_name: 'TailorPro PK',
    tagline: 'Master Tailors & Bespoke Stitching',
    phone: '0300-1234567',
    address: 'Shop #12, Main Market, Gulberg',
    location: 'Lahore, Pakistan',
    logo_text: '✂'
  };
}

async function getAuthState(db, req, overrideToken = null) {
  const cookies = parseCookies(req);
  const token = overrideToken !== null ? overrideToken : (cookies.tailorpro_token || '');
  if (token) {
    const r = await db.query(
      `SELECT u.id, u.username, u.role, u.full_name
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = $1 LIMIT 1`,
      [token]
    );
    if (r.rows[0]) {
      const u = r.rows[0];
      return {
        loggedIn: true,
        role: u.role || 'admin',
        username: u.username || 'admin',
        fullName: u.full_name || 'Shop Admin'
      };
    }
  }
  return { loggedIn: false, role: null, username: null, fullName: null };
}

async function requireAdmin(db, req, res) {
  const auth = await getAuthState(db, req);
  if (!auth.loggedIn) {
    sendJson(res, { ok: false, error: 'Admin login required' }, 401);
    return false;
  }
  return true;
}

module.exports = async function handler(req, res) {
  try {
    const db = await ensureSchema();
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const action = urlObj.searchParams.get('action') || '';
    const method = (req.method || 'GET').toUpperCase();

    if (action === 'public_info' && method === 'GET') {
      const shop = await getShopSettings(db);
      const auth = await getAuthState(db, req);
      return sendJson(res, { ok: true, shop, auth });
    }

    if (action === 'track' && method === 'GET') {
      const orderNo = (urlObj.searchParams.get('order') || '').trim();
      if (!orderNo) return sendJson(res, { ok: false, error: 'Order number is required' }, 400);
      const r = await db.query(
        `SELECT o.*, c.name AS customer_name, c.phone AS customer_phone
         FROM orders o JOIN customers c ON c.id = o.customer_id
         WHERE o.order_no = $1 LIMIT 1`,
        [orderNo]
      );
      if (!r.rows[0]) return sendJson(res, { ok: false, error: 'Order not found' }, 404);
      const order = r.rows[0];
      order.measurements = decodeJson(order.measurements, {});
      order.design_images = decodeJson(order.design_images, []);
      order.stage_history = decodeJson(order.stage_history, []);
      const shop = await getShopSettings(db);
      return sendJson(res, { ok: true, shop, order });
    }

    if (action === 'bootstrap' && method === 'GET') {
      const auth = await getAuthState(db, req);
      const isAdmin = auth.loggedIn;
      const shop = await getShopSettings(db);

      const cRes = await db.query(
        `SELECT id, name, phone, address, measurements, notes,
                created_by_worker AS "createdByWorker",
                TO_CHAR(created_at, 'YYYY-MM-DD') AS created
         FROM customers ORDER BY id DESC`
      );
      const customers = cRes.rows.map(row => ({
        ...row,
        measurements: decodeJson(row.measurements, {})
      }));

      const oRes = await db.query(
        `SELECT id, order_no AS "orderNo", customer_id AS "customerId", garment AS item,
                quantity AS qty, rate, total, paid, delivery_date AS delivery,
                status, measurements, design_images AS "designImages", notes,
                booked_by_worker AS "bookedByWorker",
                assigned_worker AS "assignedWorker",
                stage_history AS "stageHistory",
                public_comment AS "publicComment",
                internal_note AS "internalNote",
                TO_CHAR(created_at, 'YYYY-MM-DD') AS created
         FROM orders ORDER BY id DESC`
      );
      const orders = oRes.rows.map(row => ({
        ...row,
        measurements: decodeJson(row.measurements, {}),
        designImages: decodeJson(row.designImages, []),
        stageHistory: decodeJson(row.stageHistory, [])
      }));

      let payments = [];
      let expenses = [];
      if (isAdmin) {
        const pRes = await db.query(
          `SELECT p.id, p.order_id AS "orderId", o.order_no AS "orderNo",
                  p.customer_id AS "customerId", p.amount, p.method, p.notes AS note,
                  p.paid_at AS date
           FROM payments p
           LEFT JOIN orders o ON o.id = p.order_id
           ORDER BY p.id DESC`
        );
        payments = pRes.rows;

        const eRes = await db.query(
          `SELECT id, title AS description, amount, category, notes, expense_date AS date
           FROM expenses ORDER BY id DESC`
        );
        expenses = eRes.rows;
      }

      return sendJson(res, {
        ok: true,
        database: 'neon_postgres',
        shop,
        auth,
        customers,
        orders,
        payments,
        expenses
      });
    }

    if (method !== 'POST') {
      return sendJson(res, { ok: false, error: 'Method not allowed' }, 405);
    }

    const body = await readBody(req);

    if (action === 'admin_login') {
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      if (!username || !password) {
        return sendJson(res, { ok: false, error: 'Username and password are required' }, 422);
      }
      const r = await db.query('SELECT * FROM users WHERE username = $1 LIMIT 1', [username]);
      const user = r.rows[0];
      if (!user || !verifyPassword(password, user.password_hash)) {
        return sendJson(res, { ok: false, error: 'Invalid username or password' }, 401);
      }
      const token = crypto.randomBytes(24).toString('hex');
      await db.query('INSERT INTO user_sessions (token, user_id) VALUES ($1, $2)', [token, user.id]);
      res.setHeader(
        'Set-Cookie',
        `tailorpro_token=${token}; Path=/; Max-Age=${86400 * 7}; HttpOnly; SameSite=Lax; Secure`
      );
      const auth = await getAuthState(db, req, token);
      return sendJson(res, { ok: true, auth });
    }

    if (action === 'logout') {
      const cookies = parseCookies(req);
      if (cookies.tailorpro_token) {
        await db.query('DELETE FROM user_sessions WHERE token = $1', [cookies.tailorpro_token]);
      }
      res.setHeader('Set-Cookie', 'tailorpro_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure');
      return sendJson(res, { ok: true, auth: { loggedIn: false, role: null, username: null, fullName: null } });
    }

    if (action === 'save_shop_settings') {
      if (!(await requireAdmin(db, req, res))) return;
      const shopName = String(body.shop_name || 'TailorPro PK').trim() || 'TailorPro PK';
      const tagline = String(body.tagline || '').trim();
      const phone = String(body.phone || '').trim();
      const address = String(body.address || '').trim();
      const location = String(body.location || '').trim();
      const logoText = String(body.logo_text || '✂').trim() || '✂';

      await db.query(
        `INSERT INTO shop_settings (id, shop_name, tagline, phone, address, location, logo_text)
         VALUES (1, $1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET
           shop_name = EXCLUDED.shop_name,
           tagline = EXCLUDED.tagline,
           phone = EXCLUDED.phone,
           address = EXCLUDED.address,
           location = EXCLUDED.location,
           logo_text = EXCLUDED.logo_text,
           updated_at = CURRENT_TIMESTAMP`,
        [shopName, tagline, phone, address, location, logoText]
      );
      return sendJson(res, { ok: true, shop: await getShopSettings(db) });
    }

    if (action === 'worker_book_order') {
      const workerName = String(body.workerName || '').trim();
      let customerId = parseInt(body.customerId || 0, 10) || 0;
      const customerName = String(body.customerName || '').trim();
      const phone = String(body.phone || '').trim();
      const garment = String(body.item || 'Shalwar Kameez').trim() || 'Shalwar Kameez';
      const qty = Math.max(1, parseInt(body.qty || 1, 10) || 1);
      const total = Math.max(0, Number(body.total || 0) || 0);
      const advance = Math.max(0, Number(body.advance || 0) || 0);
      const rate = qty > 0 ? Math.round((total / qty) * 100) / 100 : total;
      const delivery = String(body.delivery || '').trim() || null;
      const notes = String(body.notes || '').trim();
      const mJson = JSON.stringify(cleanMeasurements(body.measurements));
      const cleanImgs = Array.isArray(body.designImages)
        ? body.designImages.slice(0, 4).filter(x => typeof x === 'string' && x.startsWith('data:image/') && x.length < 1500000)
        : [];
      const imgsJson = cleanImgs.length ? JSON.stringify(cleanImgs) : null;

      if (!workerName) return sendJson(res, { ok: false, error: 'Worker name is required' }, 422);
      if (customerId <= 0 && (!customerName || !phone)) {
        return sendJson(res, { ok: false, error: 'Customer name and mobile number are required' }, 422);
      }

      if (customerId > 0) {
        await db.query(
          `UPDATE customers
           SET name = COALESCE(NULLIF($1, ''), name),
               phone = COALESCE(NULLIF($2, ''), phone),
               measurements = $3,
               notes = COALESCE(NULLIF($4, ''), notes)
           WHERE id = $5`,
          [customerName, phone, mJson, notes, customerId]
        );
      } else {
        const cIns = await db.query(
          'INSERT INTO customers (name, phone, measurements, notes, created_by_worker) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [customerName, phone, mJson, notes, workerName]
        );
        customerId = cIns.rows[0].id;
      }

      const orderNo = String(body.orderNo || '').trim() || generateOrderNo();
      const isPendingAdmin = total <= 0;
      const initialStatus = isPendingAdmin ? 'Pending Admin' : 'Booked';
      const stageHistory = JSON.stringify([{
        stage: isPendingAdmin ? 'Pending Admin (Payment Needed)' : 'Booked',
        worker: workerName,
        time: nowTimeStr()
      }]);

      const oIns = await db.query(
        `INSERT INTO orders (order_no, customer_id, garment, quantity, rate, total, paid, delivery_date, status, measurements, design_images, notes, booked_by_worker, stage_history)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
        [orderNo, customerId, garment, qty, rate, total, advance, delivery, initialStatus, mJson, imgsJson, notes, workerName, stageHistory]
      );
      const orderId = oIns.rows[0].id;

      if (advance > 0 && !isPendingAdmin) {
        await db.query(
          'INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at) VALUES ($1,$2,$3,$4,$5,$6)',
          [orderId, customerId, advance, 'Cash', `Advance payment (by ${workerName})`, todayStr()]
        );
      }

      return sendJson(res, {
        ok: true,
        id: orderId,
        orderNo,
        customerId,
        pendingAdmin: isPendingAdmin,
        trackPath: `track.php?order=${encodeURIComponent(orderNo)}`
      });
    }

    if (action === 'worker_update_stage') {
      const id = parseInt(body.id || 0, 10) || 0;
      const workerName = String(body.workerName || '').trim();
      const stage = String(body.stage || '').trim();
      const allowed = ['Booked', 'Start', 'Cutting', 'Stitching', 'Press', 'Ready for Collect', 'Delivered'];
      if (id <= 0) return sendJson(res, { ok: false, error: 'Invalid order ID' }, 422);
      if (!workerName) return sendJson(res, { ok: false, error: 'Worker name is required' }, 422);
      if (!allowed.includes(stage)) return sendJson(res, { ok: false, error: 'Invalid stage' }, 422);

      const ex = await db.query('SELECT stage_history FROM orders WHERE id = $1 LIMIT 1', [id]);
      if (!ex.rows[0]) return sendJson(res, { ok: false, error: 'Order not found' }, 404);
      const history = decodeJson(ex.rows[0].stage_history, []);
      history.push({ stage, worker: workerName, time: nowTimeStr() });

      const publicComment = body.publicComment !== undefined ? String(body.publicComment).trim() : null;
      if (publicComment !== null) {
        await db.query(
          'UPDATE orders SET status = $1, assigned_worker = $2, stage_history = $3, public_comment = $4 WHERE id = $5',
          [stage, workerName, JSON.stringify(history), publicComment, id]
        );
      } else {
        await db.query(
          'UPDATE orders SET status = $1, assigned_worker = $2, stage_history = $3 WHERE id = $4',
          [stage, workerName, JSON.stringify(history), id]
        );
      }
      return sendJson(res, { ok: true, stage, worker: workerName, stageHistory: history });
    }

    if (action === 'admin_approve_order') {
      if (!(await requireAdmin(db, req, res))) return;
      const id = parseInt(body.id || 0, 10) || 0;
      const garment = String(body.item || 'Shalwar Kameez').trim() || 'Shalwar Kameez';
      const qty = Math.max(1, parseInt(body.qty || 1, 10) || 1);
      const total = Math.max(0, Number(body.total || 0) || 0);
      const advance = Math.max(0, Number(body.advance || 0) || 0);
      const rate = qty > 0 ? Math.round((total / qty) * 100) / 100 : total;
      const delivery = String(body.delivery || '').trim() || null;
      const notes = String(body.notes || '').trim();

      if (id <= 0 || total <= 0) {
        return sendJson(res, { ok: false, error: 'Valid order and Total Payment (> 0) are required' }, 422);
      }
      const ex = await db.query('SELECT id, order_no, customer_id, measurements, design_images, stage_history FROM orders WHERE id = $1 LIMIT 1', [id]);
      const existing = ex.rows[0];
      if (!existing) return sendJson(res, { ok: false, error: 'Order not found' }, 404);

      const mJson = body.measurements ? JSON.stringify(cleanMeasurements(body.measurements)) : existing.measurements;
      let imgsJson = existing.design_images || null;
      if (Array.isArray(body.designImages)) {
        const cleanImgs = body.designImages.slice(0, 4).filter(x => typeof x === 'string' && x.startsWith('data:image/') && x.length < 1500000);
        imgsJson = cleanImgs.length ? JSON.stringify(cleanImgs) : null;
      }
      const history = decodeJson(existing.stage_history, []);
      history.push({ stage: 'Booked (Approved by Admin)', worker: 'Admin', time: nowTimeStr() });

      await db.query(
        `UPDATE orders
         SET garment = $1, quantity = $2, rate = $3, total = $4, paid = $5,
             delivery_date = $6, measurements = $7, design_images = $8, notes = $9, status = 'Booked', stage_history = $10
         WHERE id = $11`,
        [garment, qty, rate, total, advance, delivery, mJson, imgsJson, notes, JSON.stringify(history), id]
      );
      if (body.measurements) {
        await db.query('UPDATE customers SET measurements = $1 WHERE id = $2', [mJson, existing.customer_id]);
      }
      if (advance > 0) {
        await db.query(
          'INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, existing.customer_id, advance, 'Cash', 'Advance payment (Admin Approved)', todayStr()]
        );
      }
      return sendJson(res, { ok: true, id, orderNo: existing.order_no });
    }

    if (action === 'delete_customer') {
      if (!(await requireAdmin(db, req, res))) return;
      const id = parseInt(body.id || 0, 10) || 0;
      if (id <= 0) return sendJson(res, { ok: false, error: 'Invalid customer ID' }, 422);
      await db.query('DELETE FROM customers WHERE id = $1', [id]);
      return sendJson(res, { ok: true });
    }

    if (action === 'update_order') {
      if (!(await requireAdmin(db, req, res))) return;
      const id = parseInt(body.id || 0, 10) || 0;
      if (id <= 0) return sendJson(res, { ok: false, error: 'Invalid order ID' }, 422);
      if (body.status) {
        await db.query('UPDATE orders SET status = $1 WHERE id = $2', [String(body.status).trim(), id]);
      }
      return sendJson(res, { ok: true });
    }

    if (action === 'delete_order') {
      if (!(await requireAdmin(db, req, res))) return;
      const id = parseInt(body.id || 0, 10) || 0;
      if (id <= 0) return sendJson(res, { ok: false, error: 'Invalid order ID' }, 422);
      await db.query('DELETE FROM payments WHERE order_id = $1', [id]);
      await db.query('DELETE FROM orders WHERE id = $1', [id]);
      return sendJson(res, { ok: true });
    }

    if (action === 'save_payment') {
      if (!(await requireAdmin(db, req, res))) return;
      const customerId = parseInt(body.customerId || 0, 10) || 0;
      const orderId = body.orderId ? (parseInt(body.orderId, 10) || null) : null;
      const amount = Number(body.amount || 0) || 0;
      const note = String(body.note || '').trim();
      const paidAt = String(body.date || todayStr()).trim() || todayStr();
      if (customerId <= 0 || amount <= 0) {
        return sendJson(res, { ok: false, error: 'Customer and valid amount are required' }, 422);
      }
      const pIns = await db.query(
        'INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [orderId, customerId, amount, 'Cash', note, paidAt]
      );
      if (orderId) {
        await db.query('UPDATE orders SET paid = paid + $1 WHERE id = $2', [amount, orderId]);
      }
      return sendJson(res, { ok: true, id: pIns.rows[0].id });
    }

    if (action === 'delete_payment') {
      if (!(await requireAdmin(db, req, res))) return;
      const id = parseInt(body.id || 0, 10) || 0;
      if (id <= 0) return sendJson(res, { ok: false, error: 'Invalid payment ID' }, 422);
      const r = await db.query('SELECT order_id, amount FROM payments WHERE id = $1 LIMIT 1', [id]);
      if (r.rows[0]) {
        await db.query('DELETE FROM payments WHERE id = $1', [id]);
        if (r.rows[0].order_id) {
          await db.query('UPDATE orders SET paid = GREATEST(0, paid - $1) WHERE id = $2', [Number(r.rows[0].amount), r.rows[0].order_id]);
        }
      }
      return sendJson(res, { ok: true });
    }

    if (action === 'save_expense') {
      if (!(await requireAdmin(db, req, res))) return;
      const title = String(body.description || '').trim();
      const amount = Number(body.amount || 0) || 0;
      const date = String(body.date || todayStr()).trim() || todayStr();
      if (!title || amount <= 0) return sendJson(res, { ok: false, error: 'Description and valid amount are required' }, 422);
      const r = await db.query(
        'INSERT INTO expenses (title, amount, category, expense_date) VALUES ($1,$2,$3,$4) RETURNING id',
        [title, amount, 'General', date]
      );
      return sendJson(res, { ok: true, id: r.rows[0].id });
    }

    if (action === 'delete_expense') {
      if (!(await requireAdmin(db, req, res))) return;
      const id = parseInt(body.id || 0, 10) || 0;
      if (id <= 0) return sendJson(res, { ok: false, error: 'Invalid expense ID' }, 422);
      await db.query('DELETE FROM expenses WHERE id = $1', [id]);
      return sendJson(res, { ok: true });
    }

    if (action === 'sync_batch') {
      const ops = Array.isArray(body.operations) ? body.operations : [];
      const syncedIds = [];
      const errors = [];

      for (const op of ops) {
        const opId = String(op.opId || '');
        const opAction = String(op.action || '');
        const p = op.payload && typeof op.payload === 'object' ? op.payload : {};

        try {
          if (opAction === 'worker_book_order') {
            const orderNo = String(p.orderNo || '').trim() || generateOrderNo();
            const dup = await db.query('SELECT id FROM orders WHERE order_no = $1 LIMIT 1', [orderNo]);
            if (dup.rows[0]) { syncedIds.push(opId); continue; }

            const workerName = String(p.workerName || 'Worker').trim() || 'Worker';
            let custId = parseInt(p.customerId || 0, 10) || 0;
            const phone = String(p.phone || '').trim();
            const custName = String(p.customerName || 'Customer').trim() || 'Customer';
            const mJson = JSON.stringify(cleanMeasurements(p.measurements));
            const notes = String(p.notes || '').trim();

            let resolvedCust = 0;
            if (custId > 0) {
              const c = await db.query('SELECT id FROM customers WHERE id = $1 LIMIT 1', [custId]);
              if (c.rows[0]) resolvedCust = custId;
            }
            if (resolvedCust <= 0 && phone) {
              const c = await db.query('SELECT id FROM customers WHERE phone = $1 ORDER BY id DESC LIMIT 1', [phone]);
              if (c.rows[0]) resolvedCust = c.rows[0].id;
            }
            if (resolvedCust > 0) {
              await db.query('UPDATE customers SET measurements = $1, notes = COALESCE(NULLIF($2, \'\'), notes) WHERE id = $3', [mJson, notes, resolvedCust]);
            } else {
              const cIns = await db.query('INSERT INTO customers (name, phone, measurements, notes, created_by_worker) VALUES ($1,$2,$3,$4,$5) RETURNING id', [custName, phone, mJson, notes, workerName]);
              resolvedCust = cIns.rows[0].id;
            }

            const total = Math.max(0, Number(p.total || 0) || 0);
            const advance = Math.max(0, Number(p.advance || 0) || 0);
            const qty = Math.max(1, parseInt(p.qty || 1, 10) || 1);
            const rate = qty > 0 ? Math.round((total / qty) * 100) / 100 : total;
            const isPending = total <= 0;
            const hist = JSON.stringify([{ stage: isPending ? 'Pending Admin (Synced)' : 'Booked (Synced)', worker: workerName, time: p.createdTime || nowTimeStr() }]);

            const syncImgs = Array.isArray(p.designImages)
              ? p.designImages.slice(0, 4).filter(x => typeof x === 'string' && x.startsWith('data:image/') && x.length < 1500000)
              : [];
            const syncImgsJson = syncImgs.length ? JSON.stringify(syncImgs) : null;

            const oIns = await db.query(
              `INSERT INTO orders (order_no, customer_id, garment, quantity, rate, total, paid, delivery_date, status, measurements, design_images, notes, booked_by_worker, stage_history)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
              [orderNo, resolvedCust, String(p.item || 'Shalwar Kameez'), qty, rate, total, advance, p.delivery || null, isPending ? 'Pending Admin' : 'Booked', mJson, syncImgsJson, notes, workerName, hist]
            );
            if (advance > 0 && !isPending) {
              await db.query(
                'INSERT INTO payments (client_uid, order_id, customer_id, amount, method, notes, paid_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (client_uid) DO NOTHING',
                [`adv_${orderNo}`, oIns.rows[0].id, resolvedCust, advance, 'Cash', 'Advance payment (Synced)', todayStr()]
              );
            }
            syncedIds.push(opId);
          } else if (opAction === 'worker_update_stage') {
            const orderNo = String(p.orderNo || '').trim();
            const r = orderNo
              ? await db.query('SELECT id, stage_history FROM orders WHERE order_no = $1 LIMIT 1', [orderNo])
              : await db.query('SELECT id, stage_history FROM orders WHERE id = $1 LIMIT 1', [parseInt(p.id || 0, 10) || 0]);
            if (r.rows[0]) {
              const hist = decodeJson(r.rows[0].stage_history, []);
              hist.push({ stage: String(p.stage || 'Start'), worker: String(p.workerName || 'Worker'), time: p.time || nowTimeStr() });
              await db.query(
                'UPDATE orders SET status = $1, assigned_worker = $2, stage_history = $3, public_comment = COALESCE($4, public_comment) WHERE id = $5',
                [String(p.stage || 'Start'), String(p.workerName || 'Worker'), JSON.stringify(hist), p.publicComment ?? null, r.rows[0].id]
              );
            }
            syncedIds.push(opId);
          } else if (opAction === 'admin_approve_order') {
            const orderNo = String(p.orderNo || '').trim();
            const r = orderNo
              ? await db.query('SELECT * FROM orders WHERE order_no = $1 LIMIT 1', [orderNo])
              : await db.query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [parseInt(p.id || 0, 10) || 0]);
            if (r.rows[0] && r.rows[0].status === 'Pending Admin') {
              const row = r.rows[0];
              const total = Math.max(0, Number(p.total || 0) || 0);
              const advance = Math.max(0, Number(p.advance || 0) || 0);
              const qty = Math.max(1, parseInt(p.qty || 1, 10) || 1);
              const mJson = p.measurements ? JSON.stringify(cleanMeasurements(p.measurements)) : row.measurements;
              const hist = decodeJson(row.stage_history, []);
              hist.push({ stage: 'Booked (Admin Approved - Synced)', worker: 'Admin', time: nowTimeStr() });
              await db.query(
                `UPDATE orders SET garment=$1, quantity=$2, rate=$3, total=$4, paid=$5, delivery_date=$6, measurements=$7, notes=$8, status='Booked', stage_history=$9 WHERE id=$10`,
                [String(p.item || row.garment), qty, total / qty, total, advance, p.delivery || null, mJson, String(p.notes || ''), JSON.stringify(hist), row.id]
              );
              if (advance > 0) {
                await db.query(
                  'INSERT INTO payments (client_uid, order_id, customer_id, amount, method, notes, paid_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (client_uid) DO NOTHING',
                  [`approve_${row.order_no}`, row.id, row.customer_id, advance, 'Cash', 'Advance payment (Admin Approved)', todayStr()]
                );
              }
            }
            syncedIds.push(opId);
          } else if (opAction === 'save_payment') {
            const uid = String(p.clientUid || opId);
            const amount = Number(p.amount || 0) || 0;
            let orderId = parseInt(p.orderId || 0, 10) || null;
            let custId = parseInt(p.customerId || 0, 10) || 0;
            if (p.orderNo) {
              const o = await db.query('SELECT id, customer_id FROM orders WHERE order_no = $1 LIMIT 1', [String(p.orderNo)]);
              if (o.rows[0]) { orderId = o.rows[0].id; custId = o.rows[0].customer_id; }
            }
            if (custId <= 0 && p.customerPhone) {
              const c = await db.query('SELECT id FROM customers WHERE phone = $1 ORDER BY id DESC LIMIT 1', [String(p.customerPhone)]);
              if (c.rows[0]) custId = c.rows[0].id;
            }
            if (custId > 0 && amount > 0) {
              const ins = await db.query(
                'INSERT INTO payments (client_uid, order_id, customer_id, amount, method, notes, paid_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (client_uid) DO NOTHING RETURNING id',
                [uid, orderId, custId, amount, 'Cash', String(p.note || 'Synced payment'), String(p.date || todayStr())]
              );
              if (ins.rows[0] && orderId) {
                await db.query('UPDATE orders SET paid = paid + $1 WHERE id = $2', [amount, orderId]);
              }
            }
            syncedIds.push(opId);
          } else if (opAction === 'save_expense') {
            const uid = String(p.clientUid || opId);
            if (p.description && Number(p.amount) > 0) {
              await db.query(
                'INSERT INTO expenses (client_uid, title, amount, category, expense_date) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (client_uid) DO NOTHING',
                [uid, String(p.description), Number(p.amount), 'General', String(p.date || todayStr())]
              );
            }
            syncedIds.push(opId);
          } else if (opAction === 'update_order') {
            if (p.orderNo && p.status) {
              await db.query('UPDATE orders SET status = $1 WHERE order_no = $2', [String(p.status), String(p.orderNo)]);
            } else if (p.id && p.status) {
              await db.query('UPDATE orders SET status = $1 WHERE id = $2', [String(p.status), parseInt(p.id, 10)]);
            }
            syncedIds.push(opId);
          } else {
            syncedIds.push(opId);
          }
        } catch (opErr) {
          errors.push({ opId, error: opErr.message });
        }
      }

      return sendJson(res, { ok: true, syncedCount: syncedIds.length, syncedIds, errors });
    }

    return sendJson(res, { ok: false, error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    return sendJson(res, { ok: false, error: err.message || 'Server error' }, 500);
  }
};
