import { describe, expect, it } from 'vitest';
import { assistantAcceptSchema } from '@autonomous/shared';
import { applyPartyHistory, type HistorySample } from './history.js';
import {
  asDate,
  asEurosToCents,
  asFieldBox,
  asFieldSources,
  constrainCategory,
  extractJsonObject,
  normalizeModelOutput,
  proposalNeedsLineSplit,
  type SourceFileMeta,
} from './parse.js';
import { asksForMovement, asksToSave } from './prompt.js';

const files: SourceFileMeta[] = [{ id: 'f1', filename: 'factura.pdf' }];

describe('extractJsonObject', () => {
  it('lee un objeto entre texto y una cerca markdown', () => {
    const value = extractJsonObject('Aquí va:\n```json\n{"summary":"ok","proposals":[]}\n```\nfin');
    expect(value).toEqual({ summary: 'ok', proposals: [] });
  });

  it('rechaza texto sin objeto', () => {
    expect(() => extractJsonObject('no hay datos')).toThrow(/JSON/);
  });
});

describe('normalizeModelOutput', () => {
  it('recalcula IVA y total y no se inventa el NIF', () => {
    const { proposals } = normalizeModelOutput(
      {
        summary: 'Una factura',
        proposals: [
          {
            sourceFile: 'factura.pdf',
            documentKind: 'invoice',
            type: 'expense',
            invoiceDate: '12/03/2026',
            invoiceNumber: 'A-9',
            partyName: 'Papelería Norte',
            partyNif: null,
            concept: 'Folios',
            taxBaseEuros: 10,
            vatRatePercent: 21,
            irpfRatePercent: 0,
            documentTotalEuros: 12.1,
          },
        ],
      },
      { files },
    );
    const proposal = proposals[0];
    expect(proposal?.invoiceDate).toBe('2026-03-12');
    expect(proposal?.fiscalDate).toBe('2026-03-12');
    expect(proposal?.taxBaseCents).toBe(1000);
    expect(proposal?.vatRateBps).toBe(2100);
    expect(proposal?.vatCents).toBe(210);
    expect(proposal?.totalCents).toBe(1210);
    expect(proposal?.totalMismatch).toBe(false);
    expect(proposal?.partyNif).toBeUndefined();
    expect(proposal?.fileId).toBe('f1');
    expect(proposal?.deductionOrigin).toBe('model');
  });

  it('marca el descuadre y deja vacíos los datos que no vienen', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          concept: 'Café',
          taxBaseEuros: '10,00',
          vatRatePercent: 10,
          documentTotalEuros: 20,
        },
      ],
    });
    const proposal = proposals[0];
    expect(proposal?.documentKind).toBe('ticket');
    expect(proposal?.taxBaseCents).toBe(1000);
    expect(proposal?.vatCents).toBe(100);
    expect(proposal?.totalMismatch).toBe(true);
    expect(proposal?.missingFields).toContain('invoiceDate');
    expect(proposal?.partyNif).toBeUndefined();
  });

  it('en ticket descarta NIF y respeta uso/deducible por línea', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          concept: 'Parking',
          invoiceDate: '2026-03-01',
          partyNif: 'B12345678',
          taxBaseEuros: 10,
          vatRatePercent: 21,
          professionalUsePercent: 50,
          taxDeductiblePercent: 40,
        },
      ],
    });
    const proposal = proposals[0];
    expect(proposal?.documentKind).toBe('ticket');
    expect(proposal?.partyNif).toBeUndefined();
    expect(proposal?.professionalUseBps).toBe(5000);
    expect(proposal?.taxDeductibleBps).toBe(4000);
    expect(proposal?.lines?.[0]?.professionalUseBps).toBe(5000);
  });

  it('ajusta un 21,1% al 21 y exige coeficiente en inmovilizado', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          expenseNature: 'fixed_asset',
          concept: 'Portátil',
          invoiceDate: '2026-01-02',
          taxBaseEuros: 1000,
          vatRatePercent: 21.1,
          documentTotalEuros: 1210,
        },
      ],
    });
    const proposal = proposals[0];
    expect(proposal?.vatRateBps).toBe(2100);
    expect(proposal?.expenseNature).toBe('fixed_asset');
    expect(proposal?.missingFields).toContain('coefficientBps');
  });

  it('con criterio de caja usa la fecha de pago como fecha fiscal', () => {
    const { proposals } = normalizeModelOutput(
      {
        proposals: [
          {
            type: 'income',
            concept: 'Proyecto',
            invoiceDate: '2026-01-10',
            settlementDate: '2026-02-02',
            taxBaseEuros: 100,
            vatRatePercent: 21,
          },
        ],
      },
      { temporalCriterion: 'caja' },
    );
    expect(proposals[0]?.fiscalDate).toBe('2026-02-02');
    expect(proposals[0]?.documentKind).toBe('invoice');
  });

  it('conserva fieldSources con cajas normalizadas', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'invoice',
          concept: 'Folios',
          invoiceDate: '2026-03-12',
          taxBaseEuros: 10,
          vatRatePercent: 21,
          fieldSources: [
            { field: 'taxBaseEuros', quote: '10,00 €', page: 1, box: [800, 100, 100, 50] },
            { field: 'unknown', quote: 'x', page: 1, box: [0, 0, 10, 10] },
            { field: 'concept', quote: '', page: 1 },
            { field: 'partyName', quote: 'Norte', page: 2 },
          ],
        },
      ],
    });
    expect(proposals[0]?.fieldSources).toEqual([
      { field: 'taxBaseEuros', quote: '10,00 €', page: 1, box: [100, 50, 800, 100] },
      { field: 'partyName', quote: 'Norte', page: 2 },
    ]);
  });

  it('parte un ticket multi-IVA en varias líneas', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          invoiceDate: '2026-11-28',
          partyName: 'Primark',
          invoiceNumber: 'SNV003040400000008679',
          documentTotalEuros: 23.3,
          lines: [
            { concept: 'Haribo', lineTotalEuros: 1.3, vatRatePercent: 10 },
            { concept: 'Camiseta térmica s', lineTotalEuros: 11, vatRatePercent: 21 },
            { concept: 'Camiseta térmica s', lineTotalEuros: 11, vatRatePercent: 21 },
          ],
        },
      ],
    });
    const proposal = proposals[0];
    expect(proposal?.lines).toHaveLength(3);
    expect(proposal?.lines?.[0]?.vatRateBps).toBe(1000);
    expect(proposal?.lines?.[1]?.vatRateBps).toBe(2100);
    expect(proposal?.documentTotalCents).toBe(2330);
    expect(proposal?.totalMismatch).toBe(false);
    const sum = (proposal?.lines ?? []).reduce((acc, line) => acc + (line.totalCents ?? 0), 0);
    expect(sum).toBe(2330);
  });

  it('pide separar líneas si el modelo resume varios artículos en una', () => {
    const collapsed = normalizeModelOutput({
      summary: 'Gasto en Primark por compra de 3 artículos, total 23,30 €.',
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          concept: 'Compra de 3 artículos',
          invoiceDate: '2026-11-28',
          taxBaseEuros: 19.36,
          vatRatePercent: 21,
          documentTotalEuros: 23.3,
        },
      ],
    }).proposals[0]!;
    expect(proposalNeedsLineSplit(collapsed, 'compra de 3 artículos')).toBe(true);

    const split = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          invoiceDate: '2026-11-28',
          documentTotalEuros: 23.3,
          lines: [
            { concept: 'Haribo', lineTotalEuros: 1.3, vatRatePercent: 10 },
            { concept: 'Camiseta térmica s', lineTotalEuros: 11, vatRatePercent: 21 },
            { concept: 'Camiseta térmica s', lineTotalEuros: 11, vatRatePercent: 21 },
          ],
        },
      ],
    }).proposals[0]!;
    expect(proposalNeedsLineSplit(split, 'compra de 3 artículos')).toBe(false);
  });

  it('trata como IVA incluido los precios de ticket puestos en la base', () => {
    const { proposals } = normalizeModelOutput({
      summary: 'Ticket de compra en Primark con 3 artículos, IVA 21% y 10%, total 23,30 €.',
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          invoiceDate: '2026-11-28',
          partyName: 'Primark Tiendas S.L.U.',
          documentTotalEuros: 23.3,
          lines: [
            { concept: 'Haribo', taxBaseEuros: 1.3, vatRatePercent: 21 },
            { concept: 'Camiseta térmica s', taxBaseEuros: 11, vatRatePercent: 21 },
            { concept: 'Camiseta térmica s', taxBaseEuros: 11, vatRatePercent: 21 },
          ],
        },
      ],
    });
    const proposal = proposals[0];
    expect(proposal?.totalMismatch).toBe(false);
    expect(proposal?.lines?.[0]).toMatchObject({
      concept: 'Haribo',
      vatRateBps: 1000,
      taxBaseCents: 118,
      vatCents: 12,
      totalCents: 130,
    });
    expect(proposal?.lines?.[1]).toMatchObject({
      vatRateBps: 2100,
      taxBaseCents: 909,
      vatCents: 191,
      totalCents: 1100,
    });
    expect(proposal?.lines?.[2]).toMatchObject({
      vatRateBps: 2100,
      taxBaseCents: 909,
      vatCents: 191,
      totalCents: 1100,
    });
    const sum = (proposal?.lines ?? []).reduce((acc, line) => acc + (line.totalCents ?? 0), 0);
    expect(sum).toBe(2330);
  });

  it('convierte el formato plano antiguo en una sola línea', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'invoice',
          concept: 'Folios',
          invoiceDate: '2026-03-12',
          taxBaseEuros: 10,
          vatRatePercent: 21,
          documentTotalEuros: 12.1,
        },
      ],
    });
    expect(proposals[0]?.lines).toHaveLength(1);
    expect(proposals[0]?.lines?.[0]?.concept).toBe('Folios');
    expect(proposals[0]?.lines?.[0]?.taxBaseCents).toBe(1000);
  });
});

