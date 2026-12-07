import {
  amountsAgree,
  AssistantFieldSourceFields,
  computeIrpfWithholding,
  computeTotal,
  computeVat,
  eurosToCents,
  percentToBps,
  type AssistantFieldSourceField,
  type AssistantProposal,
  type AssistantProposalType,
  type VatTreatment,
} from '@autonomous/shared';
import { randomUUID } from 'node:crypto';

type FieldSource = NonNullable<AssistantProposal['fieldSources']>[number];
type FieldBox = NonNullable<FieldSource['box']>;
type ProposalLine = NonNullable<AssistantProposal['lines']>[number];

const FIELD_SOURCE_SET = new Set<string>(AssistantFieldSourceFields);

const VAT_SNAP = [0, 400, 1000, 2100];

const FIELD_LABELS: Record<string, string> = {
  concept: 'concepto',
  taxBaseCents: 'base imponible',
  invoiceDate: 'fecha',
  fiscalDate: 'fecha fiscal',
  vatRateBps: 'IVA',
  coefficientBps: 'coeficiente de amortización',
};

export type SourceFileMeta = {
  id: string;
  filename: string;
  truncated?: boolean;
};

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const body = (fenced?.[1] ?? trimmed).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('La respuesta no contiene JSON.');
  }
  try {
    return JSON.parse(body.slice(start, end + 1)) as unknown;
  } catch {
    throw new Error('La respuesta no es un JSON válido.');
  }
}

export function normalizePartyName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeNif(nif: string): string {
  return nif.replace(/[\s-]/g, '').toUpperCase();
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function asType(value: unknown): AssistantProposalType {
  const v = String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  if (v === 'income' || v === 'ingreso' || v.includes('emitid')) return 'income';
  if (v === 'autonomo_fee' || v.includes('autonomo') || v.includes('cuota')) return 'autonomo_fee';
  if (v === 'grant' || v.includes('subvencion') || v.includes('ayuda')) return 'grant';
  return 'expense';
}

function asKind(value: unknown, invoiceNumber: string | undefined, type: AssistantProposalType): 'invoice' | 'ticket' {
  if (type === 'income' || type === 'grant') return 'invoice';
  const v = String(value ?? '').toLowerCase();
  if (v === 'ticket' || v === 'recibo' || v.includes('gasto')) return 'ticket';
  if (v === 'invoice' || v.includes('factura')) return 'invoice';
  return invoiceNumber ? 'invoice' : 'ticket';
}

export function asDate(value: unknown): string | undefined {
  const s = asString(value);
  if (!s) return undefined;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso?.[1] && iso[2] && iso[3]) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const es = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/.exec(s);
  if (!es?.[1] || !es[2] || !es[3]) return undefined;
  const day = es[1].padStart(2, '0');
  const month = es[2].padStart(2, '0');
  return `${es[3]}-${month}-${day}`;
}

export function asEurosToCents(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return eurosToCents(value);
  const raw = asString(value);
  if (!raw) return undefined;
  let s = raw.replace(/€/g, '').replace(/\s/g, '');
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  return eurosToCents(n);
}

function asPercentBps(value: unknown, snapVat = false): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return snap(percentOrBps(value), snapVat);
  const raw = asString(value);
  if (!raw) return undefined;
  const n = Number(raw.replace('%', '').replace(',', '.'));
  if (!Number.isFinite(n)) return undefined;
  return snap(percentOrBps(n), snapVat);
}

function percentOrBps(n: number): number {
  if (n > 100 && n <= 10_000 && Number.isInteger(n)) return n;
  return percentToBps(n);
}

function snap(bps: number, snapVat: boolean): number | undefined {
  if (bps < 0 || bps > 100_000) return undefined;
  if (!snapVat) return Math.min(bps, 10_000);
  for (const standard of VAT_SNAP) {
    if (Math.abs(bps - standard) <= 50) return standard;
  }
  return bps;
}

function asNature(value: unknown): 'current' | 'fixed_asset' {
  const v = String(value ?? '').toLowerCase();
  if (v === 'fixed_asset' || v.includes('inmov') || v.includes('inversion')) return 'fixed_asset';
  return 'current';
}

