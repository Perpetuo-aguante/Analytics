import { query } from "./db";
import { countryKey, countryLabel } from "./geo";
import { isPaidType } from "./subscriber-queries";

// Bajas de suscriptores (/suscriptores/bajas).
//
// Qué es una baja. Dos casos, que la página distingue:
//
// 1. «Canceló»: el export de Substack trae su `cancel_date`. Se cuenta el
//    día de esa fecha.
// 2. «Dejó de aparecer»: no tiene fecha de baja, pero estaba en una carga y
//    ya no está en la más reciente (se comparan las cargas entre sí: su
//    última foto es anterior a la última carga). Substack los borra de la
//    lista, así que no hay fecha exacta: se cuenta el día de la primera
//    carga en que ya no estaba, que es cuando nos enteramos.
//
// Los datos de comportamiento (open rate, correos abiertos…) salen de la
// última foto que tenemos de cada persona, o sea la más cercana a su baja.
// Dos límites que la página dice en pantalla:
//
//   - Una carga incompleta (un export cortado) haría parecer que muchos
//     «dejaron de aparecer» de golpe. Un pico de ese tipo en el día de una
//     carga conviene contrastarlo antes de leerlo como una ola de bajas.
//   - El país es el actual en la base, no necesariamente el de entonces.

export const CHURN_WINDOWS = [
  { key: "30", label: "30 días", days: 30 },
  { key: "90", label: "90 días", days: 90 },
  { key: "180", label: "6 meses", days: 180 },
  { key: "365", label: "1 año", days: 365 },
] as const;
export type ChurnWindow = (typeof CHURN_WINDOWS)[number];
export const DEFAULT_CHURN_WINDOW = "90";

export function parseChurnWindow(value: string | undefined): ChurnWindow {
  return CHURN_WINDOWS.find((w) => w.key === value) ?? CHURN_WINDOWS.find((w) => w.key === DEFAULT_CHURN_WINDOW)!;
}

// Lectura de open rate al darse de baja. Por debajo de LOW son lectores que
// ya no abrían: la baja es depuración (de la lista o de ellos). Por encima
// de HIGH abrían casi todo: se fueron por algo que les molestó. En medio no
// hay una lectura clara. Los cortes son una convención, no un dato.
export const OPEN_RATE_LOW = 0.2;
export const OPEN_RATE_HIGH = 0.6;

export type OpenBand = "bajo" | "medio" | "alto" | "sin-dato";

export function openBand(rate: number | null): OpenBand {
  if (rate == null) return "sin-dato";
  if (rate < OPEN_RATE_LOW) return "bajo";
  if (rate >= OPEN_RATE_HIGH) return "alto";
  return "medio";
}

export const BAND_LABEL: Record<OpenBand, string> = {
  bajo: "Bajo (depuración)",
  medio: "Medio",
  alto: "Alto (se enojaron)",
  "sin-dato": "Sin correos recibidos",
};

export const COUNTRY_FILTER_LIMIT = 8;

type RawChurn = {
  subscriber_id: string;
  email: string;
  kind: "cancelo" | "desaparecio";
  churn_date: string;
  last_seen: string;
  country: string | null;
  type: string | null;
  start_date: string | null;
  source: string | null;
  open_rate: number | null;
  emails_received_6mo: number | null;
  emails_opened_30d: number | null;
  post_views_30d: number | null;
  days_active_30d: number | null;
  activity: number | null;
};

export type ChurnRecord = {
  id: string;
  email: string;
  kind: RawChurn["kind"];
  date: string;
  lastSeen: string;
  countryKey: string;
  countryLabel: string;
  paid: boolean;
  tenureDays: number | null;
  source: string | null;
  openRate: number | null;
  band: OpenBand;
  emailsOpened30d: number | null;
  postViews30d: number | null;
  daysActive30d: number | null;
};

export type ChurnSummary = {
  count: number;
  /** Promedio de open rate sobre quienes tienen dato; null si ninguno. */
  avgOpenRate: number | null;
  /** Cuántos entran en cada franja de open rate. */
  bands: Record<OpenBand, number>;
};

export type ChurnDay = ChurnSummary & {
  date: string;
  cancelled: number;
  vanished: number;
  countries: { key: string; label: string; count: number }[];
  posts: { title: string; slug: string; postType: string | null }[];
  /** Día claramente por encima de lo normal de la ventana. */
  spike: boolean;
};

export type ChurnCountry = ChurnSummary & {
  key: string;
  label: string;
  /** Bajas sobre los activos al empezar la ventana en ese país. */
  rate: number | null;
  activeAtStart: number;
};

