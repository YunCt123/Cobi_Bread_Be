# Cobi Bread — Backend API

![NestJS](https://img.shields.io/badge/NestJS-12-E0234E?logo=nestjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Neon-4169E1?logo=postgresql&logoColor=white)

REST API for **Cobi Bread**, a multi-branch bakery e-commerce platform. Built with NestJS and TypeScript, deployed on Render.

- Frontend: [YunCt123/Cobi_Bread_Fe](https://github.com/YunCt123/Cobi_Bread_Fe) (Next.js, deployed on Vercel)
- Live storefront: https://cobibreadfe.vercel.app/

## Highlights

- **Catalog & branches**: products, categories, 5 branches with per-branch stock availability.
- **Orders**: branch assignment, stock validation per branch, order lifecycle, packing slips, realtime status updates via Socket.IO.
- **Payments**: COD, bank transfer, and VNPAY (redirect + IPN signature verification).
- **Inventory (FEFO)**: batch tracking with expiry dates, near-expiry/low-stock alerts, expired-batch disposal, inter-branch transfers.
- **B2B RFQ**: wholesale quote requests with line items and a status pipeline.
- **Analytics**: admin overview (revenue, traffic, top products, revenue by branch/category).
- **Automation**: order events pushed to self-hosted n8n webhooks (Telegram + email notifications).
- Server-side pagination (`page`/`limit`) with search, filters, and badge/tab counts on admin list endpoints; legacy array responses kept when pagination params are absent.
- JWT auth with role-based access (admin, branch manager, customer), image uploads via Cloudinary.

## Tech stack

- NestJS 12, TypeScript
- Prisma ORM + PostgreSQL (Neon)
- Socket.IO for realtime events
- Cloudinary for product images
- Vitest for unit tests

## Project structure

```
apps/api/
  prisma/          # schema + migrations
  src/modules/     # auth, products, categories, branches, orders,
                   # payments, inventory, b2b-rfq, analytics, users, realtime
```

## Getting started

```bash
cd apps/api
npm install
npm run start:dev
```

The API runs at http://localhost:3001 (routes have no `/api` prefix, e.g. `GET /products`).

Required environment variables (names only): `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `N8N_ENABLED`, `N8N_WEBHOOK_BASE_URL`, `N8N_API_KEY`, `VNPAY_TMN_CODE`, `VNPAY_HASH_SECRET`, `VNPAY_PAYMENT_URL`, `VNPAY_RETURN_URL`, `VNPAY_IPN_URL`.

## Scripts

| Command | Description |
| --- | --- |
| `npm run start:dev` | Start with watch mode |
| `npm run build` | Production build |
| `npm run start:prod` | Start the production server |
| `npm test` | Run unit tests (Vitest) |
