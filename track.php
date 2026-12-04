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
  <meta name="theme-color" content="#0f172a">
  <?php if ($order): ?><meta http-equiv="refresh" content="10"><?php endif; ?>
  <title>Order Tracking · <?= esc($shop['shop_name']) ?></title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;font-family:Inter,Segoe UI,Arial,sans-serif;background:#f4f6f9;color:#0f172a;min-height:100vh;display:flex;flex-direction:column}
    .wrap{width:min(680px,100%);margin:0 auto;padding:22px 16px 36px;flex:1}
    .shop-card{background:linear-gradient(135deg,#0b1220,#1e293b);color:#fff;border-radius:22px;padding:26px;box-shadow:0 16px 36px rgba(15,23,42,.22);margin-bottom:18px;border:1px solid rgba(198,146,45,.3)}
    .shop-head{display:flex;align-items:center;gap:14px}
    .logo-badge{width:58px;height:58px;border-radius:16px;background:rgba(198,146,45,.2);border:1px solid rgba(198,146,45,.45);color:#f5d58c;display:flex;align-items:center;justify-content:center;font-size:28px;flex-shrink:0}
    .shop-head h1{margin:0;font-size:24px;letter-spacing:-.02em}
    .shop-head p{margin:4px 0 0;color:#cbd5e1;font-size:13px}
    .shop-meta{margin-top:16px;padding-top:14px;border-top:1px solid rgba(255,255,255,.14);display:grid;gap:6px;font-size:13px;color:#e2e8f0}
    .card{background:#fff;border:1px solid #e4e8f0;border-radius:18px;padding:20px;box-shadow:0 4px 16px rgba(15,23,42,.05);margin-bottom:16px}
    .card h2{margin:0 0 14px;font-size:17px;color:#0f172a}
    .search-row{display:flex;gap:8px}
    .search-row input{flex:1;padding:12px 14px;border:1px solid #cbd5e1;border-radius:11px;font:inherit}
    .btn{background:#0f172a;color:#f5d58c;border:0;padding:12px 18px;border-radius:11px;font-weight:700;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;gap:6px}
    .info-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}
    .info-item{background:#f8fafc;border:1px solid #edf1f7;border-radius:12px;padding:12px}
    .info-item small{display:block;color:#64748b;font-size:12px;margin-bottom:4px}
    .info-item strong{font-size:15px;color:#0f172a}
    .status-banner{display:inline-flex;align-items:center;gap:8px;background:#fdf6e7;border:1px solid #f3dfba;color:#a8781f;padding:8px 14px;border-radius:999px;font-weight:700;font-size:14px;margin-bottom:14px}
    .steps{display:grid;gap:12px}
    .step{display:flex;align-items:center;gap:14px;padding:14px;border-radius:14px;border:1px solid #e4e8f0;background:#f8fafc;transition:.2s}
    .step.done{background:#f0fdf4;border-color:#86efac}
    .step.active{background:linear-gradient(135deg,#0f172a,#1e293b);border-color:#c6922d;color:#fff;box-shadow:0 10px 24px rgba(15,23,42,.22)}
    .step-icon{width:40px;height:40px;border-radius:12px;background:#e2e8f0;color:#475569;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:700;flex-shrink:0}
    .step.done .step-icon{background:#15803d;color:#fff}
    .step.active .step-icon{background:#c6922d;color:#fff}
    .step-body{flex:1}
    .step-title{font-weight:700;font-size:15px}
    .step-sub{font-size:12px;opacity:.85;margin-top:3px}
    .step-badge{font-size:12px;font-weight:700;padding:4px 10px;border-radius:999px;background:#eef2f7;color:#334155}
    .step.active .step-badge{background:rgba(198,146,45,.25);color:#f5d58c}
    .note-box{background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:12px;padding:12px 14px;margin-top:14px;font-size:14px}
    .watermark{text-align:center;padding:18px 12px 24px;color:#475569;font-size:13px;border-top:1px solid #e4e8f0;background:#fff}
    .watermark strong{color:#a8781f}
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
    <strong>Developed by AUMIF Developer</strong><br>
    <div style="display:inline-flex;align-items:center;gap:10px;margin-top:6px;flex-wrap:wrap;justify-content:center">
      <a href="tel:+923076996384" style="display:inline-flex;align-items:center;gap:5px;color:#0f172a;text-decoration:none;font-weight:700;background:#f1f5f9;padding:5px 11px;border-radius:999px;font-size:12.5px">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0f172a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>
        +923076996384
      </a>
      <a href="https://wa.me/923076996384" target="_blank" style="display:inline-flex;align-items:center;gap:5px;color:#15803d;text-decoration:none;font-weight:700;background:#dcfce7;padding:5px 11px;border-radius:999px;font-size:12.5px">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="#16a34a"><path d="M20.52 3.48A11.86 11.86 0 0 0 12.05 0C5.5 0 .16 5.33.16 11.89c0 2.1.55 4.14 1.59 5.95L0 24l6.33-1.66a11.84 11.84 0 0 0 5.71 1.46h.01c6.55 0 11.89-5.34 11.89-11.89 0-3.18-1.24-6.16-3.42-8.43zM12.05 21.8h-.01a9.86 9.86 0 0 1-5.03-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.85 9.85 0 0 1-1.51-5.27c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.84 9.84 0 0 1 2.89 7c0 5.45-4.44 9.9-9.88 9.9zm5.42-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.48-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z"/></svg>
        WhatsApp
      </a>
    </div>
  </footer>
</body>
</html>
