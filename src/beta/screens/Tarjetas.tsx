import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  CreditCard,
  X,
} from 'lucide-react'
import { useState } from 'react'
import type { ReactElement } from 'react'
import {
  closingMonthKey,
  cardsDueNextMonth,
  cardsDueNextMonthTotals,
  listResumenCuotas,
} from '@/lib/cards'
import type {
  Card as PaymentMethod,
  CardPurchase,
  ResumenCuota,
} from '@/lib/cards'
import { fetchDolarBlue, usdToArs } from '@/lib/dolarBlue'
import { readDolarBlueOverride } from '@/lib/dolarBlueOverride'

import { getPendiente } from '@/lib/pendientes'
import type { Pendiente } from '@/lib/pendientes'
import { DEFAULT_CURRENCY } from '@/lib/money'
import { CardBrandMark } from '../CardBrandMark'
import { ListSkeleton, NameSkel } from '../Skeleton'
import { Figure } from '../Figure'
import { useMonth } from '../MonthContext'
import { formatDate } from '@/lib/format'
import { formatAmount, formatCurrency, formatPesos, monthName } from '../format'
import type { BetaSession } from '../data'
import { LoadFailed, Title } from './Gastos'
import {
  cardsNeedingCierre,
  cierreAsked,
  markCierreAsked,
} from '../cierreReminder'
import { GastoSheet } from '../sheets/GastoSheet'
import { MetodoSheet } from '../sheets/MetodoSheet'
import { ReubicarSheet, useMisplacedCuotas } from '../sheets/ReubicarSheet'

