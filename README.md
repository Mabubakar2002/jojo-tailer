# TailorPro PK — Tailor Shop Management & Live QR Tracking

A complete, mobile-responsive, offline-first **PHP + MySQL** web application for tailoring shops in Pakistan.

## Features
- **Landing Portal**: Tailor shop logo, address, phone, location, **Admin Portal Login**, and **Worker Portal Access**.
- **Admin Portal**:
  - Complete **Dashboard** with live status breakdown (`Booked`, `Start`, `Cutting`, `Stitching`, `Press`, `Ready for Collect`, `Delivered`).
  - **Payment Alerts** with live notification sound when workers submit measurement forms without payment.
  - **Direct New Order Popup** (old customer lookup + bilingual measurements + instant QR code).
  - **Payments & Khata** with total, advance, remaining balance, customer mobile, search bar, and auto-fill order selection.
  - **Work Demand Analytics** showing most-ordered garments (`Shalwar Kameez`, `Pant Shirt`, `Pent Coat`, `Ladies Suit`, etc.).
  - **Daily, Weekly & Custom Reports** with Print/PDF and CSV export.
  - **WhatsApp Delivery Reminder** & one-click Mark Delivered.
  - **Tailor Shop Settings** (logo, name, tagline, phone, address, location).
- **Worker Panel**:
  - Old customer search & auto-load saved measurements.
  - Bilingual **English / Urdu** measurement form (`Lambai`, `Teera`, `Chest`, `Waist`, `Hip`, `Shoulder`, `Sleeve`, `Collar`, `Shalwar Length`, `Shalwar Paincha`).
  - Separate read-only **Naap Taken By** and **Work Started By** tracking.
  - Tabbed **Customer Orders List** (`Pending / Not Started`, `Started / In Progress`, `Ready for Collect`, `All Orders`) with step-by-step progress buttons.
- **Public Customer QR Tracking (`track.php`)**:
  - Customers scan their receipt QR code from home to see live stitching progress, delivery date, payment summary, and tailor shop details.
- **Offline-First + Auto-Sync to MySQL (`sw.js`)**:
  - Works offline with local storage mirror & sync queue, automatically syncing to MySQL when connection returns.

## Setup (Localhost / XAMPP)
1. Start **MySQL** in XAMPP.
2. Import `schema.sql` into MySQL (`tailorpro_pk` database).
3. Update `config.php` if your MySQL host/user/password differ from XAMPP defaults (`127.0.0.1`, `root`, empty password).
4. Run PHP server or copy into `htdocs`:
   ```bash
   php -S 127.0.0.1:8000
   ```
5. Open `http://127.0.0.1:8000` in your browser.
   - Default Admin login: `admin` / `admin123`

---
**Developed by AUMIF Developer**
