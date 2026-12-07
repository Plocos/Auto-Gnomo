import { quarterFromDate, type AssistantProposalType } from '@autonomous/shared';
import { extname } from 'node:path';

export function safeFileLabel(value: string | undefined, fallback = 'Sin tercero'): string {
  const raw = (value?.trim() || fallback)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return raw || fallback;
}

export function filingFolder(
  type: AssistantProposalType | string,
  fiscalDate: string,
): { year: number; quarter: string; bucket: 'Facturas emitidas' | 'Facturas recibidas' } {
  const d = new Date(`${fiscalDate}T00:00:00.000Z`);
  const year = d.getUTCFullYear();
  const quarter = quarterFromDate(d);
  const bucket = type === 'income' || type === 'grant' ? 'Facturas emitidas' : 'Facturas recibidas';
  return { year, quarter, bucket };
}

/** Ruta relativa bajo dataDir: Facturas/{año}/{Tn}/…/{fecha} - {idCorto} - {tercero}.{ext} */
export function buildFilingPath(opts: {
  docId: string;
  type: AssistantProposalType | string;
  fiscalDate: string;
  partyName?: string;
  originalFilename: string;
}): string {
  const { year, quarter, bucket } = filingFolder(opts.type, opts.fiscalDate);
  const shortId = opts.docId.replace(/-/g, '').slice(0, 8);
  const party = safeFileLabel(opts.partyName);
  const ext = extname(opts.originalFilename).toLowerCase() || '.bin';
  const filename = `${opts.fiscalDate} - ${shortId} - ${party}${ext}`;
  return ['Facturas', String(year), quarter, bucket, filename].join('/');
}
