<?php
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
require_once __DIR__ . '/config.php';

function esc($s): string {
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

$shop = $pdo->query('SELECT * FROM shop_settings WHERE id = 1')->fetch() ?: [
    'shop_name' => 'TailorPro PK',
    'tagline' => 'Master Tailors & Bespoke Stitching',
    'phone' => '0300-1234567',
    'address' => 'Shop #12, Main Market, Gulberg',
    'location' => 'Lahore, Pakistan',
    'logo_text' => '✂',
];

$orderNo = trim((string)($_GET['order'] ?? ''));
$order = null;
$history = [];

if ($orderNo !== '') {
    $stmt = $pdo->prepare(
        'SELECT o.*, c.name AS customer_name, c.phone AS customer_phone
         FROM orders o
         JOIN customers c ON c.id = o.customer_id
         WHERE o.order_no = ? LIMIT 1'
    );
    $stmt->execute([$orderNo]);
    $order = $stmt->fetch();
    if ($order && !empty($order['stage_history'])) {
        $decoded = json_decode($order['stage_history'], true);
        if (is_array($decoded)) $history = $decoded;
    }
    $designImages = [];
    if ($order && !empty($order['design_images'])) {
        $dImgs = json_decode($order['design_images'], true);
        if (is_array($dImgs)) $designImages = $dImgs;
    }
}

$stages = [
    ['key' => 'Start', 'en' => 'Start', 'ur' => 'کام شروع', 'icon' => '▶'],
    ['key' => 'Cutting', 'en' => 'Cutting', 'ur' => 'کٹنگ', 'icon' => '✂'],
    ['key' => 'Stitching', 'en' => 'Stitching', 'ur' => 'سلائی', 'icon' => '🧵'],
    ['key' => 'Press', 'en' => 'Press', 'ur' => 'استری', 'icon' => '♨'],
    ['key' => 'Ready for Collect', 'en' => 'Ready for Collect', 'ur' => 'تیار برائے وصولی', 'icon' => '✓'],
];

$stageOrder = ['Booked' => -1, 'Start' => 0, 'Cutting' => 1, 'Stitching' => 2, 'Press' => 3, 'Ready for Collect' => 4, 'Ready' => 4, 'Delivered' => 5];
$currentIdx = $order ? ($stageOrder[$order['status']] ?? -1) : -1;

$stageMeta = [];
foreach ($history as $h) {
    if (!empty($h['stage'])) {
        $stageMeta[$h['stage']] = $h;
    }
}
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0f766e">
  <?php if ($order): ?><meta http-equiv="refresh" content="10"><?php endif; ?>
  <title>Order Tracking · <?= esc($shop['shop_name']) ?></title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#f0f5f5;color:#17212b;min-height:100vh;display:flex;flex-direction:column}
    .wrap{width:min(680px,100%);margin:0 auto;padding:20px 16px 36px;flex:1}
    .shop-card{background:linear-gradient(135deg,#0f3d3e,#0f766e);color:#fff;border-radius:20px;padding:24px;box-shadow:0 12px 30px rgba(15,61,62,.2);margin-bottom:18px}
    .shop-head{display:flex;align-items:center;gap:14px}
    .logo-badge{width:56px;height:56px;border-radius:16px;background:rgba(255,255,255,.16);display:flex;align-items:center;justify-content:center;font-size:28px;flex-shrink:0}
    .shop-head h1{margin:0;font-size:24px}
    .shop-head p{margin:4px 0 0;color:#ccfbf1;font-size:13px}
    .shop-meta{margin-top:16px;padding-top:14px;border-top:1px solid rgba(255,255,255,.18);display:grid;gap:6px;font-size:13px;color:#e6fffa}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:20px;box-shadow:0 4px 16px rgba(15,23,42,.05);margin-bottom:16px}
    .card h2{margin:0 0 14px;font-size:17px;color:#0f3d3e}
    .search-row{display:flex;gap:8px}
    .search-row input{flex:1;padding:12px 14px;border:1px solid #cbd5e1;border-radius:11px;font:inherit}
    .btn{background:#0f766e;color:#fff;border:0;padding:12px 18px;border-radius:11px;font-weight:700;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
    .info-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
    .info-item{background:#f8fafc;border:1px solid #edf2f7;border-radius:12px;padding:12px}
    .info-item small{display:block;color:#64748b;font-size:12px;margin-bottom:4px}
    .info-item strong{font-size:15px;color:#0f172a}
    .status-banner{display:inline-flex;align-items:center;gap:8px;background:#ccfbf1;color:#115e59;padding:8px 14px;border-radius:999px;font-weight:700;font-size:14px;margin-bottom:14px}
    .steps{display:grid;gap:12px}
    .step{display:flex;align-items:center;gap:14px;padding:14px;border-radius:14px;border:1px solid #e2e8f0;background:#f8fafc;transition:.2s}
    .step.done{background:#f0fdfa;border-color:#5eead4}
    .step.active{background:#0f766e;border-color:#0f766e;color:#fff;box-shadow:0 8px 20px rgba(15,118,110,.25)}
    .step-icon{width:40px;height:40px;border-radius:12px;background:#e2e8f0;color:#475569;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;flex-shrink:0}
    .step.done .step-icon{background:#0f766e;color:#fff}
    .step.active .step-icon{background:#fff;color:#0f766e}
    .step-body{flex:1}
    .step-title{font-weight:700;font-size:15px}
    .step-sub{font-size:12px;opacity:.8;margin-top:3px}
    .step-badge{font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;background:rgba(15,118,110,.12);color:#0f766e}
    .step.active .step-badge{background:rgba(255,255,255,.22);color:#fff}
    .note-box{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:12px;padding:12px 14px;margin-top:14px;font-size:14px}
    .watermark{text-align:center;padding:18px 12px 24px;color:#475569;font-size:13px;border-top:1px solid #e2e8f0;background:#fff}
    .watermark strong{color:#0f766e}
    @media(max-width:520px){.info-grid{grid-template-columns:1fr}}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="shop-card">
      <div class="shop-head">
        <div class="logo-badge"><?= esc($shop['logo_text'] ?: '✂') ?></div>
        <div>
          <h1><?= esc($shop['shop_name']) ?></h1>
          <p><?= esc($shop['tagline']) ?></p>
        </div>
      </div>
      <div class="shop-meta">
        <div>📞 <strong>Mobile:</strong> <a href="tel:<?= esc($shop['phone']) ?>" style="color:#fff"><?= esc($shop['phone']) ?></a></div>
        <div>📍 <strong>Address:</strong> <?= esc($shop['address']) ?></div>
        <div>🗺 <strong>Location:</strong> <?= esc($shop['location']) ?></div>
      </div>
    </div>

    <?php if (!$order): ?>
      <div class="card">
        <h2>Track Your Suit Order</h2>
        <?php if ($orderNo !== ''): ?>
          <p style="color:#b91c1c;margin-top:0">Order <strong><?= esc($orderNo) ?></strong> not found. Please check your receipt number.</p>
        <?php endif; ?>
        <form class="search-row" method="get" action="track.php">
          <input name="order" value="<?= esc($orderNo) ?>" placeholder="Enter Order No (e.g. TP-261128-XXXXX)" required>
          <button class="btn" type="submit">Track</button>
        </form>
      </div>
    <?php else: ?>
      <?php
        $total = (float)$order['total'];
        $paid = (float)$order['paid'];
        $remaining = max(0, $total - $paid);
      ?>
      <div class="card">
        <div class="status-banner">● Current Status: <?= esc($order['status']) ?></div>
        <h2>Customer & Order Details</h2>
        <div class="info-grid">
          <div class="info-item"><small>Customer Name / کسٹمر</small><strong><?= esc($order['customer_name']) ?></strong></div>
          <div class="info-item"><small>Mobile Number / موبائل</small><strong><?= esc($order['customer_phone']) ?></strong></div>
          <div class="info-item"><small>Order No / آرڈر نمبر</small><strong><?= esc($order['order_no']) ?></strong></div>
          <div class="info-item"><small>Garment / لباس</small><strong><?= esc($order['garment']) ?> × <?= (int)$order['quantity'] ?></strong></div>
          <div class="info-item"><small>Delivery Date / ڈیلیوری تاریخ</small><strong><?= esc($order['delivery_date'] ?: 'To be confirmed') ?></strong></div>
          <div class="info-item"><small>Payment / رقم</small><strong>Total Rs. <?= number_format($total) ?> · Paid Rs. <?= number_format($paid) ?> · Bal Rs. <?= number_format($remaining) ?></strong></div>
          <div class="info-item"><small>Naap Taken By / ناپ لینے والا</small><strong><?= esc($order['booked_by_worker'] ?: 'Shop') ?></strong></div>
          <div class="info-item"><small>Work Started By / سلائی ورکر</small><strong><?= esc($order['assigned_worker'] ?: 'Not started yet') ?></strong></div>
        </div>
        <?php if (!empty($order['public_comment'])): ?>
          <div class="note-box">💬 <strong>Shop Update:</strong> <?= esc($order['public_comment']) ?></div>
        <?php endif; ?>
        <?php if (!empty($designImages)): ?>
          <h2 style="margin-top:18px">Design Reference Images / ڈیزائن تصاویر</h2>
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px">
            <?php foreach ($designImages as $img): ?>
              <a href="<?= esc($img) ?>" target="_blank" style="display:block;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;background:#f8fafc">
                <img src="<?= esc($img) ?>" alt="Design" style="width:100%;height:130px;object-fit:cover;display:block">
              </a>
            <?php endforeach; ?>
          </div>
        <?php endif; ?>
      </div>

      <div class="card">
        <h2>Live Suit Stitching Progress / سلائی اسٹیٹس</h2>
        <div class="steps">
          <?php foreach ($stages as $idx => $st):
            $isDone = $currentIdx > $idx;
            $isActive = $currentIdx === $idx;
            $cls = $isActive ? 'active' : ($isDone ? 'done' : '');
            $meta = $stageMeta[$st['key']] ?? null;
          ?>
            <div class="step <?= $cls ?>">
              <div class="step-icon"><?= $isDone ? '✓' : $st['icon'] ?></div>
              <div class="step-body">
                <div class="step-title"><?= esc($st['en']) ?> · <?= esc($st['ur']) ?></div>
                <div class="step-sub">
                  <?php if ($meta): ?>
                    Updated by <?= esc($meta['worker']) ?> · <?= esc($meta['time']) ?>
                  <?php elseif ($isDone): ?>
                    Completed
                  <?php else: ?>
                    Pending
                  <?php endif; ?>
                </div>
              </div>
              <div class="step-badge"><?= $isActive ? 'In Progress' : ($isDone ? 'Done' : 'Waiting') ?></div>
            </div>
          <?php endforeach; ?>
        </div>
      </div>
    <?php endif; ?>
  </div>

  <footer class="watermark">
    <?= esc($shop['shop_name']) ?> · <?= esc($shop['phone']) ?> · <?= esc($shop['location']) ?><br>
    <span><strong>Developed by AUMIF Developer</strong></span>
  </footer>
</body>
</html>
