import { describe, expect, it } from 'vitest';
import { buildFilingPath, filingFolder, safeFileLabel } from './filing.js';

describe('filing', () => {
  it('sanitiza el nombre del tercero', () => {
    expect(safeFileLabel('Soluciones GMAR S.L.U.')).toBe('Soluciones GMAR S.L.U.');
    expect(safeFileLabel('A/B:C*?"<>|')).toBe('A B C');
    expect(safeFileLabel('   ')).toBe('Sin tercero');
  });

  it('elige carpeta emitidas o recibidas según el tipo', () => {
    expect(filingFolder('income', '2026-06-08')).toEqual({
      year: 2026,
      quarter: 'T2',
      bucket: 'Facturas emitidas',
    });
    expect(filingFolder('expense', '2026-11-28')).toEqual({
      year: 2026,
      quarter: 'T4',
      bucket: 'Facturas recibidas',
    });
  });

  it('monta la ruta Fecha - id - Tercero', () => {
    const path = buildFilingPath({
      docId: 'abcdef12-3456-7890-abcd-ef1234567890',
      type: 'expense',
      fiscalDate: '2026-11-28',
      partyName: 'Primark',
      originalFilename: 'ticket.jpg',
    });
    expect(path).toBe('Facturas/2026/T4/Facturas recibidas/2026-11-28 - abcdef12 - Primark.jpg');
  });
});