describe('fieldSources y cajas', () => {
  it('ordena esquinas y descarta cajas degeneradas o fuera de rango', () => {
    expect(asFieldBox([900, 10, 100, 200])).toEqual([100, 10, 900, 200]);
    expect(asFieldBox([-50, 0, 1200, 500])).toEqual([0, 0, 1000, 500]);
    expect(asFieldBox([10, 10, 11, 11])).toBeUndefined();
    expect(asFieldBox([1, 2, 3])).toBeUndefined();
  });

  it('acepta bbox_2d, objeto y escala 0–1', () => {
    expect(asFieldBox({ x1: 100, y1: 50, x2: 400, y2: 80 })).toEqual([100, 50, 400, 80]);
    expect(asFieldBox([0.1, 0.2, 0.5, 0.4])).toEqual([100, 200, 500, 400]);
    expect(
      asFieldSources([
        { field: 'partyNif', quote: 'B123', page: 1, bbox_2d: [10, 20, 200, 60] },
      ]),
    ).toEqual([{ field: 'partyNif', quote: 'B123', page: 1, box: [10, 20, 200, 60] }]);
  });

  it('filtra fields inválidos y duplicados', () => {
    expect(
      asFieldSources([
        { field: 'invoiceDate', quote: '12/03/2026', page: 1, box: [10, 10, 100, 40] },
        { field: 'invoiceDate', quote: 'otra', page: 1 },
        { field: 'foo', quote: 'bar', page: 1 },
        { field: 'concept', quote: '  Folios  ', page: '2' },
      ]),
    ).toEqual([
      { field: 'invoiceDate', quote: '12/03/2026', page: 1, box: [10, 10, 100, 40] },
      { field: 'concept', quote: 'Folios', page: 2 },
    ]);
  });
});