function asTreatment(value: unknown): VatTreatment | undefined {
  const v = String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\s-]+/g, '_');
  const map: Record<string, VatTreatment> = {
    exempt: 'exempt',
    exento: 'exempt',
    not_subject: 'not_subject',
    no_sujeto: 'not_subject',
    nosujeto: 'not_subject',
    reverse_charge: 'reverse_charge',
    inversion_sujeto_pasivo: 'reverse_charge',
    inversion: 'reverse_charge',
    isp: 'reverse_charge',
    zero_rate: 'zero_rate',
    tipo_cero: 'zero_rate',
    tipo_0: 'zero_rate',
    other: 'other',
    otro: 'other',
    taxable: 'taxable',
  };
  return map[v];
}

function asConfidence(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (Number.isFinite(n) && n >= 0 && n <= 1) out[key] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

function clampCoord(n: number): number {
  return Math.min(1000, Math.max(0, Math.round(n)));
}

function readBoxCoords(value: unknown): number[] | undefined {
  if (Array.isArray(value) && value.length >= 4) {
    return value.slice(0, 4).map((raw) => (typeof raw === 'number' ? raw : Number(raw)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const x1 = obj.x1 ?? obj.left;
    const y1 = obj.y1 ?? obj.top;
    const x2 = obj.x2 ?? obj.right;
    const y2 = obj.y2 ?? obj.bottom;
    if ([x1, y1, x2, y2].every((n) => n != null)) {
      return [Number(x1), Number(y1), Number(x2), Number(y2)];
    }
  }
  return undefined;
}

/** Normaliza [x1,y1,x2,y2] en 0–1000; descarta cajas degeneradas. */
export function asFieldBox(value: unknown): FieldBox | undefined {
  const nums = readBoxCoords(value);
  if (!nums || nums.some((n) => !Number.isFinite(n))) return undefined;
  let [a, b, c, d] = nums as [number, number, number, number];
  // Si el modelo mandó 0–1 en vez de 0–1000, escalar antes del clamp.
  const looksUnit =
    Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) <= 1.0001
    && Math.max(c - a, d - b, a, b, c, d) > 0;
  if (looksUnit) {
    a *= 1000;
    b *= 1000;
    c *= 1000;
    d *= 1000;
  }
  let x1 = clampCoord(a);
  let y1 = clampCoord(b);
  let x2 = clampCoord(c);
  let y2 = clampCoord(d);
  if (x1 > x2) [x1, x2] = [x2, x1];
  if (y1 > y2) [y1, y2] = [y2, y1];
  if (x2 - x1 < 2 || y2 - y1 < 2) return undefined;
  return [x1, y1, x2, y2];
}

export function asFieldSources(value: unknown): FieldSource[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: FieldSource[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const fieldRaw = asString(row.field);
    if (!fieldRaw || !FIELD_SOURCE_SET.has(fieldRaw) || seen.has(fieldRaw)) continue;
    const quote = asString(row.quote)?.slice(0, 200);
    if (!quote) continue;
    const pageRaw = typeof row.page === 'number' ? row.page : Number(row.page);
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
    const box = asFieldBox(row.box ?? row.bbox_2d ?? row.bbox ?? row.bbox2d);
    seen.add(fieldRaw);
    out.push({
      field: fieldRaw as AssistantFieldSourceField,
      quote,
      page,
      ...(box ? { box } : {}),
    });
  }
  return out.length ? out : undefined;
}

function baseFromTotal(totalCents: number, vatBps: number, irpfBps: number): number | undefined {
  const denom = 10_000 + vatBps - irpfBps;
  if (denom <= 0) return undefined;
  return Math.round((totalCents * 10_000) / denom);
}

function mentionedVatRatesBps(text: string): number[] {
  const found = new Set<number>();
  for (const match of text.matchAll(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/g)) {
    const percent = Number(match[1]?.replace(',', '.'));
    if (!Number.isFinite(percent)) continue;
    const bps = percentToBps(percent);
    if (VAT_SNAP.includes(bps) && bps > 0) found.add(bps);
  }
  return [...found].sort((a, b) => a - b);
}

function recomputeLineFromGross(line: ProposalLine, grossCents: number, vatRateBps: number): ProposalLine {
  const irpfRateBps = line.irpfRateBps ?? 0;
  const taxBaseCents = baseFromTotal(grossCents, vatRateBps, irpfRateBps);
  if (taxBaseCents == null) return line;
  const vatCents = computeVat(taxBaseCents, vatRateBps);
  const irpfWithheldCents = computeIrpfWithholding(taxBaseCents, irpfRateBps);
  const totalCents = computeTotal(taxBaseCents, vatCents, irpfWithheldCents);
  return {
    ...line,
    taxBaseCents,
    vatRateBps,
    vatCents,
    irpfWithheldCents,
    totalCents,
  };
}

/** El precio que aparece menos veces se queda con el tipo menor, si no hay empate. */
function assignMinorityRate(lines: ProposalLine[], rates: number[]): ProposalLine[] {
  if (rates.length !== 2) return lines;
  const [lower, higher] = rates;
  const used = new Set(lines.map((line) => line.vatRateBps ?? 0));
  if (used.size !== 1) return lines;
  const only = [...used][0];
  if (only !== lower && only !== higher) return lines;

  const counts = new Map<number, number>();
  for (const line of lines) {
    if (line.taxBaseCents == null) return lines;
    counts.set(line.taxBaseCents, (counts.get(line.taxBaseCents) ?? 0) + 1);
  }
  if (counts.size < 2) return lines;
  const minCount = Math.min(...counts.values());
  const minority = [...counts.entries()].filter(([, count]) => count === minCount);
  if (minority.length !== 1) return lines;
  const minorityPrice = minority[0]?.[0];
  return lines.map((line) => ({
    ...line,
    vatRateBps: line.taxBaseCents === minorityPrice ? lower : higher,
  }));
}

/**
 * Si la suma de las bases es el total del ticket y la suma con IVA no,
 * esas bases son el precio de estantería (IVA incluido).
 */
function reinterpretInclusivePrices(
  lines: ProposalLine[],
  documentTotalCents: number | undefined,
  summary: string,
): ProposalLine[] {
  if (documentTotalCents == null || lines.length === 0) return lines;
  if (!lines.every((line) => line.taxBaseCents != null && line.totalCents != null && (line.vatRateBps ?? 0) > 0)) {
    return lines;
  }
  const bases = lines.reduce((sum, line) => sum + (line.taxBaseCents ?? 0), 0);
  const totals = lines.reduce((sum, line) => sum + (line.totalCents ?? 0), 0);
  if (!amountsAgree(bases, documentTotalCents, 2) || amountsAgree(totals, documentTotalCents, 2)) return lines;

  const rates = mentionedVatRatesBps(summary);
  const rated = rates.length === 2 ? assignMinorityRate(lines, rates) : lines;
  return rated.map((line) => recomputeLineFromGross(line, line.taxBaseCents ?? 0, line.vatRateBps ?? 0));
}

function matchFile(sourceFile: string | undefined, files: SourceFileMeta[]): SourceFileMeta | undefined {
  if (files.length === 1) return files[0];
  if (!sourceFile) return undefined;
  const wanted = sourceFile.toLowerCase();
  return files.find((file) => file.filename.toLowerCase() === wanted)
    ?? files.find((file) => wanted.includes(file.filename.toLowerCase()) || file.filename.toLowerCase().includes(wanted));
}

function readEnvelope(value: unknown): { summary: string; items: unknown[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('El JSON no es un objeto.');
  }
  const obj = value as Record<string, unknown>;
  const summary = typeof obj.summary === 'string' ? obj.summary.trim().slice(0, 500) : '';
  if (Array.isArray(obj.proposals)) return { summary, items: obj.proposals };
  if (obj.type || obj.concept || obj.taxBaseEuros || obj.partyName) return { summary, items: [obj] };
  return { summary, items: [] };
}

/** El modelo vio varios artículos pero dejó una sola línea, o el IVA único no cuadra con el total. */
export function proposalNeedsLineSplit(proposal: AssistantProposal, summary = ''): boolean {
  const lineCount = proposal.lines?.length ?? 0;
  const blob = [summary, proposal.concept, ...(proposal.lines ?? []).map((line) => line.concept ?? '')].join('\n');
  const mentioned = blob.match(/\b(\d{1,2})\s+art[ií]culos?\b/i);
  const count = mentioned ? Number(mentioned[1]) : 0;
  if (count >= 2 && lineCount < count) return true;
  return lineCount <= 1 && proposal.totalMismatch === true;
}

export function normalizeModelOutput(
  value: unknown,
  opts: {
    files?: SourceFileMeta[];
    temporalCriterion?: 'devengo' | 'caja';
  } = {},
): { summary: string; proposals: AssistantProposal[] } {
  const { summary, items } = readEnvelope(value);
  const files = opts.files ?? [];
  const proposals = items
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    .map((item) => toProposal(item, files, opts.temporalCriterion ?? 'devengo', summary));
  return { summary, proposals };
}

function toLine(
  raw: Record<string, unknown>,
  type: AssistantProposalType,
  fiscalDate: string | undefined,
  headerDefaults: {
    concept?: string;
    categoryKey?: string;
    taxBaseCents?: number;
    vatRateBps?: number;
    irpfRateBps?: number;
    professionalUseBps?: number;
    taxDeductibleBps?: number;
    expenseNature?: 'current' | 'fixed_asset';
    vatTreatment?: VatTreatment;
    coefficientBps?: number;
    inServiceDate?: string;
    notes?: string;
  },
  warnings: string[],
  missingFields: string[],
): ProposalLine {
  const concept = asString(raw.concept)?.slice(0, 500) ?? headerDefaults.concept;
  let taxBaseCents = asEurosToCents(raw.taxBaseEuros ?? raw.taxBaseCents);
  const vatRateBps =
    asPercentBps(raw.vatRatePercent ?? raw.vatRateBps, true) ?? headerDefaults.vatRateBps ?? 0;
  const irpfRateBps =
    asPercentBps(raw.irpfRatePercent ?? raw.irpfRateBps) ?? headerDefaults.irpfRateBps ?? 0;
  const lineTotalCents = asEurosToCents(raw.lineTotalEuros ?? raw.totalEuros ?? raw.totalCents);

  if (taxBaseCents == null && lineTotalCents != null) {
    taxBaseCents = baseFromTotal(lineTotalCents, vatRateBps, irpfRateBps);
  }
  if (taxBaseCents == null) taxBaseCents = headerDefaults.taxBaseCents;

  if (
    raw.vatRatePercent == null &&
    raw.vatRateBps == null &&
    headerDefaults.vatRateBps == null &&
    type !== 'autonomo_fee'
  ) {
    if (!missingFields.includes('vatRateBps')) {
      missingFields.push('vatRateBps');
      warnings.push('No se leyó el IVA en alguna línea; se dejó en 0% para que lo confirmes.');
    }
  }

  const vatCents = taxBaseCents == null ? undefined : computeVat(taxBaseCents, vatRateBps);
  const irpfWithheldCents =
    taxBaseCents == null ? undefined : computeIrpfWithholding(taxBaseCents, irpfRateBps);
  const totalCents =
    taxBaseCents == null || vatCents == null || irpfWithheldCents == null
      ? undefined
      : computeTotal(taxBaseCents, vatCents, irpfWithheldCents);

  const expenseNature =
    type === 'income' || type === 'grant'
      ? 'current'
      : asNature(raw.expenseNature ?? headerDefaults.expenseNature);
  const coefficientBps =
    asPercentBps(raw.coefficientPercent ?? raw.coefficientBps) ?? headerDefaults.coefficientBps;
  if (expenseNature === 'fixed_asset' && (coefficientBps == null || coefficientBps <= 0)) {
    if (!missingFields.includes('coefficientBps')) {
      missingFields.push('coefficientBps');
      warnings.push('Hay una línea de inmovilizado sin coeficiente de amortización.');
    }
  }

  const professionalUseBps =
    asPercentBps(raw.professionalUsePercent ?? raw.professionalUseBps) ??
    headerDefaults.professionalUseBps ??
    10_000;
  const taxDeductibleBps =
    asPercentBps(raw.taxDeductiblePercent ?? raw.taxDeductibleBps) ??
    headerDefaults.taxDeductibleBps ??
    10_000;

  if (!concept) missingFields.push('concept');
  if (taxBaseCents == null) missingFields.push('taxBaseCents');

  return {
    id: randomUUID(),
    concept,
    categoryKey: asString(raw.categoryKey)?.slice(0, 80) ?? headerDefaults.categoryKey,
    taxBaseCents,
    vatRateBps,
    vatCents,
    irpfRateBps,
    irpfWithheldCents,
    totalCents,
    professionalUseBps,
    taxDeductibleBps,
    deductionOrigin: 'model',
    expenseNature,
    vatTreatment: asTreatment(raw.vatTreatment) ?? headerDefaults.vatTreatment,
    coefficientBps,
    inServiceDate:
      asDate(raw.inServiceDate) ??
      headerDefaults.inServiceDate ??
      (expenseNature === 'fixed_asset' ? fiscalDate : undefined),
    notes: asString(raw.notes)?.slice(0, 2000) ?? headerDefaults.notes,
    fieldSources: asFieldSources(raw.fieldSources),
  };
}

function toProposal(
  item: Record<string, unknown>,
  files: SourceFileMeta[],
  temporalCriterion: 'devengo' | 'caja',
  summary: string,
): AssistantProposal {
  const warnings: string[] = [];
  const missingFields: string[] = [];
  const invoiceNumber = asString(item.invoiceNumber)?.slice(0, 100);
  const type = asType(item.type);
  const documentKind = asKind(item.documentKind, invoiceNumber, type);
  const invoiceDate = asDate(item.invoiceDate);
  const settlementDate = asDate(item.settlementDate);
  let fiscalDate = asDate(item.fiscalDate);
  if (!fiscalDate && temporalCriterion === 'caja' && settlementDate) fiscalDate = settlementDate;
  if (!fiscalDate) fiscalDate = invoiceDate;

  const headerTaxBase = asEurosToCents(item.taxBaseEuros ?? item.taxBaseCents);
  const headerVat = asPercentBps(item.vatRatePercent ?? item.vatRateBps, true);
  const headerIrpf = asPercentBps(item.irpfRatePercent ?? item.irpfRateBps) ?? 0;
  const documentTotalCents = asEurosToCents(item.documentTotalEuros ?? item.totalEuros ?? item.totalCents);

  const headerDefaults = {
    concept: asString(item.concept)?.slice(0, 500),
    categoryKey: asString(item.categoryKey)?.slice(0, 80),
    taxBaseCents:
      headerTaxBase ??
      (documentTotalCents != null && headerVat != null
        ? baseFromTotal(documentTotalCents, headerVat, headerIrpf)
        : undefined),
    vatRateBps: headerVat,
    irpfRateBps: headerIrpf,
    professionalUseBps: asPercentBps(item.professionalUsePercent ?? item.professionalUseBps) ?? 10_000,
    taxDeductibleBps: asPercentBps(item.taxDeductiblePercent ?? item.taxDeductibleBps) ?? 10_000,
    expenseNature:
      type === 'income' || type === 'grant' ? ('current' as const) : asNature(item.expenseNature),
    vatTreatment: asTreatment(item.vatTreatment),
    coefficientBps: asPercentBps(item.coefficientPercent ?? item.coefficientBps),
    inServiceDate: asDate(item.inServiceDate),
    notes: asString(item.notes)?.slice(0, 2000),
  };

  const rawLines = Array.isArray(item.lines)
    ? item.lines.filter(
        (row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object' && !Array.isArray(row),
      )
    : [];
  const lineInputs = rawLines.length
    ? rawLines
    : [
        {
          concept: item.concept,
          taxBaseEuros: item.taxBaseEuros ?? item.taxBaseCents,
          vatRatePercent: item.vatRatePercent ?? item.vatRateBps,
          lineTotalEuros: item.documentTotalEuros ?? item.totalEuros ?? item.totalCents,
          irpfRatePercent: item.irpfRatePercent ?? item.irpfRateBps,
          categoryKey: item.categoryKey,
          expenseNature: item.expenseNature,
          professionalUsePercent: item.professionalUsePercent ?? item.professionalUseBps,
          taxDeductiblePercent: item.taxDeductiblePercent ?? item.taxDeductibleBps,
          vatTreatment: item.vatTreatment,
          coefficientPercent: item.coefficientPercent ?? item.coefficientBps,
          inServiceDate: item.inServiceDate,
          notes: item.notes,
        },
      ];

  const parsedLines = lineInputs.map((row) =>
    toLine(row, type, fiscalDate, headerDefaults, warnings, missingFields),
  );
  const rateText = [summary, asString(item.notes), asString(item.concept)].filter(Boolean).join('\n');
  const lines = reinterpretInclusivePrices(parsedLines, documentTotalCents, rateText);

  const linesTotal = lines.reduce((sum, line) => sum + (line.totalCents ?? 0), 0);
  const allLinesHaveTotal = lines.every((line) => line.totalCents != null);
  const totalMismatch =
    allLinesHaveTotal &&
    documentTotalCents != null &&
    !amountsAgree(linesTotal, documentTotalCents, 2);

  if (totalMismatch && documentTotalCents != null) {
    warnings.push(
      `El total del documento (${(documentTotalCents / 100).toFixed(2)} €) no cuadra con la suma de líneas (${(linesTotal / 100).toFixed(2)} €).`,
    );
  }

  if (!invoiceDate) missingFields.push('invoiceDate');
  if (!fiscalDate) missingFields.push('fiscalDate');

  const file = matchFile(asString(item.sourceFile), files);
  if (file?.truncated) {
    warnings.push('Solo se leyeron las 3 primeras páginas de este documento.');
  }

  const kind: 'invoice' | 'ticket' = documentKind === 'ticket' ? 'ticket' : 'invoice';
  const partyNif =
    kind === 'ticket'
      ? undefined
      : asString(item.partyNif)?.replace(/\s/g, '').toUpperCase().slice(0, 20);
  const first = lines[0];

  return {
    id: randomUUID(),
    status: 'pending',
    documentKind: kind,
    type,
    invoiceDate,
    fiscalDate,
    dueDate: asDate(item.dueDate),
    settlementDate,
    invoiceNumber,
    partyName: asString(item.partyName)?.slice(0, 200),
    partyNif,
    concept: first?.concept,
    categoryKey: first?.categoryKey,
    taxBaseCents: first?.taxBaseCents,
    vatRateBps: first?.vatRateBps,
    vatCents: first?.vatCents,
    irpfRateBps: first?.irpfRateBps,
    irpfWithheldCents: first?.irpfWithheldCents,
    totalCents: allLinesHaveTotal ? linesTotal : first?.totalCents,
    documentTotalCents,
    totalMismatch,
    professionalUseBps: first?.professionalUseBps,
    taxDeductibleBps: first?.taxDeductibleBps,
    deductionOrigin: 'model',
    expenseNature: first?.expenseNature,
    vatTreatment: first?.vatTreatment,
    coefficientBps: first?.coefficientBps,
    inServiceDate: first?.inServiceDate,
    notes: asString(item.notes)?.slice(0, 2000),
    evidence: asString(item.evidence)?.slice(0, 400),
    fieldSources: asFieldSources(item.fieldSources),
    confidence: asConfidence(item.confidence),
    missingFields: [...new Set(missingFields)],
    warnings,
    fileId: file?.id,
    lines,
    pagesTruncated: file?.truncated,
  };
}

export function constrainCategory(proposal: AssistantProposal, keys: Set<string>): AssistantProposal {
  if (keys.size === 0) return proposal;
  const warnings = [...(proposal.warnings ?? [])];
  const lines = (proposal.lines ?? []).map((line) => {
    if (!line.categoryKey || keys.has(line.categoryKey)) return line;
    const dropped = line.categoryKey;
    warnings.push(`La categoría «${dropped}» no está en tus categorías y se dejó vacía.`);
    return { ...line, categoryKey: undefined };
  });
  let categoryKey = proposal.categoryKey;
  if (categoryKey && !keys.has(categoryKey)) {
    warnings.push(`La categoría «${categoryKey}» no está en tus categorías y se dejó vacía.`);
    categoryKey = undefined;
  }
  return {
    ...proposal,
    categoryKey,
    lines: lines.length ? lines : proposal.lines,
    warnings: warnings.length ? [...new Set(warnings)] : proposal.warnings,
  };
}

export function missingFieldLabels(fields: string[] | undefined): string[] {
  return (fields ?? []).map((field) => FIELD_LABELS[field] ?? field);
}
