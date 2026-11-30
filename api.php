<?php
define('TAILORPRO_API', true);
ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
require_once __DIR__ . '/config.php';

$pdo->exec(
    'CREATE TABLE IF NOT EXISTS user_sessions (
        token VARCHAR(64) PRIMARY KEY,
        user_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
);

function respond(array $data, int $code = 200): void {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function readJsonBody(): array {
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        return $_POST;
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : $_POST;
}

function generateOrderNo(): string {
    return 'TP-' . date('ymd') . '-' . strtoupper(substr(bin2hex(random_bytes(3)), 0, 5));
}

function getShopSettings(PDO $pdo): array {
    $shop = $pdo->query('SELECT * FROM shop_settings WHERE id = 1')->fetch();
    if (!$shop) {
        return [
            'shop_name' => 'TailorPro PK',
            'tagline' => 'Master Tailors & Bespoke Stitching',
            'phone' => '0300-1234567',
            'address' => 'Shop #12, Main Market, Gulberg',
            'location' => 'Lahore, Pakistan',
            'logo_text' => '✂',
        ];
    }
    return $shop;
}

function getAuthState(PDO $pdo): array {
    $token = $_COOKIE['tailorpro_token'] ?? '';
    if ($token !== '') {
        $stmt = $pdo->prepare(
            'SELECT u.id, u.username, u.role, u.full_name
             FROM user_sessions s
             JOIN users u ON u.id = s.user_id
             WHERE s.token = ? LIMIT 1'
        );
        $stmt->execute([$token]);
        $user = $stmt->fetch();
        if ($user) {
            return [
                'loggedIn' => true,
                'role' => $user['role'] ?? 'admin',
                'username' => $user['username'] ?? 'admin',
                'fullName' => $user['full_name'] ?? 'Shop Admin',
            ];
        }
    }
    return [
        'loggedIn' => false,
        'role' => null,
        'username' => null,
        'fullName' => null,
    ];
}

function requireAdmin(PDO $pdo): void {
    $auth = getAuthState($pdo);
    if (!$auth['loggedIn']) {
        respond(['ok' => false, 'error' => 'Admin login required'], 401);
    }
}

function decodeJsonField(?string $raw, $fallback = []) {
    if ($raw === null || trim($raw) === '') {
        return $fallback;
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : $fallback;
}

$action = $_GET['action'] ?? $_POST['action'] ?? '';
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {
    if ($action === 'public_info' && $method === 'GET') {
        respond([
            'ok' => true,
            'shop' => getShopSettings($pdo),
            'auth' => getAuthState($pdo),
        ]);
    }

    if ($action === 'track' && $method === 'GET') {
        $orderNo = trim((string)($_GET['order'] ?? ''));
        if ($orderNo === '') {
            respond(['ok' => false, 'error' => 'Order number is required'], 400);
        }
        $stmt = $pdo->prepare(
            'SELECT o.*, c.name AS customer_name, c.phone AS customer_phone
             FROM orders o
             JOIN customers c ON c.id = o.customer_id
             WHERE o.order_no = ? LIMIT 1'
        );
        $stmt->execute([$orderNo]);
        $order = $stmt->fetch();
        if (!$order) {
            respond(['ok' => false, 'error' => 'Order not found'], 404);
        }
        $order['measurements'] = decodeJsonField($order['measurements'], []);
        $order['design_images'] = decodeJsonField($order['design_images'] ?? null, []);
        $order['stage_history'] = decodeJsonField($order['stage_history'], []);
        respond([
            'ok' => true,
            'shop' => getShopSettings($pdo),
            'order' => $order,
        ]);
    }

    if ($action === 'bootstrap' && $method === 'GET') {
        $auth = getAuthState($pdo);
        $isAdmin = $auth['loggedIn'];

        $customersRaw = $pdo->query(
            'SELECT id, name, phone, address, measurements, notes, created_by_worker AS createdByWorker, DATE(created_at) AS created
             FROM customers ORDER BY id DESC'
        )->fetchAll();
        $customers = array_map(function ($row) {
            $row['measurements'] = decodeJsonField($row['measurements'], []);
            return $row;
        }, $customersRaw);

        $ordersRaw = $pdo->query(
            'SELECT id, order_no AS orderNo, customer_id AS customerId, garment AS item,
                    quantity AS qty, rate, total, paid, delivery_date AS delivery,
                    status, measurements, design_images AS designImages, notes,
                    booked_by_worker AS bookedByWorker,
                    assigned_worker AS assignedWorker,
                    stage_history AS stageHistory,
                    public_comment AS publicComment,
                    internal_note AS internalNote,
                    DATE(created_at) AS created
             FROM orders ORDER BY id DESC'
        )->fetchAll();
        $orders = array_map(function ($row) {
            $row['measurements'] = decodeJsonField($row['measurements'], []);
            $row['designImages'] = decodeJsonField($row['designImages'] ?? null, []);
            $row['stageHistory'] = decodeJsonField($row['stageHistory'], []);
            return $row;
        }, $ordersRaw);

        $payments = [];
        $expenses = [];
        if ($isAdmin) {
            $payments = $pdo->query(
                'SELECT p.id, p.order_id AS orderId, o.order_no AS orderNo,
                        p.customer_id AS customerId, p.amount, p.method, p.notes AS note,
                        p.paid_at AS date
                 FROM payments p
                 LEFT JOIN orders o ON o.id = p.order_id
                 ORDER BY p.id DESC'
            )->fetchAll();

            $expenses = $pdo->query(
                'SELECT id, title AS description, amount, category, notes, expense_date AS date
                 FROM expenses ORDER BY id DESC'
            )->fetchAll();
        }

        respond([
            'ok' => true,
            'database' => $db,
            'shop' => getShopSettings($pdo),
            'auth' => $auth,
            'customers' => $customers,
            'orders' => $orders,
            'payments' => $payments,
            'expenses' => $expenses,
        ]);
    }

    if ($method !== 'POST') {
        respond(['ok' => false, 'error' => 'Method not allowed'], 405);
    }

    $body = readJsonBody();

    if ($action === 'admin_login') {
        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        if ($username === '' || $password === '') {
            respond(['ok' => false, 'error' => 'Username and password are required'], 422);
        }
        $stmt = $pdo->prepare('SELECT * FROM users WHERE username = ? LIMIT 1');
        $stmt->execute([$username]);
        $user = $stmt->fetch();
        if (!$user || !password_verify($password, $user['password_hash'])) {
            respond(['ok' => false, 'error' => 'Invalid username or password'], 401);
        }
        $token = bin2hex(random_bytes(24));
        $pdo->prepare('INSERT INTO user_sessions (token, user_id) VALUES (?, ?)')->execute([$token, (int)$user['id']]);
        setcookie('tailorpro_token', $token, [
            'expires' => time() + 86400 * 7,
            'path' => '/',
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        $_COOKIE['tailorpro_token'] = $token;
        respond(['ok' => true, 'auth' => getAuthState($pdo)]);
    }

    if ($action === 'logout') {
        $token = $_COOKIE['tailorpro_token'] ?? '';
        if ($token !== '') {
            $pdo->prepare('DELETE FROM user_sessions WHERE token = ?')->execute([$token]);
        }
        setcookie('tailorpro_token', '', time() - 3600, '/');
        unset($_COOKIE['tailorpro_token']);
        respond(['ok' => true, 'auth' => getAuthState($pdo)]);
    }

    if ($action === 'save_shop_settings') {
        requireAdmin($pdo);
        $shopName = trim((string)($body['shop_name'] ?? 'TailorPro PK'));
        $tagline = trim((string)($body['tagline'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $address = trim((string)($body['address'] ?? ''));
        $location = trim((string)($body['location'] ?? ''));
        $logoText = trim((string)($body['logo_text'] ?? '✂'));

        $stmt = $pdo->prepare(
            'INSERT INTO shop_settings (id, shop_name, tagline, phone, address, location, logo_text)
             VALUES (1, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               shop_name = VALUES(shop_name),
               tagline = VALUES(tagline),
               phone = VALUES(phone),
               address = VALUES(address),
               location = VALUES(location),
               logo_text = VALUES(logo_text)'
        );
        $stmt->execute([$shopName ?: 'TailorPro PK', $tagline, $phone, $address, $location, $logoText ?: '✂']);
        respond(['ok' => true, 'shop' => getShopSettings($pdo)]);
    }

    if ($action === 'worker_book_order') {
        $workerName = trim((string)($body['workerName'] ?? ''));
        $customerId = (int)($body['customerId'] ?? 0);
        $customerName = trim((string)($body['customerName'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $garment = trim((string)($body['item'] ?? 'Shalwar Kameez'));
        $qty = max(1, (int)($body['qty'] ?? 1));
        $total = max(0, (float)($body['total'] ?? 0));
        $advance = max(0, (float)($body['advance'] ?? 0));
        $rate = $qty > 0 ? round($total / $qty, 2) : $total;
        $delivery = trim((string)($body['delivery'] ?? ''));
        $deliveryDate = $delivery !== '' ? $delivery : null;
        $notes = trim((string)($body['notes'] ?? ''));

        $measurements = is_array($body['measurements'] ?? null) ? $body['measurements'] : [];
        $cleanMeasurements = [];
        foreach (['lambai', 'teera', 'chest', 'waist', 'hip', 'shoulder', 'sleeve', 'collar', 'shalwar_length', 'shalwar_paincha', 'silai'] as $k) {
            $cleanMeasurements[$k] = trim((string)($measurements[$k] ?? ''));
        }
        $measurementsJson = json_encode($cleanMeasurements, JSON_UNESCAPED_UNICODE);

        $rawImages = is_array($body['designImages'] ?? null) ? $body['designImages'] : [];
        $cleanImages = [];
        foreach (array_slice($rawImages, 0, 4) as $img) {
            if (is_string($img) && strpos($img, 'data:image/') === 0 && strlen($img) < 1500000) {
                $cleanImages[] = $img;
            }
        }
        $designImagesJson = !empty($cleanImages) ? json_encode($cleanImages, JSON_UNESCAPED_UNICODE) : null;

        if ($workerName === '') {
            respond(['ok' => false, 'error' => 'Worker name is required'], 422);
        }
        if ($customerId <= 0 && ($customerName === '' || $phone === '')) {
            respond(['ok' => false, 'error' => 'Customer name and mobile number are required'], 422);
        }

        $pdo->beginTransaction();

        if ($customerId > 0) {
            $cStmt = $pdo->prepare('UPDATE customers SET name = COALESCE(NULLIF(?, ""), name), phone = COALESCE(NULLIF(?, ""), phone), measurements = ?, notes = COALESCE(NULLIF(?, ""), notes) WHERE id = ?');
            $cStmt->execute([$customerName, $phone, $measurementsJson, $notes, $customerId]);
        } else {
            $cStmt = $pdo->prepare('INSERT INTO customers (name, phone, measurements, notes, created_by_worker) VALUES (?, ?, ?, ?, ?)');
            $cStmt->execute([$customerName, $phone, $measurementsJson, $notes, $workerName]);
            $customerId = (int)$pdo->lastInsertId();
        }

        $orderNo = trim((string)($body['orderNo'] ?? ''));
        if ($orderNo === '') {
            $orderNo = generateOrderNo();
        }
        $isPendingAdmin = ($total <= 0);
        $initialStatus = $isPendingAdmin ? 'Pending Admin' : 'Booked';
        $stageHistory = [[
            'stage' => $isPendingAdmin ? 'Pending Admin (Payment Needed)' : 'Booked',
            'worker' => $workerName,
            'time' => date('Y-m-d H:i'),
        ]];
        $stageHistoryJson = json_encode($stageHistory, JSON_UNESCAPED_UNICODE);

        $oStmt = $pdo->prepare(
            'INSERT INTO orders (order_no, customer_id, garment, quantity, rate, total, paid, delivery_date, status, measurements, design_images, notes, booked_by_worker, stage_history)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $oStmt->execute([
            $orderNo,
            $customerId,
            $garment ?: 'Shalwar Kameez',
            $qty,
            $rate,
            $total,
            $advance,
            $deliveryDate,
            $initialStatus,
            $measurementsJson,
            $designImagesJson,
            $notes,
            $workerName,
            $stageHistoryJson,
        ]);
        $orderId = (int)$pdo->lastInsertId();

        if ($advance > 0 && !$isPendingAdmin) {
            $pStmt = $pdo->prepare(
                'INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at)
                 VALUES (?, ?, ?, ?, ?, ?)'
            );
            $pStmt->execute([$orderId, $customerId, $advance, 'Cash', 'Advance payment (by ' . $workerName . ')', date('Y-m-d')]);
        }

        $pdo->commit();
        respond([
            'ok' => true,
            'id' => $orderId,
            'orderNo' => $orderNo,
            'customerId' => $customerId,
            'pendingAdmin' => $isPendingAdmin,
            'trackPath' => 'track.php?order=' . urlencode($orderNo),
        ]);
    }

    if ($action === 'admin_approve_order') {
        requireAdmin($pdo);
        $id = (int)($body['id'] ?? 0);
        $garment = trim((string)($body['item'] ?? 'Shalwar Kameez'));
        $qty = max(1, (int)($body['qty'] ?? 1));
        $total = max(0, (float)($body['total'] ?? 0));
        $advance = max(0, (float)($body['advance'] ?? 0));
        $rate = $qty > 0 ? round($total / $qty, 2) : $total;
        $delivery = trim((string)($body['delivery'] ?? ''));
        $deliveryDate = $delivery !== '' ? $delivery : null;
        $notes = trim((string)($body['notes'] ?? ''));
        $measurements = is_array($body['measurements'] ?? null) ? $body['measurements'] : null;
        $hasDesignImages = array_key_exists('designImages', $body) && is_array($body['designImages']);

        if ($id <= 0 || $total <= 0) {
            respond(['ok' => false, 'error' => 'Valid order and Total Payment (> 0) are required to approve'], 422);
        }

        $stmt = $pdo->prepare('SELECT id, order_no, customer_id, measurements, design_images, stage_history FROM orders WHERE id = ? LIMIT 1');
        $stmt->execute([$id]);
        $existing = $stmt->fetch();
        if (!$existing) {
            respond(['ok' => false, 'error' => 'Order not found'], 404);
        }

        $designImagesJson = $existing['design_images'] ?? null;
        if ($hasDesignImages) {
            $cleanImages = [];
            foreach (array_slice($body['designImages'], 0, 4) as $img) {
                if (is_string($img) && strpos($img, 'data:image/') === 0 && strlen($img) < 1500000) {
                    $cleanImages[] = $img;
                }
            }
            $designImagesJson = !empty($cleanImages) ? json_encode($cleanImages, JSON_UNESCAPED_UNICODE) : null;
        }

        $measurementsJson = $existing['measurements'];
        if ($measurements !== null) {
            $cleanMeasurements = [];
            foreach (['lambai', 'teera', 'chest', 'waist', 'hip', 'shoulder', 'sleeve', 'collar', 'shalwar_length', 'shalwar_paincha', 'silai'] as $k) {
                $cleanMeasurements[$k] = trim((string)($measurements[$k] ?? ''));
            }
            $measurementsJson = json_encode($cleanMeasurements, JSON_UNESCAPED_UNICODE);
        }

        $history = decodeJsonField($existing['stage_history'], []);
        $history[] = [
            'stage' => 'Booked (Approved by Admin)',
            'worker' => 'Admin',
            'time' => date('Y-m-d H:i'),
        ];

        $pdo->beginTransaction();
        $pdo->prepare(
            'UPDATE orders
             SET garment = ?, quantity = ?, rate = ?, total = ?, paid = ?, delivery_date = ?, measurements = ?, design_images = ?, notes = ?, status = ?, stage_history = ?
             WHERE id = ?'
        )->execute([
            $garment ?: 'Shalwar Kameez',
            $qty,
            $rate,
            $total,
            $advance,
            $deliveryDate,
            $measurementsJson,
            $designImagesJson,
            $notes,
            'Booked',
            json_encode($history, JSON_UNESCAPED_UNICODE),
            $id,
        ]);

        if ($measurements !== null) {
            $pdo->prepare('UPDATE customers SET measurements = ? WHERE id = ?')
                ->execute([$measurementsJson, (int)$existing['customer_id']]);
        }

        if ($advance > 0) {
            $pdo->prepare(
                'INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at)
                 VALUES (?, ?, ?, ?, ?, ?)'
            )->execute([$id, (int)$existing['customer_id'], $advance, 'Cash', 'Advance payment (Admin Approved)', date('Y-m-d')]);
        }

        $pdo->commit();
        respond(['ok' => true, 'id' => $id, 'orderNo' => $existing['order_no']]);
    }

    if ($action === 'worker_update_stage') {
        $id = (int)($body['id'] ?? 0);
        $workerName = trim((string)($body['workerName'] ?? ''));
        $stage = trim((string)($body['stage'] ?? ''));

        $allowedStages = ['Booked', 'Start', 'Cutting', 'Stitching', 'Press', 'Ready for Collect', 'Delivered'];
        if ($id <= 0) {
            respond(['ok' => false, 'error' => 'Invalid order ID'], 422);
        }
        if ($workerName === '') {
            respond(['ok' => false, 'error' => 'Worker name is required to start or update work'], 422);
        }
        if (!in_array($stage, $allowedStages, true)) {
            respond(['ok' => false, 'error' => 'Invalid stage'], 422);
        }

        $stmt = $pdo->prepare('SELECT stage_history FROM orders WHERE id = ?');
        $stmt->execute([$id]);
        $existing = $stmt->fetch();
        if (!$existing) {
            respond(['ok' => false, 'error' => 'Order not found'], 404);
        }

        $history = decodeJsonField($existing['stage_history'], []);
        $history[] = [
            'stage' => $stage,
            'worker' => $workerName,
            'time' => date('Y-m-d H:i'),
        ];

        $fields = ['status = ?', 'assigned_worker = ?', 'stage_history = ?'];
        $params = [$stage, $workerName, json_encode($history, JSON_UNESCAPED_UNICODE)];

        if (array_key_exists('delivery', $body)) {
            $d = trim((string)$body['delivery']);
            $fields[] = 'delivery_date = ?';
            $params[] = $d !== '' ? $d : null;
        }
        if (array_key_exists('publicComment', $body)) {
            $fields[] = 'public_comment = ?';
            $params[] = trim((string)$body['publicComment']);
        }
        if (array_key_exists('internalNote', $body)) {
            $fields[] = 'internal_note = ?';
            $params[] = trim((string)$body['internalNote']);
        }

        $params[] = $id;
        $uStmt = $pdo->prepare('UPDATE orders SET ' . implode(', ', $fields) . ' WHERE id = ?');
        $uStmt->execute($params);

        respond(['ok' => true, 'stage' => $stage, 'worker' => $workerName, 'stageHistory' => $history]);
    }

    // Admin actions below
    if ($action === 'save_customer') {
        $name = trim((string)($body['name'] ?? ''));
        $phone = trim((string)($body['phone'] ?? ''));
        $address = trim((string)($body['address'] ?? ''));
        $notes = trim((string)($body['notes'] ?? ''));
        $measurements = is_array($body['measurements'] ?? null) ? json_encode($body['measurements'], JSON_UNESCAPED_UNICODE) : null;

        if ($name === '') {
            respond(['ok' => false, 'error' => 'Customer name is required'], 422);
        }

        $stmt = $pdo->prepare('INSERT INTO customers (name, phone, address, measurements, notes) VALUES (?, ?, ?, ?, ?)');
        $stmt->execute([$name, $phone, $address, $measurements, $notes]);
        respond(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
    }

    if ($action === 'delete_customer') {
        requireAdmin($pdo);
        $id = (int)($body['id'] ?? 0);
        if ($id <= 0) respond(['ok' => false, 'error' => 'Invalid customer ID'], 422);
        $pdo->prepare('DELETE FROM customers WHERE id = ?')->execute([$id]);
        respond(['ok' => true]);
    }

    if ($action === 'save_order') {
        requireAdmin($pdo);
        $customerId = (int)($body['customerId'] ?? 0);
        $garment = trim((string)($body['item'] ?? ''));
        $qty = max(1, (int)($body['qty'] ?? 1));
        $total = max(0, (float)($body['total'] ?? 0));
        $advance = max(0, (float)($body['advance'] ?? 0));
        $rate = $qty > 0 ? round($total / $qty, 2) : $total;
        $delivery = trim((string)($body['delivery'] ?? ''));
        $deliveryDate = $delivery !== '' ? $delivery : null;
        $status = trim((string)($body['status'] ?? 'Booked'));
        $notes = trim((string)($body['notes'] ?? ''));

        if ($customerId <= 0 || $garment === '') {
            respond(['ok' => false, 'error' => 'Customer and garment are required'], 422);
        }

        $pdo->beginTransaction();
        $orderNo = generateOrderNo();
        $stageHistory = json_encode([['stage' => $status, 'worker' => 'Admin', 'time' => date('Y-m-d H:i')]], JSON_UNESCAPED_UNICODE);
        $stmt = $pdo->prepare(
            'INSERT INTO orders (order_no, customer_id, garment, quantity, rate, total, paid, delivery_date, status, notes, booked_by_worker, stage_history)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([$orderNo, $customerId, $garment, $qty, $rate, $total, $advance, $deliveryDate, $status, $notes, 'Admin', $stageHistory]);
        $orderId = (int)$pdo->lastInsertId();

        if ($advance > 0) {
            $pdo->prepare('INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$orderId, $customerId, $advance, 'Cash', 'Advance payment', date('Y-m-d')]);
        }

        $pdo->commit();
        respond(['ok' => true, 'id' => $orderId, 'orderNo' => $orderNo]);
    }

    if ($action === 'update_order') {
        requireAdmin($pdo);
        $id = (int)($body['id'] ?? 0);
        if ($id <= 0) respond(['ok' => false, 'error' => 'Invalid order ID'], 422);

        $fields = [];
        $params = [];
        if (isset($body['status'])) {
            $fields[] = 'status = ?';
            $params[] = trim((string)$body['status']);
        }
        if (array_key_exists('delivery', $body)) {
            $d = trim((string)$body['delivery']);
            $fields[] = 'delivery_date = ?';
            $params[] = $d !== '' ? $d : null;
        }
        if (array_key_exists('publicComment', $body)) {
            $fields[] = 'public_comment = ?';
            $params[] = trim((string)$body['publicComment']);
        }
        if (empty($fields)) respond(['ok' => false, 'error' => 'Nothing to update'], 422);

        $params[] = $id;
        $pdo->prepare('UPDATE orders SET ' . implode(', ', $fields) . ' WHERE id = ?')->execute($params);
        respond(['ok' => true]);
    }

    if ($action === 'delete_order') {
        requireAdmin($pdo);
        $id = (int)($body['id'] ?? 0);
        if ($id <= 0) respond(['ok' => false, 'error' => 'Invalid order ID'], 422);
        $pdo->beginTransaction();
        $pdo->prepare('DELETE FROM payments WHERE order_id = ?')->execute([$id]);
        $pdo->prepare('DELETE FROM orders WHERE id = ?')->execute([$id]);
        $pdo->commit();
        respond(['ok' => true]);
    }

    if ($action === 'save_payment') {
        requireAdmin($pdo);
        $customerId = (int)($body['customerId'] ?? 0);
        $orderIdRaw = trim((string)($body['orderId'] ?? ''));
        $orderId = $orderIdRaw !== '' ? (int)$orderIdRaw : null;
        $amount = (float)($body['amount'] ?? 0);
        $methodName = trim((string)($body['method'] ?? 'Cash'));
        $note = trim((string)($body['note'] ?? ''));
        $paidAt = trim((string)($body['date'] ?? date('Y-m-d')));

        if ($customerId <= 0 || $amount <= 0) {
            respond(['ok' => false, 'error' => 'Customer and valid amount are required'], 422);
        }

        $pdo->beginTransaction();
        $pdo->prepare('INSERT INTO payments (order_id, customer_id, amount, method, notes, paid_at) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([$orderId, $customerId, $amount, $methodName ?: 'Cash', $note, $paidAt ?: date('Y-m-d')]);
        $paymentId = (int)$pdo->lastInsertId();

        if ($orderId !== null && $orderId > 0) {
            $pdo->prepare('UPDATE orders SET paid = paid + ? WHERE id = ?')->execute([$amount, $orderId]);
        }
        $pdo->commit();
        respond(['ok' => true, 'id' => $paymentId]);
    }

    if ($action === 'delete_payment') {
        requireAdmin($pdo);
        $id = (int)($body['id'] ?? 0);
        if ($id <= 0) respond(['ok' => false, 'error' => 'Invalid payment ID'], 422);
        $pdo->beginTransaction();
        $rowStmt = $pdo->prepare('SELECT order_id, amount FROM payments WHERE id = ?');
        $rowStmt->execute([$id]);
        $row = $rowStmt->fetch();
        if ($row) {
            $pdo->prepare('DELETE FROM payments WHERE id = ?')->execute([$id]);
            if (!empty($row['order_id'])) {
                $pdo->prepare('UPDATE orders SET paid = GREATEST(0, paid - ?) WHERE id = ?')
                    ->execute([(float)$row['amount'], (int)$row['order_id']]);
            }
        }
        $pdo->commit();
        respond(['ok' => true]);
    }

    if ($action === 'save_expense') {
        requireAdmin($pdo);
        $title = trim((string)($body['description'] ?? ''));
        $amount = (float)($body['amount'] ?? 0);
        $category = trim((string)($body['category'] ?? 'General'));
        $notes = trim((string)($body['notes'] ?? ''));
        $date = trim((string)($body['date'] ?? date('Y-m-d')));
        if ($title === '' || $amount <= 0) {
            respond(['ok' => false, 'error' => 'Description and valid amount are required'], 422);
        }
        $stmt = $pdo->prepare('INSERT INTO expenses (title, amount, category, notes, expense_date) VALUES (?, ?, ?, ?, ?)');
        $stmt->execute([$title, $amount, $category ?: 'General', $notes, $date ?: date('Y-m-d')]);
        respond(['ok' => true, 'id' => (int)$pdo->lastInsertId()]);
    }

    if ($action === 'delete_expense') {
        requireAdmin($pdo);
        $id = (int)($body['id'] ?? 0);
        if ($id <= 0) respond(['ok' => false, 'error' => 'Invalid expense ID'], 422);
        $pdo->prepare('DELETE FROM expenses WHERE id = ?')->execute([$id]);
        respond(['ok' => true]);
    }

    if ($action === 'sync_batch') {
        $ops = is_array($body['operations'] ?? null) ? $body['operations'] : [];
        $syncedIds = [];
        $errors = [];

        foreach ($ops as $op) {
            $opId = (string)($op['opId'] ?? '');
            $opAction = (string)($op['action'] ?? '');
            $p = is_array($op['payload'] ?? null) ? $op['payload'] : [];

            try {
                if ($opAction === 'worker_book_order') {
                    $orderNo = trim((string)($p['orderNo'] ?? '')) ?: generateOrderNo();
                    $dupStmt = $pdo->prepare('SELECT id FROM orders WHERE order_no = ? LIMIT 1');
                    $dupStmt->execute([$orderNo]);
                    if ($dupStmt->fetch()) {
                        $syncedIds[] = $opId;
                        continue;
                    }

                    $workerName = trim((string)($p['workerName'] ?? 'Worker'));
                    $customerId = (int)($p['customerId'] ?? 0);
                    $customerName = trim((string)($p['customerName'] ?? 'Customer'));
                    $phone = trim((string)($p['phone'] ?? ''));
                    $garment = trim((string)($p['item'] ?? 'Shalwar Kameez'));
                    $qty = max(1, (int)($p['qty'] ?? 1));
                    $total = max(0, (float)($p['total'] ?? 0));
                    $advance = max(0, (float)($p['advance'] ?? 0));
                    $rate = $qty > 0 ? round($total / $qty, 2) : $total;
                    $delivery = trim((string)($p['delivery'] ?? ''));
                    $deliveryDate = $delivery !== '' ? $delivery : null;
                    $notes = trim((string)($p['notes'] ?? ''));

                    $measurements = is_array($p['measurements'] ?? null) ? $p['measurements'] : [];
                    $cleanM = [];
                    foreach (['lambai', 'teera', 'chest', 'waist', 'hip', 'shoulder', 'sleeve', 'collar', 'shalwar_length', 'shalwar_paincha', 'silai'] as $k) {
                        $cleanM[$k] = trim((string)($measurements[$k] ?? ''));
                    }
                    $mJson = json_encode($cleanM, JSON_UNESCAPED_UNICODE);

                    $pdo->beginTransaction();
                    $resolvedCustId = 0;
                    if ($customerId > 0) {
                        $chk = $pdo->prepare('SELECT id FROM customers WHERE id = ? LIMIT 1');
                        $chk->execute([$customerId]);
                        if ($chk->fetch()) $resolvedCustId = $customerId;
                    }
                    if ($resolvedCustId <= 0 && $phone !== '') {
                        $chkP = $pdo->prepare('SELECT id FROM customers WHERE phone = ? ORDER BY id DESC LIMIT 1');
                        $chkP->execute([$phone]);
                        $found = $chkP->fetch();
                        if ($found) $resolvedCustId = (int)$found['id'];
                    }
                    if ($resolvedCustId > 0) {
                        $pdo->prepare('UPDATE customers SET measurements = ?, notes = COALESCE(NULLIF(?, ""), notes) WHERE id = ?')
                            ->execute([$mJson, $notes, $resolvedCustId]);
                    } else {
                        $pdo->prepare('INSERT INTO customers (name, phone, measurements, notes, created_by_worker) VALUES (?, ?, ?, ?, ?)')
                            ->execute([$customerName ?: 'Customer', $phone, $mJson, $notes, $workerName]);
                        $resolvedCustId = (int)$pdo->lastInsertId();
                    }

                    $isPendingAdmin = ($total <= 0);
                    $initialStatus = $isPendingAdmin ? 'Pending Admin' : 'Booked';
                    $stageHistory = json_encode([[
                        'stage' => $isPendingAdmin ? 'Pending Admin (Synced from Offline)' : 'Booked (Synced from Offline)',
                        'worker' => $workerName,
                        'time' => (string)($p['createdTime'] ?? date('Y-m-d H:i')),
                    ]], JSON_UNESCAPED_UNICODE);

                    $rawSyncImgs = is_array($p['designImages'] ?? null) ? $p['designImages'] : [];
                    $cleanSyncImgs = [];
                    foreach (array_slice($rawSyncImgs, 0, 4) as $img) {
                        if (is_string($img) && strpos($img, 'data:image/') === 0 && strlen($img) < 1500000) {
                            $cleanSyncImgs[] = $img;
                        }
                    }
                    $syncImgsJson = !empty($cleanSyncImgs) ? json_encode($cleanSyncImgs, JSON_UNESCAPED_UNICODE) : null;

                    $pdo->prepare(
                        'INSERT INTO orders (order_no, customer_id, garment, quantity, rate, total, paid, delivery_date, status, measurements, design_images, notes, booked_by_worker, stage_history)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
                    )->execute([
                        $orderNo, $resolvedCustId, $garment ?: 'Shalwar Kameez', $qty, $rate,
                        $total, $advance, $deliveryDate, $initialStatus, $mJson, $syncImgsJson, $notes, $workerName, $stageHistory
                    ]);
                    $orderId = (int)$pdo->lastInsertId();

                    if ($advance > 0 && !$isPendingAdmin) {
                        $advUid = 'adv_' . $orderNo;
                        $pdo->prepare(
                            'INSERT IGNORE INTO payments (client_uid, order_id, customer_id, amount, method, notes, paid_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?)'
                        )->execute([$advUid, $orderId, $resolvedCustId, $advance, 'Cash', 'Advance payment (Synced)', date('Y-m-d')]);
                    }

                    $pdo->commit();
                    $syncedIds[] = $opId;
                } elseif ($opAction === 'worker_update_stage') {
                    $orderNo = trim((string)($p['orderNo'] ?? ''));
                    $orderId = (int)($p['id'] ?? 0);
                    $workerName = trim((string)($p['workerName'] ?? 'Worker'));
                    $stage = trim((string)($p['stage'] ?? 'Start'));
                    $publicComment = array_key_exists('publicComment', $p) ? trim((string)$p['publicComment']) : null;

                    $row = null;
                    if ($orderNo !== '') {
                        $st = $pdo->prepare('SELECT id, stage_history FROM orders WHERE order_no = ? LIMIT 1');
                        $st->execute([$orderNo]);
                        $row = $st->fetch();
                    }
                    if (!$row && $orderId > 0) {
                        $st = $pdo->prepare('SELECT id, stage_history FROM orders WHERE id = ? LIMIT 1');
                        $st->execute([$orderId]);
                        $row = $st->fetch();
                    }
                    if ($row) {
                        $hist = decodeJsonField($row['stage_history'], []);
                        $hist[] = [
                            'stage' => $stage,
                            'worker' => $workerName,
                            'time' => (string)($p['time'] ?? date('Y-m-d H:i')),
                        ];
                        $sql = 'UPDATE orders SET status = ?, assigned_worker = ?, stage_history = ?' . ($publicComment !== null ? ', public_comment = ?' : '') . ' WHERE id = ?';
                        $params = [$stage, $workerName, json_encode($hist, JSON_UNESCAPED_UNICODE)];
                        if ($publicComment !== null) $params[] = $publicComment;
                        $params[] = (int)$row['id'];
                        $pdo->prepare($sql)->execute($params);
                    }
                    $syncedIds[] = $opId;
                } elseif ($opAction === 'admin_approve_order') {
                    $orderNo = trim((string)($p['orderNo'] ?? ''));
                    $orderId = (int)($p['id'] ?? 0);
                    $row = null;
                    if ($orderNo !== '') {
                        $st = $pdo->prepare('SELECT id, order_no, customer_id, measurements, stage_history FROM orders WHERE order_no = ? LIMIT 1');
                        $st->execute([$orderNo]);
                        $row = $st->fetch();
                    }
                    if (!$row && $orderId > 0) {
                        $st = $pdo->prepare('SELECT id, order_no, customer_id, measurements, stage_history FROM orders WHERE id = ? LIMIT 1');
                        $st->execute([$orderId]);
                        $row = $st->fetch();
                    }
                    if ($row) {
                        $stChk = $pdo->prepare('SELECT status FROM orders WHERE id = ? LIMIT 1');
                        $stChk->execute([(int)$row['id']]);
                        $curStatus = (string)($stChk->fetchColumn() ?: '');
                        if ($curStatus !== 'Pending Admin') {
                            $syncedIds[] = $opId;
                            continue;
                        }
                        $garment = trim((string)($p['item'] ?? 'Shalwar Kameez'));
                        $qty = max(1, (int)($p['qty'] ?? 1));
                        $total = max(0, (float)($p['total'] ?? 0));
                        $advance = max(0, (float)($p['advance'] ?? 0));
                        $rate = $qty > 0 ? round($total / $qty, 2) : $total;
                        $delivery = trim((string)($p['delivery'] ?? ''));
                        $deliveryDate = $delivery !== '' ? $delivery : null;
                        $notes = trim((string)($p['notes'] ?? ''));
                        $mJson = $row['measurements'];
                        if (is_array($p['measurements'] ?? null)) {
                            $cleanM = [];
                            foreach (['lambai', 'teera', 'chest', 'waist', 'hip', 'shoulder', 'sleeve', 'collar', 'shalwar_length', 'shalwar_paincha', 'silai'] as $k) {
                                $cleanM[$k] = trim((string)($p['measurements'][$k] ?? ''));
                            }
                            $mJson = json_encode($cleanM, JSON_UNESCAPED_UNICODE);
                        }
                        $hist = decodeJsonField($row['stage_history'], []);
                        $hist[] = ['stage' => 'Booked (Admin Approved - Synced)', 'worker' => 'Admin', 'time' => date('Y-m-d H:i')];

                        $pdo->beginTransaction();
                        $pdo->prepare(
                            'UPDATE orders SET garment = ?, quantity = ?, rate = ?, total = ?, paid = ?, delivery_date = ?, measurements = ?, notes = ?, status = ?, stage_history = ? WHERE id = ?'
                        )->execute([$garment, $qty, $rate, $total, $advance, $deliveryDate, $mJson, $notes, 'Booked', json_encode($hist, JSON_UNESCAPED_UNICODE), (int)$row['id']]);
                        $pdo->prepare('UPDATE customers SET measurements = ? WHERE id = ?')->execute([$mJson, (int)$row['customer_id']]);
                        if ($advance > 0) {
                            $pdo->prepare('INSERT IGNORE INTO payments (client_uid, order_id, customer_id, amount, method, notes, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                                ->execute(['approve_' . $row['order_no'], (int)$row['id'], (int)$row['customer_id'], $advance, 'Cash', 'Advance payment (Admin Approved)', date('Y-m-d')]);
                        }
                        $pdo->commit();
                    }
                    $syncedIds[] = $opId;
                } elseif ($opAction === 'save_payment') {
                    $uid = trim((string)($p['clientUid'] ?? $opId));
                    $amount = (float)($p['amount'] ?? 0);
                    $date = trim((string)($p['date'] ?? date('Y-m-d')));
                    $note = trim((string)($p['note'] ?? ''));
                    $orderNo = trim((string)($p['orderNo'] ?? ''));
                    $orderId = (int)($p['orderId'] ?? 0);
                    $custId = (int)($p['customerId'] ?? 0);
                    $custPhone = trim((string)($p['customerPhone'] ?? ''));

                    if ($orderNo !== '') {
                        $st = $pdo->prepare('SELECT id, customer_id FROM orders WHERE order_no = ? LIMIT 1');
                        $st->execute([$orderNo]);
                        $orow = $st->fetch();
                        if ($orow) {
                            $orderId = (int)$orow['id'];
                            $custId = (int)$orow['customer_id'];
                        }
                    }
                    if ($custId <= 0 && $custPhone !== '') {
                        $st = $pdo->prepare('SELECT id FROM customers WHERE phone = ? ORDER BY id DESC LIMIT 1');
                        $st->execute([$custPhone]);
                        $crow = $st->fetch();
                        if ($crow) $custId = (int)$crow['id'];
                    }

                    if ($custId > 0 && $amount > 0) {
                        $pdo->beginTransaction();
                        $ins = $pdo->prepare('INSERT IGNORE INTO payments (client_uid, order_id, customer_id, amount, method, notes, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
                        $ins->execute([$uid ?: null, $orderId > 0 ? $orderId : null, $custId, $amount, 'Cash', $note ?: 'Synced payment', $date ?: date('Y-m-d')]);
                        if ($ins->rowCount() > 0 && $orderId > 0) {
                            $pdo->prepare('UPDATE orders SET paid = paid + ? WHERE id = ?')->execute([$amount, $orderId]);
                        }
                        $pdo->commit();
                    }
                    $syncedIds[] = $opId;
                } elseif ($opAction === 'save_expense') {
                    $uid = trim((string)($p['clientUid'] ?? $opId));
                    $desc = trim((string)($p['description'] ?? ''));
                    $amount = (float)($p['amount'] ?? 0);
                    $date = trim((string)($p['date'] ?? date('Y-m-d')));
                    if ($desc !== '' && $amount > 0) {
                        $pdo->prepare('INSERT IGNORE INTO expenses (client_uid, title, amount, category, expense_date) VALUES (?, ?, ?, ?, ?)')
                            ->execute([$uid ?: null, $desc, $amount, 'General', $date ?: date('Y-m-d')]);
                    }
                    $syncedIds[] = $opId;
                } elseif ($opAction === 'update_order') {
                    $orderNo = trim((string)($p['orderNo'] ?? ''));
                    $orderId = (int)($p['id'] ?? 0);
                    $status = trim((string)($p['status'] ?? ''));
                    if ($status !== '') {
                        if ($orderNo !== '') {
                            $pdo->prepare('UPDATE orders SET status = ? WHERE order_no = ?')->execute([$status, $orderNo]);
                        } elseif ($orderId > 0) {
                            $pdo->prepare('UPDATE orders SET status = ? WHERE id = ?')->execute([$status, $orderId]);
                        }
                    }
                    $syncedIds[] = $opId;
                } else {
                    $syncedIds[] = $opId;
                }
            } catch (Throwable $opErr) {
                if ($pdo->inTransaction()) $pdo->rollBack();
                $errors[] = ['opId' => $opId, 'error' => $opErr->getMessage()];
            }
        }

        respond([
            'ok' => true,
            'syncedCount' => count($syncedIds),
            'syncedIds' => $syncedIds,
            'errors' => $errors,
        ]);
    }

    respond(['ok' => false, 'error' => 'Unknown action: ' . $action], 400);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) {
        $pdo->rollBack();
    }
    respond(['ok' => false, 'error' => $e->getMessage()], 500);
}