describe('dinero y fechas sueltas', () => {
  it('entiende miles europeos', () => {
    expect(asEurosToCents('1.234,50')).toBe(123450);
    expect(asDate('2-1-2026')).toBe('2026-01-02');
  });
});

describe('categorías', () => {
  it('quita una categoría que no existe', () => {
    const { proposals } = normalizeModelOutput({
      proposals: [{ type: 'expense', concept: 'X', categoryKey: 'inventada', invoiceDate: '2026-01-01', taxBaseEuros: 1, vatRatePercent: 21 }],
    });
    const proposal = proposals[0];
    if (!proposal) throw new Error('sin propuesta');
    const next = constrainCategory(proposal, new Set(['software']));
    expect(next.categoryKey).toBeUndefined();
    expect(next.warnings?.some((w) => w.includes('inventada'))).toBe(true);
  });
});

describe('histórico del tercero', () => {
  const base = normalizeModelOutput({
    proposals: [
      {
        type: 'expense',
        documentKind: 'invoice',
        invoiceNumber: 'A-1',
        concept: 'Licencia',
        partyName: 'Adobe',
        invoiceDate: '2026-04-01',
        taxBaseEuros: 50,
        vatRatePercent: 21,
        professionalUsePercent: 100,
        taxDeductiblePercent: 100,
        categoryKey: 'services',
      },
    ],
  }).proposals[0];

  const history: HistorySample[] = [
    { partyName: 'ADOBE', partyNif: null, categoryKey: 'software', professionalUseBps: 10_000, taxDeductibleBps: 5_000 },
    { partyName: 'Adobe', partyNif: null, categoryKey: 'software', professionalUseBps: 10_000, taxDeductibleBps: 5_000 },
  ];

  it('copia categoría y porcentajes cuando los últimos coinciden', () => {
    if (!base) throw new Error('sin propuesta');
    const next = applyPartyHistory(base, history);
    expect(next.deductionOrigin).toBe('history');
    expect(next.categoryKey).toBe('software');
    expect(next.taxDeductibleBps).toBe(5_000);
    expect(next.taxBaseCents).toBe(5000);
  });

  it('no pisa los porcentajes si los movimientos del tercero no coinciden', () => {
    if (!base) throw new Error('sin propuesta');
    const mixed: HistorySample[] = [
      history[0]!,
      { ...history[1]!, taxDeductibleBps: 10_000, categoryKey: 'services' },
    ];
    const next = applyPartyHistory(base, mixed);
    expect(next.deductionOrigin).toBe('model');
    expect(next.taxDeductibleBps).toBe(10_000);
  });

  it('en ticket copia categoría pero no uso ni deducible', () => {
    const ticket = normalizeModelOutput({
      proposals: [
        {
          type: 'expense',
          documentKind: 'ticket',
          concept: 'Café',
          partyName: 'Adobe',
          invoiceDate: '2026-04-01',
          taxBaseEuros: 5,
          vatRatePercent: 10,
          categoryKey: 'services',
        },
      ],
    }).proposals[0];
    if (!ticket) throw new Error('sin propuesta');
    const next = applyPartyHistory(ticket, history);
    expect(next.deductionOrigin).toBe('history');
    expect(next.categoryKey).toBe('software');
    expect(next.professionalUseBps).toBe(10_000);
    expect(next.taxDeductibleBps).toBe(10_000);
  });
});