// Everything the cards are doing, in one place.
//
// It exists because card money arrives at the app from three directions --
// a gasto put on a card, a cuenta paid with a card, and the cuotas of
// purchases made months ago -- and each of the other screens can only
// honestly show its own one of the three. This is where they meet: the
// statement each card is going to send, with every line that makes it up,
// whatever month that line came from.
//
// The month on screen is still the month on screen. What is said here is
// what it *turns into*: October's consumos are November's bill.
export function Tarjetas({
  session,
}: {
  readonly session: BetaSession
}): ReactElement {
  const householdId = session.householdId ?? null
  // The line of a Resumen whose form is open, if any.
  const [editing, setEditing] = useState<CardPurchase | null>(null)
  const { monthStart } = useMonth()
  const next = nextMonthOf(monthStart)

  const data = useQuery({
    queryKey: ['beta', 'tarjetas', householdId, monthStart.toISOString()],
    enabled: householdId !== null,
    queryFn: async () => {
      const id = householdId as string
      const [pendientes, cards, categories] = await Promise.all([
        session.db.listPendientes({ householdId: id }),
        session.db.listCards({ householdId: id }),
        // For the form a line opens into.
        session.db.listCategories(id),
      ])
      // The statements the cards will send for the month after the one on
      // screen, read off the Resúmenes the app already keeps rather than
      // re-added from purchases -- recomputing them missed every cuota of
      // an older one.
      const resumenes = cardsDueNextMonth(pendientes, monthStart)
      const cuotas = await Promise.all(
        resumenes.map((resumen) =>
          listResumenCuotas({ db: session.db, householdId: id, resumen }),
        ),
      )
      // The cuentas behind the lines that came from one. Only their two
      // switches are wanted -- a consumo carries no "todos los meses" of
      // its own -- and the form needs them before it may write them back.
      // listPendientes cannot supply these: a cuenta paid with the card
      // is settled, and that list holds only what is still owed.
      const billIds = [
        ...new Set(
          cuotas
            .flat()
            .map(({ purchase }) => purchase.pendienteId)
            .filter(
              (billId): billId is string => billId != null && billId !== '',
            ),
        ),
      ]
      const bills = new Map(
        (
          await Promise.all(
            billIds.map(async (pendienteId) =>
              getPendiente({ db: session.db, householdId: id, pendienteId }),
            ),
          )
        ).flatMap((bill) => (bill === null ? [] : [[bill.id, bill] as const])),
      )
      return { pendientes, cards, resumenes, cuotas, categories, bills }
    },
  })
  const dolar = useQuery({
    queryKey: ['beta', 'dolar'],
    queryFn: fetchDolarBlue,
    staleTime: 900_000,
  })
  const rate = readDolarBlueOverride('venta') ?? dolar.data?.venta ?? null

  if (data.isPending) {
    return (
      <>
        <Title text="Tarjetas" sub={<NameSkel />} pager />
        <ListSkeleton label="Cargando las tarjetas" rows={4} />
      </>
    )
  }
  if (data.isError || data.data === undefined) {
    return (
      <>
        <Title text="Tarjetas" />
        <LoadFailed />
      </>
    )
  }

  const { pendientes, cards, resumenes, cuotas, categories, bills } = data.data
  // A line of a Resumen opens where it is, in the same form Gastos and
  // Servicios open their own records with.
  //
  // Sending the household to the other screen instead was the first
  // thing tried, and it was no use: "le haces clic a la fila y va a la
  // pantalla de gastos o servicios con tarjeta, pero no me sirve de
  // nada eso, porque no lo filtra y además para qué me quiero ir de
  // ahí". Reading a Resumen is checking it, and checking it is a dozen
  // lines in a row -- leaving the screen for each one is the cost, not
  // the help.
  //
  // One form covers both kinds, because a consumo is a gasto that has
  // not happened to the month yet, and GastoSheet is written that way
  // already. What it needs told is whether the consumo came from a
  // cuenta: the link lives on the bill and the consumo carries a copy
  // that older ones are missing, so both are looked at, exactly as
  // Gastos does it.
  // Every consumo written since the copy existed carries it; the few
  // older ones open as a loose consumo, which is what this screen
  // already showed them as.
  const billOf = (purchase: CardPurchase): string | null =>
    purchase.pendienteId ?? null

  // And the cuenta itself, for the two switches the form cannot read off
  // a consumo: "todos los meses" and "débito automático" live on the
  // cuenta. Guessed instead of read, saving the form turned them off.
  const billBehind = (purchase: CardPurchase): Pendiente | null => {
    const id = billOf(purchase)
    return id === null ? null : (bills.get(id) ?? null)
  }
  // This screen says one thing: what the cards are going to ask for next
  // month, estimated. It briefly also showed what the month had already
  // handed them, and that is a figure about a month that has happened --
  // it belongs to Inicio, which counts it. Her words: "en la página de
  // tarjetas SOLO hay que mostrar lo que hay que pagar en el resumen del
  // mes que viene, aproximados".
  const totals = cardsDueNextMonthTotals(pendientes, monthStart)
  const credit = cards.filter((card) => card.kind === 'credito')
  const usd = totals.find(({ currency }) => currency === 'USD')?.total ?? 0
  const ars = totals.find(({ currency }) => currency === 'ARS')?.total ?? 0

  return (
    <>
      <Title
        text="Tarjetas"
        sub="Todo lo que pagaron con tarjetas de crédito, ya sean gastos o servicios."
        pager
      />

      {/* Under the screen's own name, not above it: pinned to the top it
          read as part of the app's header rather than as something this
          month is asking, and it sat flush against it -- "el alert de las
          tarjetas de este mes está pegado". */}
      <CierreReminder methods={credit} session={session} />
      <CuotasFueraDeLugar session={session} />

      {/* Its figure keeps the hero's own size: this screen says one
          thing and the rest of the app's panels were levelled to one
          size without it. "La pantalla de tarjetas está bien." */}
      <div className="hood solo bigfig">
        <div className="card hero">
          <div className="label">Los resúmenes de {monthName(next)}</div>
          <div className="figure">
            {totals.length === 0 ? (
              <Figure amount={0} />
            ) : (
              totals.map(({ currency, total }) => (
                <Figure
                  className="one"
                  key={currency}
                  amount={total}
                  currency={currency}
                />
              ))
            )}
          </div>
          {usd > 0 && rate !== null ? (
            <p className="usdline">
              <span>
                En pesos,{' '}
                <b>{formatCurrency(Math.round(ars + usdToArs(usd, rate)))}</b>{' '}
                con el dólar blue a ${formatPesos(rate)}
              </span>
            </p>
          ) : null}
          <p className="herosay">
            Es lo que las tarjetas van a pedir, y es <b>siempre estimado</b>: el
            resumen trae impuestos e intereses que todavía no están acá. Cuando
            llegue cerrado, anótenlo como un gasto.
          </p>
        </div>
      </div>

      {credit.length === 0 ? (
        <div className="card empty">
          <span className="orb" aria-hidden="true">
            <CreditCard />
          </span>
          <h3>No cargaron ninguna tarjeta</h3>
          <p>
            Con una tarjeta cargada podemos decirles qué va a venir en el
            próximo resumen.
          </p>
        </div>
      ) : (
        credit.map((card) => {
          const mine = resumenes
            .map((resumen, index) => ({ resumen, lines: cuotas[index] ?? [] }))
            .filter(({ resumen }) => resumen.cardId === card.id)
          return (
            <div className="card cardblk" key={card.id}>
              <div className="ch">
                {/* The brand's own mark, the way the v1 draws it: nobody
                    has to read the name to know which card it is. */}
                <span className="tile cardface" aria-hidden="true">
                  <CardBrandMark brand={card.brand} />
                </span>
                <span className="nm">{card.name}</span>
                <span className="no">
                  {card.currency === 'BOTH'
                    ? 'En pesos y en dólares'
                    : card.currency === 'USD'
                      ? 'En dólares'
                      : 'En pesos'}
                </span>
              </div>
              {mine.length === 0 ? (
                <div className="resumen">
                  <div className="hint">
                    Sin consumos para el resumen de {monthName(next)}.
                  </div>
                </div>
              ) : (
                mine.map(({ resumen, lines }) => (
                  <Resumen
                    key={resumen.id}
                    resumen={resumen}
                    lines={lines}
                    showCurrency={card.currency === 'BOTH'}
                    onOpen={setEditing}
                  />
                ))
              )}
            </div>
          )
        })
      )}
      {/* The same form Gastos opens a consumo with, over the line that
          was tapped. Editing it here is the point: a Resumen is read to
          be checked, and what a check ends in is a fix. */}
      {editing === null ? null : (
        <GastoSheet
          open
          onClose={() => {
            setEditing(null)
          }}
          session={session}
          expense={null}
          purchase={editing}
          billId={billOf(editing)}
          bill={billBehind(editing)}
          categories={categories}
          methods={cards}
          today={new Date()}
        />
      )}
    </>
  )
}

