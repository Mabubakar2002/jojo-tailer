TAILORPRO PK - LOCAL/OFFLINE STARTER

This starter includes local offline storage (IndexedDB), English/Urdu UI toggle,
customers, order booking, order status updates, payments, expenses and customer history.

INSTALL:
1. Extract the TailorProPK folder.
2. For easiest testing, use a local server. In XAMPP, copy folder to htdocs.
3. Open http://localhost/TailorProPK/ in Chrome.
4. On Chrome, optionally install the page as an app (Install app / Add to Home Screen).

IMPORTANT CURRENT LIMITATIONS:
- This starter stores data in the browser/device IndexedDB, not a shared cloud database.
- QR-based public tracking, QR generation/printing, cloud sync, authentication, backup/restore,
  complete measurement forms, and hosting configuration are not yet implemented in this starter.
- Offline local records are browser/device-specific. Clearing browser data can remove records.
- Do not use for real customer records until backup, security and cloud sync are implemented/tested.
- This is a first runnable starter, not a finished production deployment.

Use a local server (XAMPP/Apache or another static local server) rather than file:// URL
for service-worker/PWA compatibility. Service worker installation and offline shell caching
will be added in the next build stage.

WORKER PANEL (prototype update)
- Select Worker Panel from the sidebar.
- Search orders/customer names and phone numbers.
- Worker can update order status and revised delivery date.
- Worker can add customer-visible delay/status comments and separate internal notes.
- WhatsApp button opens a pre-filled message for review and sending.
- Add Customer is available from the worker view.
IMPORTANT: This is a local prototype only. The worker/admin role boundary is not enforced securely; data is stored in the same browser database. Public QR tracking, cloud sync, and server-side login/permissions are not implemented yet.