export type ChurnData = {
  window: ChurnWindow;
  from: string;
  to: string;
  lastUpload: string | null;
  previousUpload: string | null;
  country: { key: string; label: string } | null;
  countryOptions: { key: string; label: string; count: number }[];
  total: ChurnSummary & { cancelled: number; vanished: number; rate: number | null; activeAtStart: number };
  /** Todos los días de la ventana, también los sin bajas. */
  days: ChurnDay[];
  countries: ChurnCountry[];
  tenure: { label: string; count: number; avgOpenRate: number | null }[];
  plan: { label: string; count: number; avgOpenRate: number | null }[];
  openRateBuckets: { label: string; count: number }[];
  /** Quienes se fueron en la última carga, para ver el caso concreto. */
  latest: ChurnRecord[];
};

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDate(d);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

function summarize(records: ChurnRecord[]): ChurnSummary {
  const bands: Record<OpenBand, number> = { bajo: 0, medio: 0, alto: 0, "sin-dato": 0 };
  let sum = 0;
  let withRate = 0;
  for (const r of records) {
    bands[r.band] += 1;
    if (r.openRate != null) {
      sum += r.openRate;
      withRate += 1;
    }
  }
  return { count: records.length, avgOpenRate: withRate > 0 ? sum / withRate : null, bands };
}

const TENURE_BUCKETS = [
  { label: "Menos de 30 días", max: 30 },
  { label: "1 a 3 meses", max: 90 },
  { label: "3 meses a 1 año", max: 365 },
  { label: "Más de 1 año", max: Infinity },
] as const;

const RATE_BUCKETS = [
  { label: "Menos de 10%", max: 0.1 },
  { label: "10–20%", max: 0.2 },
  { label: "20–40%", max: 0.4 },
  { label: "40–60%", max: 0.6 },
  { label: "60–80%", max: 0.8 },
  { label: "80% o más", max: Infinity },
] as const;

