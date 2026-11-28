import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class AssignOrderBranchDto {
  @ApiPropertyOptional({
    example: '7def3842-0cc6-4acf-8f23-dbafc5626786',
    description:
      'ID chi nhánh xử lý đơn (BRANCH_MANAGER có thể bỏ trống để tự nhận về chi nhánh của mình)',
  })
  @IsString()
  @IsOptional()
  branchId?: string;
}
