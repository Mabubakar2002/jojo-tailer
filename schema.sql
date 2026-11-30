CREATE DATABASE IF NOT EXISTS tailorpro_pk CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE tailorpro_pk;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(30) NOT NULL DEFAULT 'admin',
  full_name VARCHAR(120) DEFAULT 'Admin',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shop_settings (
  id INT PRIMARY KEY,
  shop_name VARCHAR(150) NOT NULL DEFAULT 'TailorPro PK',
  tagline VARCHAR(200) DEFAULT 'Bespoke Gents & Ladies Tailoring',
  phone VARCHAR(40) DEFAULT '0300-1234567',
  address TEXT NULL,
  location VARCHAR(255) DEFAULT 'Main Market, Lahore, Pakistan',
  logo_text VARCHAR(20) DEFAULT '✂',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(150) NOT NULL,
  phone VARCHAR(30) DEFAULT '',
  address TEXT NULL,
  measurements TEXT NULL,
  notes TEXT NULL,
  created_by_worker VARCHAR(120) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_no VARCHAR(30) NOT NULL UNIQUE,
  customer_id INT NOT NULL,
  garment VARCHAR(100) NOT NULL DEFAULT 'Shalwar Kameez',
  quantity INT NOT NULL DEFAULT 1,
  rate DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  paid DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  delivery_date DATE NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'Booked',
  measurements TEXT NULL,
  design_images LONGTEXT NULL,
  notes TEXT NULL,
  booked_by_worker VARCHAR(120) NULL,
  assigned_worker VARCHAR(120) NULL,
  stage_history TEXT NULL,
  public_comment TEXT NULL,
  internal_note TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  client_uid VARCHAR(64) NULL UNIQUE,
  order_id INT NULL,
  customer_id INT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  method VARCHAR(40) DEFAULT 'Cash',
  notes VARCHAR(255) NULL,
  paid_at DATE NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE SET NULL,
  CONSTRAINT fk_payments_customer FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS expenses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  client_uid VARCHAR(64) NULL UNIQUE,
  title VARCHAR(150) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  category VARCHAR(80) DEFAULT 'General',
  notes TEXT NULL,
  expense_date DATE NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO shop_settings (id, shop_name, tagline, phone, address, location, logo_text)
VALUES (1, 'TailorPro PK', 'Master Tailors & Bespoke Stitching', '0300-1234567', 'Shop #12, Main Market, Gulberg', 'Lahore, Pakistan', '✂');
