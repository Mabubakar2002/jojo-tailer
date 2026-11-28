<?php
// XAMPP MySQL defaults: host=127.0.0.1, user=root, password empty. Update if yours differ.
$host = '127.0.0.1';
$port = '3306';
$db   = 'tailorpro_pk';
$user = 'root';
$pass = '';

try {
    $pdo = new PDO(
        "mysql:host={$host};port={$port};dbname={$db};charset=utf8mb4",
        $user,
        $pass,
        [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]
    );
} catch (Throwable $e) {
    if (defined('TAILORPRO_API')) {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        echo json_encode([
            'ok' => false,
            'error' => 'Database connection failed: ' . $e->getMessage(),
        ]);
        exit;
    }
    http_response_code(500);
    die('Database connection failed. Import schema.sql in MySQL and check config.php. Details: ' . htmlspecialchars($e->getMessage(), ENT_QUOTES, 'UTF-8'));
}