describe('assistantAcceptSchema', () => {
  it('rechaza una propuesta sin líneas', () => {
    const result = assistantAcceptSchema.safeParse({
      documentKind: 'invoice',
      type: 'expense',
      invoiceDate: '2026-01-01',
      fiscalDate: '2026-01-01',
      lines: [],
    });
    expect(result.success).toBe(false);
  });

  it('acepta un gasto con líneas y deja el coeficiente para el servidor', () => {
    const result = assistantAcceptSchema.safeParse({
      documentKind: 'ticket',
      type: 'expense',
      invoiceDate: '2026-01-01',
      fiscalDate: '2026-01-01',
      lines: [
        {
          concept: 'Ticket',
          taxBaseCents: 100,
          vatRateBps: 2100,
          expenseNature: 'fixed_asset',
        },
      ],
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.lines[0]?.coefficientBps).toBeUndefined();
  });
});

describe('asksForMovement', () => {
  it('detecta un alta y no una pregunta', () => {
    expect(asksForMovement('créame un movimiento de ingreso de prueba')).toBe(true);
    expect(asksForMovement('cuánto IVA llevo este trimestre')).toBe(false);
    expect(asksToSave('lo que quiero es que lo guardes en movimientos')).toBe(true);
    expect(asksToSave('cuánto IVA llevo este trimestre')).toBe(false);
  });
});
