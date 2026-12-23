import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { BranchesModule } from './modules/branches/branches.module.js';
import { CategoriesModule } from './modules/categories/categories.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { UploadsModule } from './modules/uploads/uploads.module.js';
import { N8nModule } from './modules/n8n/n8n.module.js';
import { B2bRfqModule } from './modules/b2b-rfq/b2b-rfq.module.js';
import { RealtimeModule } from './modules/realtime/realtime.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { StaffModule } from './modules/staff/staff.module.js';
import { ManagerStaffModule } from './modules/manager-staff/manager-staff.module.js';
import { NearExpiryDiscountModule } from './modules/near-expiry-discount/near-expiry-discount.module.js';
import { AiModule } from './modules/ai/ai.module.js';

@Module({
  imports: [
    PrismaModule,
    N8nModule,
    RealtimeModule,
    NearExpiryDiscountModule,
    AuthModule,
    BranchesModule,
    CategoriesModule,
    ProductsModule,
    InventoryModule,
    OrdersModule,
    PaymentsModule,
    UsersModule,
    AnalyticsModule,
    UploadsModule,
    B2bRfqModule,
    StaffModule,
    ManagerStaffModule,
    AiModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