function nextMonthOf(monthStart: Date): Date {
  return new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1)
}

function Resumen({
  resumen,
  lines,
  showCurrency,
  onOpen,
}: {
  readonly resumen: Pendiente
  readonly lines: readonly ResumenCuota[]
  readonly showCurrency: boolean
  // Takes a line to wherever that consumo is actually kept.
  readonly onOpen: (purchase: CardPurchase) => void
}): ReactElement {
  const currency = resumen.currency ?? DEFAULT_CURRENCY
  // Added up from the rows listed below it, not read off the Resumen's
  // stored total: this figure's job is to be what that list comes to. The
  // v1 computes it the same way, for the same reason.
  const total =
    lines.reduce(
      (cents, { cuota }) => cents + Math.round(cuota.amount * 100),
      0,
    ) / 100
  const loaded = resumen.expectedAmount

  return (
    <div className="resumen">
      <div className="rh">
        <span className="rt">
          Resumen de {monthName(resumen.dueDate)}
          {showCurrency ? (currency === 'USD' ? ' · dólares' : ' · pesos') : ''}
        </span>
        <span className="rv">{formatAmount(total, currency)}</span>
      </div>
      {/* Only when there is something particular to say. That every
          figure here is an estimate is said once, at the top of the
          screen; repeating it under each card said nothing new three
          times. A loaded statement is news, and only that gets a line.

          No date is promised either way: a card that closes on a
          different day every month cannot be given one, which is why the
          v1 rejected a fixed closing day. */}
      {loaded === null ? null : (
        <div className="hint">
          Ya cargaron el resumen: {formatAmount(loaded, currency)}.
        </div>
      )}
      {/* Every line opens. A Resumen is read to check it, and checking it
          means going to the thing that made the line -- which lives on
          another screen, in another month, and until now you had to know
          which before you could look. Twice over in one afternoon: "aaaah
          no encuentro ARBA", and then "lo que no encuentro es el ACA". */}
      {lines.map(({ purchase, cuota }) => (
        <button
          className="cuota tap"
          type="button"
          key={`${purchase.id}-${String(cuota.number)}`}
          onClick={() => {
            onOpen(purchase)
          }}
        >
          <span className="cn">{purchase.name}</span>
          {/* The day it was bought, on every line. It used to say only
              the month, which is enough to give a statement some history
              but not enough to check it: what decides which Resumen a
              consumo lands in is the day against the card's cierre, so a
              line in the wrong month cannot be told apart from a right
              one without it. Her words: "es simplemente comparar la fecha
              y ver en qué tienen que entrar". */}
          <span className="cm">
            {purchase.cuotas === 1
              ? 'Un solo pago'
              : `Cuota ${String(cuota.number)} de ${String(purchase.cuotas)}`}
            {' · '}
            {formatDate(purchase.purchaseDate)}
          </span>
          <span className="ca">{formatAmount(cuota.amount, currency)}</span>
          <ChevronRight className="cg" />
        </button>
      ))}
    </div>
  )
}

