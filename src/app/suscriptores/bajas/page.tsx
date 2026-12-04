import Link from "next/link";
import { Suspense } from "react";
import { BarChart } from "@/components/bar-chart";
import { MultiLineChart, type LineSeries } from "@/components/multi-line-chart";
import { PageHeader } from "@/components/page-header";
import { StatTiles } from "@/components/stat-tiles";
import { formatNumber, formatPercent } from "@/lib/display";
import {
  BAND_LABEL,
  CHURN_WINDOWS,
  OPEN_RATE_HIGH,
  OPEN_RATE_LOW,
  getChurnData,
  type ChurnDay,
} from "@/lib/churn-queries";
import { GeoChips } from "../geografia/geo-chips";
import { SubscriberTabs } from "../subscriber-tabs";

export const dynamic = "force-dynamic";

type SearchParams = { ventana?: string; pais?: string };

// Con menos bajas que esto, un promedio de open rate se mueve demasiado con
// una sola persona: se muestra, pero marcado.
const MIN_SAMPLE = 5;
const DAY_ROWS_LIMIT = 60;

export default async function BajasPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const d = await getChurnData({ window: params.ventana, country: params.pais });
  const t = d.total;
  const scopeLabel = d.country ? d.country.label : "todos los países";

  const lineSeries: LineSeries[] = [
    { key: "total", label: "Bajas", color: "var(--blue)", points: d.days.map((x) => ({ date: x.date, value: x.count })) },
    {
      key: "alto",
      label: "Con open rate alto",
      color: "var(--red)",
      points: d.days.map((x) => ({ date: x.date, value: x.bands.alto })),
    },
  ];
  const openRateSeries: LineSeries[] = [
    {
      key: "open",
      label: "Open rate promedio",
      color: "var(--blue)",
      points: d.days.map((x) => ({ date: x.date, value: x.avgOpenRate })),
    },
  ];

  const daysWithChurn = d.days.filter((x) => x.count > 0).reverse();
  const shownDays = daysWithChurn.slice(0, DAY_ROWS_LIMIT);

  const share = (n: number) => (t.count > 0 ? formatPercent(n / t.count) : "—");

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-12">
      <PageHeader
        canvas="rojo"
        personaje="interrogacion-libreta"
        title="Bajas"
        description="Quiénes se desuscribieron, de dónde eran y cuánto abrían los correos: comparando una carga con la siguiente para ver también a los que simplemente dejaron de aparecer."
        scope={`Últimos ${d.window.label} · hasta la carga del ${d.lastUpload ?? "—"}`}
      />
      <SubscriberTabs active="bajas" />

      <Suspense fallback={<div className="mb-8 h-10" />}>
        <div className="panel mb-8 space-y-3 p-4 sm:p-5">
          <GeoChips
            label="Ventana"
            param="ventana"
            options={CHURN_WINDOWS.map((w) => ({ key: w.key, label: `Últimos ${w.label}` }))}
            active={d.window.key}
          />
          <GeoChips
            label="País"
            param="pais"
            options={[{ key: "", label: "Todos" }, ...d.countryOptions.map((c) => ({ key: c.key, label: c.label }))]}
            active={d.country?.key ?? ""}
          />
        </div>
      </Suspense>

      {!d.lastUpload || t.count === 0 ? (
        <p className="panel p-6 text-sm text-ink-muted">
          No hay bajas en este recorte ({scopeLabel}, últimos {d.window.label}).
        </p>
      ) : (
        <>
          <StatTiles
            tiles={[
              {
                label: "Bajas",
                value: formatNumber(t.count),
                hint: `${formatNumber(t.cancelled)} cancelaron · ${formatNumber(t.vanished)} dejaron de aparecer`,
              },
              {
                label: "Tasa de baja",
                value: formatPercent(t.rate),
                hint: `sobre ${formatNumber(t.activeAtStart)} activos al inicio (${scopeLabel})`,
              },
              {
                label: "Open rate promedio",
                value: formatPercent(t.avgOpenRate),
                hint: "de quienes se fueron, últimos 6 meses",
              },
              {
                label: "Open rate alto",
                value: share(t.bands.alto),
                hint: `${formatNumber(t.bands.alto)} abrían ${Math.round(OPEN_RATE_HIGH * 100)}% o más · ${share(t.bands.bajo)} abrían menos de ${Math.round(OPEN_RATE_LOW * 100)}%`,
              },
            ]}
          />

          <section className="mb-16">
            <h2 className="mb-1 font-display text-2xl font-bold">Bajas por día</h2>
            <p className="mb-6 max-w-3xl text-sm text-ink-muted">
              Las que cancelaron van en su fecha de baja. Las que dejaron de aparecer no traen fecha: van en el día de
              la primera carga donde ya no estaban
              {d.previousUpload && d.lastUpload ? ` (la última comparó la carga del ${d.previousUpload} con la del ${d.lastUpload})` : ""}
              , así que se juntan en los días de carga. Una carga cortada se vería como un pico falso: confirma que el
              export estuviera completo. La línea roja son las bajas con open rate alto: las que pudieron enojarse.
            </p>
            <MultiLineChart series={lineSeries} title="Bajas por día" keepEmptyDates />
            <h3 className="mb-1 mt-10 font-display text-lg font-bold">Open rate promedio de quienes se fueron, por día</h3>
            <p className="mb-4 max-w-3xl text-sm text-ink-muted">
              Bajo = depuración (ya no abrían). Alto = se fueron abriendo casi todo. Los días sin bajas quedan vacíos.
            </p>
            <MultiLineChart series={openRateSeries} title="Open rate promedio de las bajas por día" percent keepEmptyDates />
          </section>

          <section className="mb-16">
            <h2 className="mb-1 font-display text-2xl font-bold">Día por día, con lo que publicamos</h2>
            <p className="mb-6 max-w-3xl text-sm text-ink-muted">
              Para cruzar bajas con contenido: qué países se fueron, cuánto abrían y qué se publicó ese día.
              {daysWithChurn.length > DAY_ROWS_LIMIT ? ` Se muestran los ${DAY_ROWS_LIMIT} días más recientes con bajas.` : ""}
            </p>
            <DayTable days={shownDays} />
          </section>

          <section className="mb-16">
            <h2 className="mb-1 font-display text-2xl font-bold">¿Depuración o enojo?</h2>
            <p className="mb-6 max-w-3xl text-sm text-ink-muted">
              Distribución del open rate (6 meses) de {scopeLabel}. Menos de {Math.round(OPEN_RATE_LOW * 100)}%: se
              leen como depuración. {Math.round(OPEN_RATE_HIGH * 100)}% o más: abrían y aun así se fueron.
            </p>
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="panel p-4 sm:p-5">
                <h3 className="mb-3 font-medium">Por open rate</h3>
                <BarChart data={d.openRateBuckets.map((b) => ({ label: b.label, value: b.count }))} />
                <p className="mt-3 text-xs text-ink-muted">
                  {(["bajo", "medio", "alto", "sin-dato"] as const)
                    .map((b) => `${BAND_LABEL[b]}: ${formatNumber(t.bands[b])}`)
                    .join(" · ")}
                </p>
              </div>
              <div className="panel space-y-6 p-4 sm:p-5">
                <div>
                  <h3 className="mb-3 font-medium">Por antigüedad al irse</h3>
                  <SegmentTable rows={d.tenure} />
                </div>
                <div>
                  <h3 className="mb-3 font-medium">Por plan</h3>
                  <SegmentTable rows={d.plan} />
                </div>
              </div>
            </div>
          </section>

          {!d.country && (
            <section className="mb-16">
              <h2 className="mb-1 font-display text-2xl font-bold">De dónde se están yendo</h2>
              <p className="mb-6 max-w-3xl text-sm text-ink-muted">
                La tasa compara las bajas con los activos del país al inicio de la ventana: un país grande siempre
                tiene más bajas, la tasa dice si pierde más que los demás. Haz clic en un país arriba para ver su
                serie diaria.
              </p>
              <div className="panel overflow-x-auto p-4">
                <table className="w-full min-w-[620px] border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-ink-muted">
                      <th className="py-2 pr-2 font-medium">País</th>
                      <th className="px-2 py-2 text-right font-medium">Bajas</th>
                      <th className="px-2 py-2 text-right font-medium">Tasa de baja</th>
                      <th className="px-2 py-2 text-right font-medium">Open rate prom.</th>
                      <th className="px-2 py-2 text-right font-medium">Open rate alto</th>
                      <th className="px-2 py-2 text-right font-medium">Open rate bajo</th>
                    </tr>
                  </thead>
                  <tbody className="tnum">
                    {d.countries.slice(0, 25).map((c) => (
                      <tr key={c.key} className="border-b border-line/60">
                        <td className="py-2 pr-2">
                          <Link
                            href={`/suscriptores/bajas?ventana=${d.window.key}&pais=${encodeURIComponent(c.key)}`}
                            className="hover:underline"
                          >
                            {c.label}
                          </Link>
                        </td>
                        <td className="px-2 py-2 text-right">{formatNumber(c.count)}</td>
                        <td className="px-2 py-2 text-right">{formatPercent(c.rate)}</td>
                        <td className="px-2 py-2 text-right">
                          {formatPercent(c.avgOpenRate)}
                          {c.count < MIN_SAMPLE && <span className="ml-1 text-xs text-ink-muted">(muestra chica)</span>}
                        </td>
                        <td className="px-2 py-2 text-right">{formatNumber(c.bands.alto)}</td>
                        <td className="px-2 py-2 text-right">{formatNumber(c.bands.bajo)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {d.latest.length > 0 && (
            <section className="mb-16">
              <h2 className="mb-1 font-display text-2xl font-bold">Dejaron de aparecer en la última carga</h2>
              <p className="mb-6 max-w-3xl text-sm text-ink-muted">
                Estaban en la carga del {d.previousUpload ?? "—"} y ya no en la del {d.lastUpload}. Ordenados de mayor a
                menor open rate: los de arriba son los que más pudieron enojarse.
              </p>
              <div className="panel overflow-x-auto p-4">
                <table className="w-full min-w-[620px] border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-ink-muted">
                      <th className="py-2 pr-2 font-medium">Suscriptor</th>
                      <th className="px-2 py-2 font-medium">País</th>
                      <th className="px-2 py-2 text-right font-medium">Open rate</th>
                      <th className="px-2 py-2 text-right font-medium">Abiertos (30 d)</th>
                      <th className="px-2 py-2 text-right font-medium">Antigüedad</th>
                    </tr>
                  </thead>
                  <tbody className="tnum">
                    {d.latest.map((r) => (
                      <tr key={r.id} className="border-b border-line/60">
                        <td className="py-2 pr-2">
                          <Link href={`/suscriptores/${r.id}`} className="hover:underline">
                            {r.email}
                          </Link>
                        </td>
                        <td className="px-2 py-2">{r.countryLabel}</td>
                        <td className="px-2 py-2 text-right">{formatPercent(r.openRate)}</td>
                        <td className="px-2 py-2 text-right">{formatNumber(r.emailsOpened30d)}</td>
                        <td className="px-2 py-2 text-right">
                          {r.tenureDays == null ? "—" : `${formatNumber(r.tenureDays)} d`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}

function DayTable({ days }: { days: ChurnDay[] }) {
  return (
    <div className="panel overflow-x-auto p-4">
      <table className="w-full min-w-[760px] border-collapse text-sm">
        <thead>
          <tr className="border-b border-line text-left text-ink-muted">
            <th className="py-2 pr-2 font-medium">Día</th>
            <th className="px-2 py-2 text-right font-medium">Bajas</th>
            <th className="px-2 py-2 text-right font-medium">Open rate prom.</th>
            <th className="px-2 py-2 text-right font-medium">Altos / bajos</th>
            <th className="px-2 py-2 font-medium">Países</th>
            <th className="px-2 py-2 font-medium">Publicado ese día</th>
          </tr>
        </thead>
        <tbody className="tnum">
          {days.map((day) => (
            <tr key={day.date} className="border-b border-line/60 align-top">
              <td className="py-2 pr-2 whitespace-nowrap">{day.date}</td>
              <td className="px-2 py-2 text-right">
                {formatNumber(day.count)}
                {day.spike && (
                  <span className="ml-1 rounded-full bg-rojo px-1.5 py-0.5 text-[10px] font-semibold text-negro" title="Muy por encima de lo normal en esta ventana">
                    pico
                  </span>
                )}
                {day.vanished > 0 && (
                  <span className="block text-xs text-ink-muted">{formatNumber(day.vanished)} sin fecha</span>
                )}
              </td>
              <td className="px-2 py-2 text-right">{formatPercent(day.avgOpenRate)}</td>
              <td className="px-2 py-2 text-right">
                {day.bands.alto} / {day.bands.bajo}
              </td>
              <td className="px-2 py-2">
                {day.countries.slice(0, 3).map((c) => `${c.label} (${c.count})`).join(", ")}
                {day.countries.length > 3 ? ` y ${day.countries.length - 3} más` : ""}
              </td>
              <td className="px-2 py-2">
                {day.posts.length === 0 ? (
                  <span className="text-ink-muted">—</span>
                ) : (
                  day.posts.map((p) => (
                    <Link key={p.slug} href={`/post/${p.slug}`} className="block hover:underline">
                      {p.title}
                      {p.postType ? <span className="text-ink-muted"> · {p.postType}</span> : null}
                    </Link>
                  ))
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SegmentTable({ rows }: { rows: { label: string; count: number; avgOpenRate: number | null }[] }) {
  return (
    <table className="w-full border-collapse text-sm">
      <tbody className="tnum">
        {rows.map((r) => (
          <tr key={r.label} className="border-b border-line/60">
            <td className="py-2 pr-2">{r.label}</td>
            <td className="px-2 py-2 text-right">{formatNumber(r.count)}</td>
            <td className="px-2 py-2 text-right text-ink-muted">{formatPercent(r.avgOpenRate)} abren</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
