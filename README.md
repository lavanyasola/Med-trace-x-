# Med Trace X — Smart Medicine Discovery, Inventory & Traceability Platform

Centralized healthcare supply-chain platform connecting Indian patients, pharmacies, medicine distributors, and regulatory administrators with batch-level cold-chain telemetry, expiry alerts, and OpenStreetMap store discovery.

## Architecture & Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Recharts, Leaflet (OpenStreetMap), Lucide Icons
- **Backend**: Node.js, Express, WebSockets (`ws`)
- **Database**: PostgreSQL (Cloud SQL) via Drizzle ORM (`src/db/schema.ts`)
- **Authentication**: Firebase Authentication (Google Sign-In + server-side `firebase-admin` verification) with role-based access control (`patient`, `pharmacy`, `distributor`, `admin`)

## Database Tables (`src/db/schema.ts`)

1. `users` — Role-based accounts (`patient`, `pharmacy`, `distributor`, `admin`)
2. `manufacturers` — Licensed pharmaceutical manufacturers
3. `distributors` — Cold-chain and regional distributors
4. `pharmacies` — Registered medical stores with geolocation and verification status
5. `medicines` — Brand & generic catalog with permitted storage temperature corridors
6. `medicine_batches` — Unique batch & QR identifiers, mfg/expiry dates, temperature status, quality clearance, and recall flags
7. `inventory` — Pharmacy-level stock counts, pricing, automatic safety blocks, and soft-delete flag
8. `supply_chain_transfers` — `Manufacturer → Distributor → Pharmacy → Patient` custody timeline
9. `temperature_logs` — IoT / simulated sensor and manual audit temperature history
10. `search_history` — Anonymized patient search demand insights
11. `medicine_reservations` — Patient pickup holds with reservation codes
12. `alerts` — Expiry (`90/60/30/7/Expired`), low stock, temperature excursion, and recall notifications
13. `audit_logs` — Immutable inventory, verification, and safety review log
14. `recall_records` — Active Class I/II/III batch recalls

## Key API Endpoints (`server.ts`)

- `GET /api/auth/me` & `POST /api/auth/role` — Authenticated user profile sync & role workspace selection
- `GET /api/discovery/search` — Patient search with city, brand/generic, availability, expiry, and distance filters
- `GET /api/batches/:batchId/traceability` & `GET /api/batches/scan/:code` — Full custody timeline, temperature history, and QR/barcode lookup
- `POST /api/reservations` & `GET /api/reservations/mine` — Patient pickup reservation creation & tracking
- `GET /api/pharmacy/dashboard`, `POST /api/pharmacy/inventory`, `PATCH /api/pharmacy/inventory/:id`, `DELETE /api/pharmacy/inventory/:id` — Pharmacy inventory CRUD with duplicate batch detection and audit history
- `POST /api/temperature/log` & `POST /api/temperature/review` — Sensor telemetry logging, automatic quarantine on excursion, and authorized QA review
- `GET /api/distributor/dashboard` & `POST /api/distributor/transfers` — Distributor custody handoffs
- `GET /api/admin/dashboard`, `PATCH /api/admin/pharmacies/:id/verify`, `POST /api/admin/recalls` — Super Admin governance, license verification, and recall issuance
- `GET /api/alerts`, `PATCH /api/alerts/:id/read`, `PATCH /api/alerts/read-all` — In-app notifications

## Local / Cloud Run Setup

1. Ensure PostgreSQL connection variables (`SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, and `SQL_ADMIN_USER` / `SQL_ADMIN_PASSWORD` for migrations) are set in the environment.
2. Push schema via `npx drizzle-kit push --config=src/db/drizzle.config.ts --force`.
3. Start development server with `npm run dev` (runs `tsx server.ts` on port `3000` with Vite middleware + WebSocket `/ws`).
4. Build production bundle via `npm run build` and start with `npm start`.