export async function getChurnData(opts: { window?: string; country?: string }): Promise<ChurnData> {
  const window = parseChurnWindow(opts.window);

  const [uploadRows, postRows] = await Promise.all([
    query<{ snapshot_date: string }>(
      "select distinct snapshot_date from subscriber_snapshots order by snapshot_date desc limit 2"
    ),
    // Los posts se traen con margen: se cruzan con los días de la ventana.
    query<{ slug: string; title: string; post_type: string | null; published_at: string }>(
      `select slug, title, post_type, published_at
       from posts
       where published_at >= current_date - $1::int and published_at <= current_date`,
      [window.days + 1]
    ),
  ]);
  const lastUpload = uploadRows[0]?.snapshot_date ?? null;
  const previousUpload = uploadRows[1]?.snapshot_date ?? null;
  const to = lastUpload ?? isoDate(new Date());
  // La ventana termina en la carga más reciente: después de ella no hay
  // forma de saber si alguien se fue.
  const from = addDays(to, -(window.days - 1));

  const raw = lastUpload
    ? await query<RawChurn>(
        `select m.subscriber_id, m.email,
                case when m.cancel_date is not null then 'cancelo' else 'desaparecio' end as kind,
                coalesce(
                  m.cancel_date,
                  (select min(u.snapshot_date) from subscriber_snapshots u where u.snapshot_date > m.snapshot_date)
                ) as churn_date,
                m.snapshot_date as last_seen,
                m.country, m.type, m.start_date,
                coalesce(m.subscription_source_paid, m.subscription_source_free) as source,
                m.open_rate_6mo::float8 as open_rate,
                m.emails_received_6mo, m.emails_opened_30d, m.post_views_30d, m.days_active_30d, m.activity
         from current_subscriber_metrics m
         where (m.cancel_date is not null and m.cancel_date <= $1::date)
            or (m.cancel_date is null and m.snapshot_date < $1::date)`,
        [lastUpload]
      )
    : [];

  const all: ChurnRecord[] = raw
    .filter((r) => r.churn_date >= from && r.churn_date <= to)
    .map((r) => {
      const openRate = r.open_rate == null ? null : Number(r.open_rate);
      return {
        id: r.subscriber_id,
        email: r.email,
        kind: r.kind,
        date: r.churn_date,
        lastSeen: r.last_seen,
        countryKey: countryKey(r.country),
        countryLabel: countryLabel(r.country),
        paid: isPaidType(r.type),
        tenureDays: r.start_date ? Math.max(daysBetween(r.start_date, r.churn_date), 0) : null,
        source: r.source,
        openRate,
        band: openBand(openRate),
        emailsOpened30d: r.emails_opened_30d,
        postViews30d: r.post_views_30d,
        daysActive30d: r.days_active_30d,
      };
    });

  // Activos al empezar la ventana, por país: el denominador de la tasa de
  // baja. Un suscriptor que luego desapareció sin fecha cuenta como activo.
  const activeRows = await query<{ country: string | null; active: number }>(
    `select country, count(*)::int as active
     from subscribers
     where start_date is not null and start_date < $1::date
       and (cancel_date is null or cancel_date >= $1::date)
     group by country`,
    [from]
  );
  const activeByCountry = new Map<string, number>();
  let activeAtStart = 0;
  for (const row of activeRows) {
    const key = countryKey(row.country);
    activeByCountry.set(key, (activeByCountry.get(key) ?? 0) + row.active);
    activeAtStart += row.active;
  }

  // Selector de país: los de más bajas en la ventana.
  const byCountry = new Map<string, ChurnRecord[]>();
  for (const r of all) {
    const list = byCountry.get(r.countryKey);
    if (list) list.push(r);
    else byCountry.set(r.countryKey, [r]);
  }
  const countryOptions = [...byCountry.entries()]
    .map(([key, list]) => ({ key, label: list[0].countryLabel, count: list.length }))
    .sort((a, b) => b.count - a.count);

  const selected = opts.country ? countryOptions.find((c) => c.key === opts.country) ?? null : null;
  const scoped = selected ? all.filter((r) => r.countryKey === selected.key) : all;

  // Un registro por día de la ventana, aunque no haya bajas.
  const postsByDate = new Map<string, ChurnDay["posts"]>();
  for (const p of postRows) {
    const list = postsByDate.get(p.published_at) ?? [];
    list.push({ title: p.title, slug: p.slug, postType: p.post_type });
    postsByDate.set(p.published_at, list);
  }
  const recordsByDate = new Map<string, ChurnRecord[]>();
  for (const r of scoped) {
    const list = recordsByDate.get(r.date);
    if (list) list.push(r);
    else recordsByDate.set(r.date, [r]);
  }

  const days: ChurnDay[] = [];
  for (let i = 0; i < window.days; i++) {
    const date = addDays(from, i);
    const records = recordsByDate.get(date) ?? [];
    const counts = new Map<string, { label: string; count: number }>();
    for (const r of records) {
      const c = counts.get(r.countryKey) ?? { label: r.countryLabel, count: 0 };
      c.count += 1;
      counts.set(r.countryKey, c);
    }
    days.push({
      date,
      ...summarize(records),
      cancelled: records.filter((r) => r.kind === "cancelo").length,
      vanished: records.filter((r) => r.kind === "desaparecio").length,
      countries: [...counts.entries()]
        .map(([key, c]) => ({ key, ...c }))
        .sort((a, b) => b.count - a.count),
      posts: postsByDate.get(date) ?? [],
      spike: false,
    });
  }

  // Pico: más de la media + 2 desviaciones de la ventana y al menos 5 bajas.
  const counts = days.map((d) => d.count);
  const mean = counts.reduce((a, b) => a + b, 0) / Math.max(counts.length, 1);
  const sd = Math.sqrt(counts.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(counts.length, 1));
  const threshold = Math.max(mean + 2 * sd, 5);
  for (const d of days) d.spike = d.count >= threshold;

  const countries: ChurnCountry[] = [...byCountry.entries()]
    .map(([key, list]) => {
      const active = activeByCountry.get(key) ?? 0;
      return {
        key,
        label: list[0].countryLabel,
        ...summarize(list),
        activeAtStart: active,
        rate: active > 0 ? list.length / active : null,
      };
    })
    .sort((a, b) => b.count - a.count);

  const bucketStats = (records: ChurnRecord[]) => {
    const s = summarize(records);
    return { count: s.count, avgOpenRate: s.avgOpenRate };
  };

  const tenure = TENURE_BUCKETS.map((bucket, i) => {
    const min = i === 0 ? -1 : TENURE_BUCKETS[i - 1].max;
    return {
      label: bucket.label,
      ...bucketStats(scoped.filter((r) => r.tenureDays != null && r.tenureDays > min && r.tenureDays <= bucket.max)),
    };
  });
  const plan = [
    { label: "Gratuitos", ...bucketStats(scoped.filter((r) => !r.paid)) },
    { label: "De pago", ...bucketStats(scoped.filter((r) => r.paid)) },
  ];
  const openRateBuckets = RATE_BUCKETS.map((bucket, i) => {
    const min = i === 0 ? -1 : RATE_BUCKETS[i - 1].max;
    return {
      label: bucket.label,
      count: scoped.filter((r) => r.openRate != null && r.openRate > min && r.openRate <= bucket.max).length,
    };
  });

  const scopedSummary = summarize(scoped);
  const cancelled = scoped.filter((r) => r.kind === "cancelo").length;
  const scopeActive = selected ? activeByCountry.get(selected.key) ?? 0 : activeAtStart;

  const latest = lastUpload
    ? scoped
        .filter((r) => r.kind === "desaparecio" && r.date === lastUpload)
        .sort((a, b) => (b.openRate ?? -1) - (a.openRate ?? -1))
        .slice(0, 50)
    : [];

  return {
    window,
    from,
    to,
    lastUpload,
    previousUpload,
    country: selected ? { key: selected.key, label: selected.label } : null,
    countryOptions: countryOptions.slice(0, COUNTRY_FILTER_LIMIT),
    total: {
      ...scopedSummary,
      cancelled,
      vanished: scoped.length - cancelled,
      activeAtStart: scopeActive,
      rate: scopeActive > 0 ? scoped.length / scopeActive : null,
    },
    days,
    countries,
    tenure,
    plan,
    openRateBuckets,
    latest,
  };
}
