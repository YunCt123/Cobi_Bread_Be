import { Module } from '@nestjs/common';
import { ManagerStaffController } from './manager-staff.controller.js';
import { ManagerStaffService } from './manager-staff.service.js';

@Module({
  controllers: [ManagerStaffController],
  providers: [ManagerStaffService],
  exports: [ManagerStaffService],
})
export class ManagerStaffModule {}
