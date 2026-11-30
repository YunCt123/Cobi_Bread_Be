import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  Role,
  StorageType,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { N8nService } from '../n8n/n8n.service.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { UpdateOrderStatusDto } from './dto/update-order-status.dto.js';
import { QueryOrdersDto } from './dto/query-orders.dto.js';
import { AssignOrderBranchDto } from './dto/assign-order-branch.dto.js';

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly n8nService: N8nService,
  ) {}

  async createOrder(dto: CreateOrderDto, userId?: string | null) {
    const createdOrder = await this.prisma.$transaction(async (tx) => {
      const normalizedBranchId = dto.branchId?.trim() || null;

      // 1. Nếu client có chọn chi nhánh trước thì kiểm tra chi nhánh tồn tại
      if (normalizedBranchId) {
        const branch = await tx.branch.findUnique({
          where: { id: normalizedBranchId },
        });
        if (!branch) {
          throw new NotFoundException(
            `Chi nhánh với ID '${normalizedBranchId}' không tồn tại`,
          );
        }
      }

      // 2. Gộp số lượng nếu client gửi trùng productId
      const itemQuantityMap = new Map<string, number>();
      for (const item of dto.items) {
        const currentQty = itemQuantityMap.get(item.productId) || 0;
        itemQuantityMap.set(item.productId, currentQty + item.quantity);
      }

      const orderItemsToCreate: Array<{
        productId: string;
        batchId: null;
        quantity: number;
        unitPrice: number;
      }> = [];

      // 3. Kiểm tra sản phẩm tồn tại & đang mở bán (KHÔNG trừ/chặn kho ở bước đặt hàng Storefront)
      for (const [productId, requestedQuantity] of itemQuantityMap.entries()) {
        const product = await tx.product.findUnique({
          where: { id: productId },
        });

        if (!product || !product.isActive) {
          throw new NotFoundException(
            `Sản phẩm với ID '${productId}' không tồn tại hoặc đã ngừng kinh doanh`,
          );
        }

        orderItemsToCreate.push({
          productId,
          batchId: null,
          quantity: requestedQuantity,
          unitPrice: product.price,
        });
      }

      // 4. Tính tổng tiền thực tế từ giá sản phẩm trong CSDL
      const totalAmount = orderItemsToCreate.reduce(
        (sum, it) => sum + it.quantity * it.unitPrice,
        0,
      );

      // 5. Tạo mã đơn hàng dạng CB-YYYYMMDD-XXXX
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.floor(1000 + Math.random() * 9000);
      const orderCode = `CB-${dateStr}-${randomSuffix}`;

      // 6. Lưu đơn hàng với status PENDING (tồn kho sẽ được kiểm tra & trừ khi Admin/Manager xác nhận đơn)
      return tx.order.create({
        data: {
          orderCode,
          userId: userId ?? null,
          branchId: normalizedBranchId,
          status: OrderStatus.PENDING,
          paymentMethod: dto.paymentMethod,
          paymentStatus: PaymentStatus.UNPAID,
          deliveryType: dto.deliveryType,
          totalAmount,
          shippingAddress: dto.shippingAddress,
          note: dto.note?.trim() ?? null,
          items: {
            create: orderItemsToCreate,
          },
        },
        include: {
          items: {
            include: {
              product: {
                select: {
                  id: true,
                  name: true,
                  nameEn: true,
                  sku: true,
                  price: true,
                  storageType: true,
                },
              },
              batch: {
                select: {
                  id: true,
                  batchCode: true,
                  expiresAt: true,
                },
              },
            },
          },
          branch: {
            select: {
              id: true,
              name: true,
              nameEn: true,
              address: true,
              city: true,
            },
          },
        },
      });
    });

    const items = createdOrder.items ?? [];
    const hasFreshItems = items.some(
      (item) => item.product?.storageType === StorageType.FRESH,
    );
    const hasFrozenItems = items.some(
      (item) => item.product?.storageType === StorageType.FROZEN,
    );

    await this.n8nService.emit('order-created', {
      event: 'order-created',
      orderId: createdOrder.id,
      orderCode: createdOrder.orderCode,
      status: createdOrder.status,
      paymentMethod: createdOrder.paymentMethod,
      paymentStatus: createdOrder.paymentStatus,
      deliveryType: createdOrder.deliveryType,
      totalAmount: createdOrder.totalAmount,
      shippingAddress: createdOrder.shippingAddress,
      branchId: createdOrder.branchId,
      branch: createdOrder.branch ?? null,
      note: createdOrder.note ?? null,
      hasFreshItems,
      hasFrozenItems,
      items: items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        product: item.product ?? null,
      })),
      createdAt: createdOrder.createdAt,
    });

    return createdOrder;
  }

  async getMyOrders(userId: string) {
    return this.prisma.order.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
                price: true,
                images: true,
              },
            },
            batch: {
              select: {
                id: true,
                batchCode: true,
                expiresAt: true,
              },
            },
          },
        },
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
          },
        },
      },
    });
  }

  async findAll(
    query: QueryOrdersDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    const where: Prisma.OrderWhereInput = {};

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán chi nhánh');
      }
      if (query.unassignedOnly) {
        where.branchId = null;
      } else {
        // Cho phép Quản lý chi nhánh xem đơn của chi nhánh mình VÀ các đơn mới chưa gán chi nhánh (null)
        where.OR = [{ branchId: userBranchId }, { branchId: null }];
      }
    } else if (query.unassignedOnly) {
      where.branchId = null;
    } else if (query.branchId) {
      where.branchId = query.branchId;
    }

    if (query.status) {
      where.status = query.status;
    }

    return this.prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                nameEn: true,
                sku: true,
                price: true,
              },
            },
            batch: {
              select: {
                id: true,
                batchCode: true,
                expiresAt: true,
              },
            },
          },
        },
        branch: {
          select: {
            id: true,
            name: true,
            nameEn: true,
            city: true,
          },
        },
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
      },
    });
  }

  async findOne(
    id: string,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: true,
            batch: true,
          },
        },
        branch: true,
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${id}`);
    }

    if (userRole === Role.CUSTOMER && order.userId !== userId) {
      throw new ForbiddenException('Không có quyền xem đơn hàng này');
    }

    if (
      userRole === Role.BRANCH_MANAGER &&
      order.branchId !== null &&
      order.branchId !== userBranchId
    ) {
      throw new ForbiddenException(
        'Chỉ có quyền xem đơn hàng thuộc chi nhánh mình hoặc đơn chưa gán chi nhánh',
      );
    }

    return order;
  }

  async assignBranch(
    id: string,
    dto: AssignOrderBranchDto,
    userRole: Role,
    userBranchId?: string | null,
  ) {
    let targetBranchId = dto.branchId?.trim();

    if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán chi nhánh');
      }
      if (targetBranchId && targetBranchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có thể nhận/gán đơn hàng cho chi nhánh của mình',
        );
      }
      targetBranchId = userBranchId;
    }

    if (!targetBranchId) {
      throw new BadRequestException('branchId là bắt buộc');
    }

    const [order, branch] = await Promise.all([
      this.prisma.order.findUnique({ where: { id } }),
      this.prisma.branch.findUnique({ where: { id: targetBranchId } }),
    ]);

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${id}`);
    }

    if (!branch) {
      throw new NotFoundException(
        `Không tìm thấy chi nhánh với ID: ${targetBranchId}`,
      );
    }

    if (
      userRole === Role.BRANCH_MANAGER &&
      order.branchId !== null &&
      order.branchId !== userBranchId
    ) {
      throw new ForbiddenException(
        'Đơn hàng đã được gán cho chi nhánh khác',
      );
    }

    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.DELIVERED
    ) {
      throw new BadRequestException(
        `Không thể gán chi nhánh cho đơn hàng đang ở trạng thái ${order.status}`,
      );
    }

    return this.prisma.order.update({
      where: { id },
      data: {
        branchId: targetBranchId,
      },
      include: {
        items: {
          include: {
            product: true,
            batch: true,
          },
        },
        branch: true,
      },
    });
  }

  async updateStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    userRole: Role,
    userId: string,
    userBranchId?: string | null,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) {
      throw new NotFoundException(`Không tìm thấy đơn hàng với ID: ${id}`);
    }

    // Kiểm tra quyền hạn
    if (userRole === Role.CUSTOMER) {
      if (order.userId !== userId) {
        throw new ForbiddenException(
          'Bạn không có quyền thao tác trên đơn hàng này',
        );
      }
      if (dto.status !== OrderStatus.CANCELLED) {
        throw new ForbiddenException('Khách hàng chỉ có quyền yêu cầu hủy đơn');
      }
      if (order.status !== OrderStatus.PENDING) {
        throw new BadRequestException(
          `Chỉ có thể hủy đơn khi đang ở trạng thái PENDING (Trạng thái hiện tại: ${order.status})`,
        );
      }
    } else if (userRole === Role.BRANCH_MANAGER) {
      if (!userBranchId) {
        throw new ForbiddenException('Quản lý chưa được gán chi nhánh');
      }
      if (order.branchId !== null && order.branchId !== userBranchId) {
        throw new ForbiddenException(
          'Bạn chỉ có quyền quản lý đơn hàng thuộc chi nhánh của mình',
        );
      }
    }

    const effectiveBranchId =
      order.branchId ??
      (userRole === Role.BRANCH_MANAGER ? userBranchId ?? null : null);

    const isPendingBefore =
      order.status === OrderStatus.PENDING || order.status === OrderStatus.PAID;
    const isConfirming =
      isPendingBefore &&
      dto.status !== OrderStatus.PENDING &&
      dto.status !== OrderStatus.PAID &&
      dto.status !== OrderStatus.CANCELLED;

    const isCancellingConfirmed =
      dto.status === OrderStatus.CANCELLED &&
      !isPendingBefore &&
      order.status !== OrderStatus.CANCELLED;

    const updatedOrder = await this.prisma.$transaction(async (tx) => {
      const now = new Date();

      // 1. Khi Admin/Manager xác nhận đơn từ PENDING -> kiểm tra & trừ tồn kho (InventoryBatch FEFO hoặc Product.quantity)
      if (isConfirming) {
        for (const item of order.items) {
          const product = await tx.product.findUnique({
            where: { id: item.productId },
          });

          if (!product) {
            throw new NotFoundException(
              `Không tìm thấy sản phẩm với ID '${item.productId}'`,
            );
          }

          let deductedViaBatches = false;

          if (effectiveBranchId) {
            const availableBatches = await tx.inventoryBatch.findMany({
              where: {
                branchId: effectiveBranchId,
                productId: item.productId,
                quantity: { gt: 0 },
                expiresAt: { gt: now },
              },
              orderBy: { expiresAt: 'asc' },
            });

            const totalBatchQty = availableBatches.reduce(
              (sum, b) => sum + b.quantity,
              0,
            );

            if (totalBatchQty >= item.quantity) {
              deductedViaBatches = true;
              let remaining = item.quantity;

              for (let i = 0; i < availableBatches.length; i++) {
                if (remaining <= 0) break;
                const batch = availableBatches[i];
                const deductAmount = Math.min(batch.quantity, remaining);

                await tx.inventoryBatch.update({
                  where: { id: batch.id },
                  data: { quantity: { decrement: deductAmount } },
                });

                if (i === 0) {
                  await tx.orderItem.update({
                    where: { id: item.id },
                    data: {
                      batchId: batch.id,
                      quantity: deductAmount,
                    },
                  });
                } else {
                  await tx.orderItem.create({
                    data: {
                      orderId: order.id,
                      productId: item.productId,
                      batchId: batch.id,
                      quantity: deductAmount,
                      unitPrice: item.unitPrice,
                    },
                  });
                }

                remaining -= deductAmount;
              }

              if (product.quantity > 0) {
                await tx.product.update({
                  where: { id: product.id },
                  data: {
                    quantity: Math.max(0, product.quantity - item.quantity),
                  },
                });
              }
            }
          }

          if (!deductedViaBatches) {
            if (product.quantity < item.quantity) {
              throw new BadRequestException(
                `Sản phẩm '${product.name}' không đủ số lượng tồn kho để xác nhận đơn (Yêu cầu: ${item.quantity}, Tồn kho hiện tại: ${product.quantity})`,
              );
            }

            await tx.product.update({
              where: { id: product.id },
              data: {
                quantity: { decrement: item.quantity },
              },
            });
          }
        }
      }

      // 2. Khi hủy đơn ĐÃ XÁC NHẬN -> hoàn lại tồn kho (cả batch nếu có và Product.quantity)
      if (isCancellingConfirmed) {
        for (const item of order.items) {
          if (item.batchId) {
            await tx.inventoryBatch.update({
              where: { id: item.batchId },
              data: {
                quantity: { increment: item.quantity },
              },
            });
          }
          await tx.product.update({
            where: { id: item.productId },
            data: {
              quantity: { increment: item.quantity },
            },
          });
        }
      }

      // 3. Xử lý PaymentStatus tương ứng
      let paymentStatus = order.paymentStatus;
      if (
        dto.status === OrderStatus.DELIVERED &&
        order.paymentMethod === PaymentMethod.COD
      ) {
        paymentStatus = PaymentStatus.PAID;
      } else if (
        dto.status === OrderStatus.CANCELLED &&
        order.paymentStatus === PaymentStatus.PAID
      ) {
        paymentStatus = PaymentStatus.REFUNDED;
      }

      return tx.order.update({
        where: { id },
        data: {
          status: dto.status,
          paymentStatus,
          ...(order.branchId === null &&
            effectiveBranchId !== null && {
              branchId: effectiveBranchId,
            }),
        },
        include: {
          items: {
            include: {
              product: true,
              batch: true,
            },
          },
          branch: true,
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
            },
          },
        },
      });
    });

    const updatedRecord = updatedOrder as typeof updatedOrder & {
      branch?: unknown;
      user?: unknown;
    };

    await this.n8nService.emit('order-status', {
      event: 'order-status',
      orderId: updatedOrder.id,
      orderCode: updatedOrder.orderCode,
      previousStatus: order.status,
      status: updatedOrder.status,
      paymentStatus: updatedOrder.paymentStatus,
      totalAmount: updatedOrder.totalAmount,
      shippingAddress: updatedOrder.shippingAddress,
      customer: updatedRecord.user ?? null,
      branch: updatedRecord.branch ?? null,
      updatedAt: updatedOrder.updatedAt,
    });

    return updatedOrder;
  }
}
