import { Global, Module } from '@nestjs/common';
import { N8nApiKeyGuard } from './n8n-api-key.guard.js';
import { N8nOrAdminGuard } from './n8n-or-admin.guard.js';
import { N8nService } from './n8n.service.js';

@Global()
@Module({
  providers: [N8nService, N8nApiKeyGuard, N8nOrAdminGuard],
  exports: [N8nService, N8nApiKeyGuard, N8nOrAdminGuard],
})
export class N8nModule {}