// Once a month, what day did each card close?
//
// The cierre carries forward, so nothing here is strictly missing -- but
// the day itself moves, and a cierre that is a month out of date puts the
// household's consumos in the wrong Resumen without anything looking
// The consumos whose cuotas were written into the wrong month, back when
// two write paths saved the consumo with its month and placed the cuotas a
// month earlier. It only shows when there is something to fix, and it fixes
// nothing by itself: the sheet lists what would move and the household is
// the one who presses. See sheets/ReubicarSheet.
function CuotasFueraDeLugar({
  session,
}: {
  readonly session: BetaSession
}): ReactElement | null {
  const [open, setOpen] = useState(false)
  const scan = useMisplacedCuotas(session)
  const count = scan.data?.misplaced.length ?? 0

  if (count === 0 && !open) return null

  return (
    <>
      <div className="card alert alert-warn cierrenote">
        <span className="tile" aria-hidden="true">
          <AlertTriangle />
        </span>
        <p>
          {count === 1
            ? 'Hay 1 consumo cuyas cuotas quedaron en el mes equivocado.'
            : `Hay ${String(count)} consumos cuyas cuotas quedaron en el mes equivocado.`}{' '}
          Se pueden reacomodar sin tocar el consumo.
        </p>
        <div className="cierreacts">
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => {
              setOpen(true)
            }}
          >
            Revisar
          </button>
        </div>
      </div>
      <ReubicarSheet
        open={open}
        onClose={() => {
          setOpen(false)
        }}
        session={session}
      />
    </>
  )
}

// wrong. So this asks, on the screen where they are already looking at
// the statements, and goes away for the month once it is answered or
// dismissed. "Un modal que cerrás una vez y después desaparece."
function CierreReminder({
  methods,
  session,
}: {
  readonly methods: readonly PaymentMethod[]
  readonly session: BetaSession
}): ReactElement | null {
  const month = closingMonthKey(new Date())
  const [hidden, setHidden] = useState(() => cierreAsked(month))
  const [editing, setEditing] = useState<PaymentMethod | null>(null)
  const pending = cardsNeedingCierre({ methods, now: new Date() })

  const dismiss = (): void => {
    markCierreAsked(month)
    setHidden(true)
  }

  if (hidden || pending.length === 0) return null
  const first = pending[0]
  if (first === undefined) return null

  return (
    <>
      <div className="card alert alert-warn cierrenote">
        <span className="tile" aria-hidden="true">
          <CalendarClock />
        </span>
        <p>
          ¿Qué día cierra{pending.length > 1 ? 'n' : ''}{' '}
          <b>
            {pending.length === 1
              ? first.name
              : `tus ${String(pending.length)} tarjetas`}
          </b>{' '}
          este mes? Lo que compren ese día o después entra en el resumen
          siguiente.
        </p>
        <div className="cierreacts">
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => {
              setEditing(first)
            }}
          >
            Cargarlo
          </button>
          <button
            className="chip-x"
            type="button"
            aria-label="Después"
            onClick={dismiss}
          >
            <X />
          </button>
        </div>
      </div>
      {editing === null ? null : (
        <MetodoSheet
          open
          onClose={() => {
            setEditing(null)
            dismiss()
          }}
          session={session}
          method={editing}
          existing={methods}
        />
      )}
    </>
  )
}
