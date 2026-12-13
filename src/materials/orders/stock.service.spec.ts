import { StockService } from './stock.service';

describe('StockService.decrementForApproval variant options', () => {
  const service = new StockService();

  function makeTx(productStock: number, optionStock: number) {
    return {
      $queryRawUnsafe: jest.fn(async (sql: string) =>
        sql.includes('material_variant_options')
          ? [{ id: 'opt1', stock: optionStock }]
          : [{ id: 'p1', stock: productStock }],
      ),
      materialProduct: { update: jest.fn() },
      materialVariantOption: { update: jest.fn() },
    };
  }

  const lines = [
    {
      id: 'l1',
      product_id: 'p1',
      variant_option_id: 'opt1',
      qty_disponible: 3,
    },
  ];

  it('409 insufficient_stock when the option is short even if the product total covers it', async () => {
    const tx = makeTx(50, 2);
    await expect(
      service.decrementForApproval(tx as never, lines),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'insufficient_stock',
        details: [
          {
            product_id: 'p1',
            variant_option_id: 'opt1',
            required: 3,
            available: 2,
          },
        ],
      },
    });
    expect(tx.materialProduct.update).not.toHaveBeenCalled();
    expect(tx.materialVariantOption.update).not.toHaveBeenCalled();
  });

  it('decrements product and option when both cover the line', async () => {
    const tx = makeTx(50, 3);
    await service.decrementForApproval(tx as never, lines);
    expect(tx.materialProduct.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { stock: { decrement: 3 } },
    });
    expect(tx.materialVariantOption.update).toHaveBeenCalledWith({
      where: { id: 'opt1' },
      data: { stock: { decrement: 3 } },
    });
  });

  it('keeps the product-only shortage shape without variant_option_id', async () => {
    const tx = makeTx(1, 3);
    await expect(
      service.decrementForApproval(tx as never, lines),
    ).rejects.toMatchObject({
      response: {
        details: [{ product_id: 'p1', required: 3, available: 1 }],
      },
    });
  });
});
