import {
  bpsToPercent,
  computeIrpfWithholding,
  computeTotal,
  computeVat,
  parseEurosToCents,
  percentToBps,
  VatTreatments,
  type AssistantFieldSourceField,
  type AssistantProposal,
  type AssistantProposalType,
  type ExpenseNature,
} from '@autonomous/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/primitives';

const FIELD_SOURCE_LABELS: Record<AssistantFieldSourceField, string> = {
  invoiceDate: 'Fecha',
  invoiceNumber: 'Número',
  partyName: 'Tercero',
  partyNif: 'NIF',
  taxBaseEuros: 'Base',
  vatRatePercent: 'IVA %',
  documentTotalEuros: 'Total',
  concept: 'Concepto',
};

function OriginPagePreview({
  pageUrl,
  page,
  box,
  label,
}: {
  pageUrl: string;
  page: number;
  box?: [number, number, number, number];
  label: string;
}) {
  const imgRef = useRef<HTMLImageElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);

  const measure = () => {
    const img = imgRef.current;
    if (!img) return;
    const w = img.clientWidth;
    const h = img.clientHeight;
    if (w > 0 && h > 0) setSize({ w, h });
  };

  useEffect(() => {
    setSize(null);
  }, [pageUrl]);

  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    ro?.observe(img);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [pageUrl]);

  useEffect(() => {
    if (!box || !highlightRef.current) return;
    highlightRef.current.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  }, [box, pageUrl, size?.w, size?.h]);

  const highlightStyle = useMemo((): React.CSSProperties | null => {
    if (!box || !size) return null;
    const [x1, y1, x2, y2] = box;
    return {
      left: (x1 / 1000) * size.w,
      top: (y1 / 1000) * size.h,
      width: Math.max(4, ((x2 - x1) / 1000) * size.w),
      height: Math.max(4, ((y2 - y1) / 1000) * size.h),
    };
  }, [box, size]);

  return (
    <div className="relative min-h-48 flex-1 overflow-auto border border-surface-border bg-surface">
      <div className="relative mx-auto w-fit max-w-full p-2">
        <img
          ref={imgRef}
          src={pageUrl}
          alt={`Página ${page} del documento`}
          className="block max-h-[60vh] max-w-full"
          onLoad={measure}
        />
        {highlightStyle && (
          <div
            ref={highlightRef}
            className="pointer-events-none absolute z-10 border-[3px] border-surface-warn outline outline-2 outline-offset-1 outline-surface-warn"
            style={highlightStyle}
            aria-label={`Zona de ${label}`}
          >
            <div className="absolute inset-0 bg-surface-accent-soft opacity-50" aria-hidden />
            <span className="absolute -top-6 left-0 whitespace-nowrap border border-surface-warn bg-surface-panel px-1.5 py-0.5 text-[11px] font-medium text-surface-ink">
              {label}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

const TYPES: { value: AssistantProposalType; label: string }[] = [
  { value: 'expense', label: 'Gasto (entrante)' },
  { value: 'income', label: 'Factura emitida (saliente)' },
  { value: 'autonomo_fee', label: 'Cuota de autónomo' },
  { value: 'grant', label: 'Subvención' },
];

const VAT_REASONS: { value: string; label: string }[] = [
  { value: '', label: 'Elige un motivo' },
  { value: 'exempt', label: 'Exento' },
  { value: 'not_subject', label: 'No sujeto' },
  { value: 'reverse_charge', label: 'Inversión del sujeto pasivo' },
  { value: 'zero_rate', label: 'Tipo cero' },
  { value: 'other', label: 'Otro' },
];

const ZOOM_MIN = 1;
const ZOOM_MAX = 5;
const ZOOM_STEP = 0.15;

type Category = { key: string; name: string; type: string };

type HeaderState = {
  documentKind: 'invoice' | 'ticket';
  type: AssistantProposalType;
  invoiceDate: string;
  fiscalDate: string;
  dueDate: string;
  settlementDate: string;
  invoiceNumber: string;
  partyName: string;
  partyNif: string;
};

type LineState = {
  key: string;
  concept: string;
  categoryKey: string;
  taxBase: string;
  vatRate: string;
  irpfRate: string;
  professionalUse: string;
  taxDeductible: string;
  expenseNature: ExpenseNature;
  vatTreatment: string;
  coefficient: string;
  inServiceDate: string;
  notes: string;
};

function moneyInput(cents?: number): string {
  if (cents == null) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

function percentInput(bps?: number): string {
  if (bps == null) return '';
  const value = bpsToPercent(bps);
  return Number.isInteger(value) ? String(value) : String(value).replace('.', ',');
}

function moneyLabel(cents: number): string {
  return `${(cents / 100).toFixed(2).replace('.', ',')} €`;
}

function readPercent(raw: string): number {
  const n = Number(raw.replace('%', '').replace(',', '.').trim());
  if (!Number.isFinite(n)) return 0;
  return percentToBps(n);
}

function newLineKey(): string {
  return `line-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyLine(): LineState {
  return {
    key: newLineKey(),
    concept: '',
    categoryKey: '',
    taxBase: '',
    vatRate: '21',
    irpfRate: '0',
    professionalUse: '100',
    taxDeductible: '100',
    expenseNature: 'current',
    vatTreatment: '',
    coefficient: '',
    inServiceDate: '',
    notes: '',
  };
}

function fromProposal(proposal: AssistantProposal): { header: HeaderState; lines: LineState[] } {
  const header: HeaderState = {
    documentKind: proposal.documentKind,
    type: proposal.type,
    invoiceDate: proposal.invoiceDate ?? '',
    fiscalDate: proposal.fiscalDate ?? '',
    dueDate: proposal.dueDate ?? '',
    settlementDate: proposal.settlementDate ?? '',
    invoiceNumber: proposal.invoiceNumber ?? '',
    partyName: proposal.partyName ?? '',
    partyNif: proposal.partyNif ?? '',
  };
  const sourceLines = proposal.lines?.length
    ? proposal.lines
    : [
        {
          concept: proposal.concept,
          categoryKey: proposal.categoryKey,
          taxBaseCents: proposal.taxBaseCents,
          vatRateBps: proposal.vatRateBps,
          irpfRateBps: proposal.irpfRateBps,
          professionalUseBps: proposal.professionalUseBps,
          taxDeductibleBps: proposal.taxDeductibleBps,
          expenseNature: proposal.expenseNature,
          vatTreatment: proposal.vatTreatment,
          coefficientBps: proposal.coefficientBps,
          inServiceDate: proposal.inServiceDate,
          notes: proposal.notes,
        },
      ];
  const lines = sourceLines.map((line) => ({
    key: ('id' in line && typeof line.id === 'string' ? line.id : newLineKey()),
    concept: line.concept ?? '',
    categoryKey: line.categoryKey ?? '',
    taxBase: moneyInput(line.taxBaseCents),
    vatRate: percentInput(line.vatRateBps),
    irpfRate: percentInput(line.irpfRateBps ?? 0),
    professionalUse: percentInput(line.professionalUseBps ?? 10_000),
    taxDeductible: percentInput(line.taxDeductibleBps ?? 10_000),
    expenseNature: line.expenseNature ?? 'current',
    vatTreatment: line.vatTreatment ?? '',
    coefficient: percentInput(line.coefficientBps),
    inServiceDate: line.inServiceDate ?? '',
    notes: line.notes ?? '',
  }));
  return { header, lines: lines.length ? lines : [emptyLine()] };
}

const fieldClass = 'mt-0.5 w-full border border-surface-border bg-surface-field px-2 py-1 text-ui';
const readonlyFieldClass = `${fieldClass} text-surface-muted`;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-[11px] text-surface-muted">
      {label}
      {children}
    </label>
  );
}

function lineComputed(line: LineState) {
  try {
    if (!line.taxBase.trim()) return null;
    const base = parseEurosToCents(line.taxBase);
    const vatRate = readPercent(line.vatRate);
    const irpfRate = readPercent(line.irpfRate);
    const vat = computeVat(base, vatRate);
    const irpf = computeIrpfWithholding(base, irpfRate);
    return { base, vatRate, irpfRate, vat, irpf, total: computeTotal(base, vat, irpf) };
  } catch {
    return null;
  }
}

export function ProposalCard({
  proposal,
  categories,
  previewUrl,
  previewMime,
  busy,
  onAccept,
  onDiscard,
  onRetry,
}: {
  proposal: AssistantProposal;
  categories: Category[];
  previewUrl?: string;
  previewMime?: string;
  busy: boolean;
  onAccept: (body: Record<string, unknown>) => Promise<void>;
  onDiscard: () => Promise<void>;
  onRetry: (note: string) => Promise<void>;
}) {
  const initial = fromProposal(proposal);
  const [header, setHeader] = useState<HeaderState>(() => initial.header);
  const [lines, setLines] = useState<LineState[]>(() => initial.lines);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [originOpen, setOriginOpen] = useState(false);
  const [originIndex, setOriginIndex] = useState(0);
  const [zoomScale, setZoomScale] = useState(1);
  const [zoomOrigin, setZoomOrigin] = useState('50% 50%');
  const imageRef = useRef<HTMLImageElement>(null);
  const pdfPreview = Boolean(previewUrl && previewMime === 'application/pdf');
  const imagePreview = Boolean(previewUrl && previewMime?.startsWith('image/'));
  const isTicket = header.documentKind === 'ticket';
  const fieldSources = proposal.fieldSources ?? [];
  const canShowOrigin = Boolean(previewUrl && fieldSources.length > 0);
  const activeSource = fieldSources[originIndex] ?? fieldSources[0];
  const pageImageUrl =
    previewUrl && activeSource ? `${previewUrl}/pages/${activeSource.page}` : undefined;

  const closePreview = () => {
    setPreviewOpen(false);
    setZoomScale(1);
    setZoomOrigin('50% 50%');
  };

  const closeOrigin = () => {
    setOriginOpen(false);
  };

  useEffect(() => {
    const next = fromProposal(proposal);
    setHeader(next.header);
    setLines(next.lines);
    setError(null);
    closePreview();
    closeOrigin();
    setOriginIndex(0);
  }, [proposal]);

  useEffect(() => {
    if (!previewOpen && !originOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (originOpen) closeOrigin();
      else closePreview();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewOpen, originOpen]);

  useEffect(() => {
    if (!previewOpen || !imagePreview) return;
    const onWheel = (event: WheelEvent) => {
      const img = imageRef.current;
      if (!img) return;
      event.preventDefault();
      const rect = img.getBoundingClientRect();
      const x = ((event.clientX - rect.left) / rect.width) * 100;
      const y = ((event.clientY - rect.top) / rect.height) * 100;
      setZoomOrigin(`${Math.min(100, Math.max(0, x))}% ${Math.min(100, Math.max(0, y))}%`);
      setZoomScale((current) => {
        const next = event.deltaY < 0 ? current + ZOOM_STEP : current - ZOOM_STEP;
        return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(next * 100) / 100));
      });
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [previewOpen, imagePreview]);

  const setHeaderField = <K extends keyof HeaderState>(key: K, value: HeaderState[K]) => {
    setHeader((current) => ({ ...current, [key]: value }));
  };

  const setDocumentKind = (value: HeaderState['documentKind']) => {
    setHeader((current) => ({
      ...current,
      documentKind: value,
      partyNif: value === 'ticket' ? '' : current.partyNif,
    }));
  };

  const patchLine = (key: string, patch: Partial<LineState>) => {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const computedLines = useMemo(
    () => lines.map((line) => ({ key: line.key, computed: lineComputed(line) })),
    [lines],
  );

  const linesSum = computedLines.reduce((sum, item) => sum + (item.computed?.total ?? 0), 0);
  const allLinesOk = computedLines.every((item) => item.computed);
  const documentTotal = proposal.documentTotalCents;
  const sumMismatch =
    allLinesOk && documentTotal != null && Math.abs(linesSum - documentTotal) > 2;

  const blockers: string[] = [];
  if (!header.invoiceDate) blockers.push('fecha');
  if (!header.fiscalDate) blockers.push('fecha fiscal');
  for (const [index, line] of lines.entries()) {
    if (!line.concept.trim()) blockers.push(`concepto (línea ${index + 1})`);
    if (!computedLines[index]?.computed) blockers.push(`base (línea ${index + 1})`);
    if (line.expenseNature === 'fixed_asset' && readPercent(line.coefficient) <= 0) {
      blockers.push(`coeficiente (línea ${index + 1})`);
    }
  }

  const accept = async () => {
    if (!allLinesOk || blockers.length) return;
    setError(null);
    try {
      await onAccept({
        documentKind: header.documentKind,
        type: header.type,
        invoiceDate: header.invoiceDate,
        fiscalDate: header.fiscalDate,
        dueDate: header.dueDate,
        settlementDate: header.settlementDate,
        invoiceNumber: header.invoiceNumber,
        partyName: header.partyName,
        partyNif: isTicket ? '' : header.partyNif,
        lines: lines.map((line, index) => {
          const computed = computedLines[index]!.computed!;
          const vatTreatment =
            computed.vatRate === 0 &&
            line.vatTreatment &&
            (VatTreatments as readonly string[]).includes(line.vatTreatment)
              ? line.vatTreatment
              : undefined;
          return {
            concept: line.concept.trim(),
            categoryKey: line.categoryKey,
            taxBaseCents: computed.base,
            vatRateBps: computed.vatRate,
            irpfRateBps: computed.irpfRate,
            professionalUseBps: isTicket ? readPercent(line.professionalUse) : readPercent(line.professionalUse),
            taxDeductibleBps: readPercent(line.taxDeductible),
            expenseNature: line.expenseNature,
            vatTreatment,
            coefficientBps: line.expenseNature === 'fixed_asset' ? readPercent(line.coefficient) : undefined,
            inServiceDate: line.inServiceDate,
            notes: line.notes,
          };
        }),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    }
  };

  return (
    <article className="border border-surface-border bg-surface-panel p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-[13px] font-semibold text-surface-ink">Movimiento propuesto</h3>
        <span className="text-[11px] text-surface-muted">
          {lines.length} {lines.length === 1 ? 'artículo' : 'artículos'}
        </span>
      </div>
      <div className={previewUrl ? 'grid gap-3 lg:grid-cols-[220px_1fr]' : 'grid gap-3'}>
        {previewUrl && (imagePreview || pdfPreview) && (
          <div className="min-h-24 border border-surface-border bg-surface p-2">
            <div className="relative">
              {imagePreview && (
                <img src={previewUrl} alt="" className="max-h-64 w-full object-contain" />
              )}
              {pdfPreview && (
                <iframe title="Miniatura del PDF" src={previewUrl} className="pointer-events-none h-64 w-full" />
              )}
              <button
                type="button"
                className="absolute inset-0 cursor-zoom-in"
                onClick={() => setPreviewOpen(true)}
                aria-label="Ver el documento a pantalla completa"
              />
            </div>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Documento">
            <select
              className={fieldClass}
              value={header.documentKind}
              onChange={(e) => setDocumentKind(e.target.value as HeaderState['documentKind'])}
            >
              <option value="invoice">Factura</option>
              <option value="ticket">Ticket o gasto sin factura</option>
            </select>
          </Field>
          <Field label="Tipo">
            <select
              className={fieldClass}
              value={header.type}
              onChange={(e) => setHeaderField('type', e.target.value as AssistantProposalType)}
            >
              {TYPES.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
          </Field>
          <Field label="Fecha de factura">
            <input type="date" className={fieldClass} value={header.invoiceDate} onChange={(e) => setHeaderField('invoiceDate', e.target.value)} />
          </Field>
          <Field label="Fecha fiscal">
            <input type="date" className={fieldClass} value={header.fiscalDate} onChange={(e) => setHeaderField('fiscalDate', e.target.value)} />
          </Field>
          <Field label="Vencimiento">
            <input type="date" className={fieldClass} value={header.dueDate} onChange={(e) => setHeaderField('dueDate', e.target.value)} />
          </Field>
          <Field label="Cobro o pago">
            <input type="date" className={fieldClass} value={header.settlementDate} onChange={(e) => setHeaderField('settlementDate', e.target.value)} />
          </Field>
          <Field label="Número">
            <input className={fieldClass} value={header.invoiceNumber} onChange={(e) => setHeaderField('invoiceNumber', e.target.value)} />
          </Field>
          <Field label="Tercero">
            <input className={fieldClass} value={header.partyName} onChange={(e) => setHeaderField('partyName', e.target.value)} />
          </Field>
          {!isTicket && (
            <Field label="NIF">
              <input className={fieldClass} value={header.partyNif} onChange={(e) => setHeaderField('partyNif', e.target.value)} />
            </Field>
          )}
        </div>
      </div>

      <div className="mt-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-[12px] font-semibold text-surface-ink">Artículos</h4>
          <Button variant="default" disabled={busy} onClick={() => setLines((current) => [...current, emptyLine()])}>
            Añadir línea
          </Button>
        </div>
        {lines.map((line, index) => {
          const computed = computedLines[index]?.computed;
          return (
            <div key={line.key} className="border border-surface-border bg-surface p-2">
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-[11px] font-medium text-surface-ink">Línea {index + 1}</p>
                {lines.length > 1 && (
                  <Button
                    variant="default"
                    disabled={busy}
                    onClick={() => setLines((current) => current.filter((item) => item.key !== line.key))}
                  >
                    Quitar
                  </Button>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Concepto">
                  <input className={fieldClass} value={line.concept} onChange={(e) => patchLine(line.key, { concept: e.target.value })} />
                </Field>
                <Field label="Categoría">
                  <input
                    className={fieldClass}
                    list={`assistant-categories-${proposal.id}`}
                    value={line.categoryKey}
                    onChange={(e) => patchLine(line.key, { categoryKey: e.target.value })}
                  />
                </Field>
                <Field label="Base (€)">
                  <input className={fieldClass} value={line.taxBase} onChange={(e) => patchLine(line.key, { taxBase: e.target.value })} />
                </Field>
                <Field label="IVA %">
                  <input className={fieldClass} value={line.vatRate} onChange={(e) => patchLine(line.key, { vatRate: e.target.value })} />
                </Field>
                <Field label="IVA €">
                  <input className={readonlyFieldClass} readOnly value={computed ? moneyLabel(computed.vat) : ''} />
                </Field>
                <Field label="IRPF %">
                  <input className={fieldClass} value={line.irpfRate} onChange={(e) => patchLine(line.key, { irpfRate: e.target.value })} />
                </Field>
                <Field label="Total €">
                  <input className={readonlyFieldClass} readOnly value={computed ? moneyLabel(computed.total) : ''} />
                </Field>
                <Field label="Naturaleza">
                  <select
                    className={fieldClass}
                    value={line.expenseNature}
                    onChange={(e) => patchLine(line.key, { expenseNature: e.target.value as ExpenseNature })}
                  >
                    <option value="current">Corriente</option>
                    <option value="fixed_asset">Inmovilizado</option>
                  </select>
                </Field>
                {!isTicket && (
                  <>
                    <Field label="Uso profesional %">
                      <input className={fieldClass} value={line.professionalUse} onChange={(e) => patchLine(line.key, { professionalUse: e.target.value })} />
                    </Field>
                    <Field label="Deducible %">
                      <input className={fieldClass} value={line.taxDeductible} onChange={(e) => patchLine(line.key, { taxDeductible: e.target.value })} />
                    </Field>
                  </>
                )}
                {isTicket && (
                  <Field label="Deducible %">
                    <input className={fieldClass} value={line.taxDeductible} onChange={(e) => patchLine(line.key, { taxDeductible: e.target.value })} />
                  </Field>
                )}
                {computed?.vatRate === 0 && (
                  <Field label="Motivo IVA 0%">
                    <select className={fieldClass} value={line.vatTreatment} onChange={(e) => patchLine(line.key, { vatTreatment: e.target.value })}>
                      {VAT_REASONS.map((item) => (
                        <option key={item.value || 'empty'} value={item.value}>{item.label}</option>
                      ))}
                    </select>
                  </Field>
                )}
                {line.expenseNature === 'fixed_asset' && (
                  <>
                    <Field label="Coeficiente %">
                      <input className={fieldClass} value={line.coefficient} onChange={(e) => patchLine(line.key, { coefficient: e.target.value })} />
                    </Field>
                    <Field label="Puesta en marcha">
                      <input type="date" className={fieldClass} value={line.inServiceDate} onChange={(e) => patchLine(line.key, { inServiceDate: e.target.value })} />
                    </Field>
                  </>
                )}
                <Field label="Notas">
                  <input className={fieldClass} value={line.notes} onChange={(e) => patchLine(line.key, { notes: e.target.value })} />
                </Field>
              </div>
            </div>
          );
        })}
      </div>

      <datalist id={`assistant-categories-${proposal.id}`}>
        {categories.map((category) => (
          <option key={category.key} value={category.key}>{category.name}</option>
        ))}
      </datalist>

      <div className="mt-2 space-y-1 text-[12px]">
        {allLinesOk && (
          <p className="text-surface-muted">
            Suma de líneas: <span className="font-medium text-surface-ink">{moneyLabel(linesSum)}</span>
            {documentTotal != null && (
              <> · Total documento: <span className="font-medium text-surface-ink">{moneyLabel(documentTotal)}</span></>
            )}
          </p>
        )}
        {sumMismatch && (
          <p className="text-surface-warn" role="status">
            La suma de líneas no cuadra con el total del documento.
          </p>
        )}
      </div>

      {(proposal.warnings ?? []).length > 0 && (
        <ul className="mt-1 list-disc pl-4 text-[12px] text-surface-warn">
          {proposal.warnings?.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {blockers.length > 0 && (
        <p className="mt-1 text-[12px] text-surface-muted">Antes de aceptar: {blockers.join(', ')}.</p>
      )}
      {error && <p className="mt-1 text-[12px] text-surface-danger" role="alert">{error}</p>}

      <div className="mt-2 flex flex-wrap items-end gap-2">
        <Button variant="primary" disabled={busy || blockers.length > 0} onClick={() => void accept()}>
          Aceptar
        </Button>
        <Button variant="default" disabled={busy} onClick={() => void onDiscard().catch((err: unknown) => setError(err instanceof Error ? err.message : 'No se pudo descartar.'))}>
          Descartar
        </Button>
        {canShowOrigin && (
          <Button
            variant="default"
            disabled={busy}
            onClick={() => {
              setOriginIndex(0);
              setOriginOpen(true);
            }}
          >
            Ver origen
          </Button>
        )}
        <label className="min-w-48 flex-1 text-[11px] text-surface-muted">
          Corrección para volver a leer
          <input className={fieldClass} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Es un ticket, no una factura" />
        </label>
        <Button
          variant="default"
          disabled={busy}
          onClick={() => void onRetry(note).catch((err: unknown) => setError(err instanceof Error ? err.message : 'No se pudo volver a leer.'))}
        >
          Volver a reconocer
        </Button>
      </div>

      {previewOpen && previewUrl && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black"
          role="dialog"
          aria-modal="true"
          aria-label="Documento a pantalla completa"
          onClick={closePreview}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-white" onClick={(event) => event.stopPropagation()}>
            <p className="text-[13px]">Documento</p>
            <Button onClick={closePreview}>Cerrar</Button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            {imagePreview ? (
              <img
                ref={imageRef}
                src={previewUrl}
                alt="Documento adjunto"
                className="h-full w-full cursor-zoom-out object-contain"
                style={{ transform: `scale(${zoomScale})`, transformOrigin: zoomOrigin }}
                onClick={closePreview}
              />
            ) : (
              <iframe title="Documento" src={previewUrl} className="h-full w-full bg-surface-field" />
            )}
          </div>
        </div>
      )}

      {originOpen && canShowOrigin && activeSource && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Origen de los datos en el documento"
          onClick={closeOrigin}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden border border-surface-border bg-surface-panel shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-surface-border px-3 py-2">
              <h4 className="text-[13px] font-semibold text-surface-ink">Origen del documento</h4>
              <Button onClick={closeOrigin}>Cerrar</Button>
            </div>
            <div className="grid min-h-0 flex-1 gap-0 md:grid-cols-[220px_1fr]">
              <ul className="max-h-48 overflow-y-auto border-b border-surface-border md:max-h-none md:border-b-0 md:border-r">
                {fieldSources.map((source, index) => {
                  const selected = index === originIndex;
                  return (
                    <li key={`${source.field}-${source.page}-${index}`}>
                      <button
                        type="button"
                        className={`block w-full px-3 py-2 text-left text-[12px] ${
                          selected ? 'bg-surface-accent-soft text-surface-ink' : 'text-surface-muted hover:bg-surface'
                        }`}
                        onClick={() => setOriginIndex(index)}
                        aria-current={selected ? 'true' : undefined}
                      >
                        <span className="block font-medium text-surface-ink">
                          {FIELD_SOURCE_LABELS[source.field] ?? source.field}
                          {source.box ? '' : ' · sin zona'}
                        </span>
                        <span className="mt-0.5 line-clamp-2 block">{source.quote}</span>
                        <span className="mt-0.5 block text-[11px]">Pág. {source.page}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <div className="flex min-h-0 flex-col gap-2 p-3">
                <p className="text-[12px] text-surface-muted">
                  <span className="font-medium text-surface-ink">
                    {FIELD_SOURCE_LABELS[activeSource.field] ?? activeSource.field}:
                  </span>{' '}
                  «{activeSource.quote}»
                </p>
                {pageImageUrl && (
                  <OriginPagePreview
                    pageUrl={pageImageUrl}
                    page={activeSource.page}
                    box={activeSource.box}
                    label={FIELD_SOURCE_LABELS[activeSource.field] ?? activeSource.field}
                  />
                )}
                {!activeSource.box && (
                  <p className="text-[11px] text-surface-muted">
                    El modelo no marcó la zona exacta; se muestra la página completa.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
