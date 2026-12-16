import { fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { markPendientePaidWithCard } from '@/lib/cards'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MonthProvider } from '../MonthContext'
import { Servicios } from './Servicios'
import type { BetaSession } from '../data'

const FLOR = 'flor'
// The suite's clock is frozen at 25 Sep 2026, and the screen opens on the
// month that is running.
const DUE = (day: number): Date => new Date(2026, 8, day, 12)

async function house(): Promise<BetaSession> {
  const db = createMemoryHouseholdsDb().asUser(FLOR)
  const { household } = await db.createHouseholdAndMembership({
    userId: FLOR,
    name: 'Casa Merlo',
    monthlyBudget: 500_000,
    displayName: 'Flor',
  })
  const servicios = await db.findOrCreateCategory({
    householdId: household.id,
    name: 'Servicios',
  })
  const casa = await db.findOrCreateCategory({
    householdId: household.id,
    name: 'Casa',
  })
  await db.createPendiente({
    householdId: household.id,
    categoryId: servicios.id,
    name: 'Luz',
    dueDate: DUE(10),
    expectedAmount: 36_800,
    recurring: true,
    autoDebit: false,
    currency: 'ARS',
  })
  await db.createPendiente({
    householdId: household.id,
    categoryId: casa.id,
    name: 'Expensas',
    dueDate: DUE(13),
    expectedAmount: 88_000,
    recurring: true,
    autoDebit: false,
    currency: 'ARS',
  })
  return {
    userId: FLOR,
    householdId: household.id,
    displayName: 'Flor',
    db,
    adopt: vi.fn(),
    rename: vi.fn(),
  }
}

function render(session: BetaSession): void {
  renderWithProviders(
    <MemoryRouter>
      <MonthProvider>
        <Servicios session={session} />
      </MonthProvider>
    </MemoryRouter>,
  )
}

// The figure on one of the three cards above the search, read off that
// card rather than off the screen: the same amount is usually on a row
// below as well, which is the point of the card agreeing with it.
async function heroFigure(label: string): Promise<string> {
  const card = (await screen.findByText(label)).closest('.card')
  if (card === null) throw new Error(`no hero card for ${label}`)
  const figure = card.querySelector('.figure')
  if (figure === null) throw new Error(`no figure on ${label}`)
  // The figures are rendered with a non-breaking space after the sign,
  // which reads identical and compares as different.
  return (figure.textContent ?? '').replace(/\s+/g, ' ').trim()
}

// One box over both tabs: looking for the luz, nobody first wants to
// decide whether they paid it with a card.
describe('looking for a servicio', () => {
  it('narrows the list and leaves the month alone', async () => {
    render(await house())

    // Both are there, and the month owes what the two come to.
    expect(await screen.findByText('Luz')).toBeInTheDocument()
    expect(screen.getByText('$ 124.800')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Buscar un servicio'), {
      target: { value: 'expensas' },
    })

    expect(screen.queryByText('Luz')).toBeNull()
    expect(screen.getByText('Expensas')).toBeInTheDocument()
    // Looking for the expensas does not change what November is. The
    // figures above the search are the month's, always -- they used to
    // be the filtered list's, so typing in the box rewrote the month.
    // Per direct feedback.
    expect(screen.getByText('$ 124.800')).toBeInTheDocument()
    // The badge counts the month too, not what the search left.
    expect(screen.getByText('2 servicios sin pagar')).toBeInTheDocument()
  })

  it('finds a bill by its category', async () => {
    render(await house())
    await screen.findByText('Luz')

    fireEvent.change(screen.getByLabelText('Buscar un servicio'), {
      target: { value: 'casa' },
    })

    expect(screen.getByText('Expensas')).toBeInTheDocument()
    expect(screen.queryByText('Luz')).toBeNull()
  })

  it('says a search found nothing, instead of saying the month is empty', async () => {
    render(await house())
    await screen.findByText('Luz')

    fireEvent.change(screen.getByLabelText('Buscar un servicio'), {
      target: { value: 'zzz' },
    })

    expect(screen.getByText(/Nada que coincida/)).toBeInTheDocument()
    expect(screen.queryByText(/No hubo servicios/)).toBeNull()
  })
})

// Her own case: Edenor on débito automático with the Visa. The bank is
// never going to take that money out of this month -- it puts it on the
// card and it arrives in the card's resumen -- so the month's side of the
// screen has no business listing it. It did, until the bill was actually
// charged, which is a whole month of it sitting among what the household
// still has to pay.
describe('a servicio a credit card pays', () => {
  async function houseWithEdenorOnTheVisa(
    autoDebit = false,
  ): Promise<BetaSession> {
    const session = await house()
    const householdId = session.householdId ?? ''
    const visa = await session.db.createCard({
      householdId,
      name: 'Visa',
      kind: 'credito',
      currency: 'ARS',
      brand: 'visa',
    })
    const servicios = await session.db.findOrCreateCategory({
      householdId,
      name: 'Servicios',
    })
    await session.db.createPendiente({
      householdId,
      categoryId: servicios.id,
      name: 'Edenor',
      dueDate: DUE(18),
      expectedAmount: 42_000,
      recurring: true,
      autoDebit,
      paymentMethodId: visa.id,
      currency: 'ARS',
    })
    return session
  }

  it('is not on the month, and the month does not count it', async () => {
    render(await houseWithEdenorOnTheVisa())

    // The two bills nobody put on a card are here, and the figure is
    // theirs alone.
    expect(await screen.findByText('Luz')).toBeInTheDocument()
    expect(screen.getByText('$ 124.800')).toBeInTheDocument()
    expect(screen.queryByText('Edenor')).toBeNull()
  })

  it('is on Con tarjeta, before the bank has taken it', async () => {
    render(await houseWithEdenorOnTheVisa())
    await screen.findByText('Luz')

    fireEvent.click(screen.getByRole('button', { name: 'Con tarjeta' }))

    expect(await screen.findByText('Edenor')).toBeInTheDocument()
    // Twice over: the tab's own figure, and the row's.
    expect(screen.getAllByText('$ 42.000')).toHaveLength(2)
    expect(screen.queryByText('Luz')).toBeNull()
  })

  // The way out this list did not have. A bill on a credit card is in no
  // other list -- what is still owed leaves it out, since the money does
  // not come out of this month -- so with no button here the only way to
  // settle one was the switch inside the form, which marks it paid today
  // and asks nothing. And a card bill is the one whose date cannot be
  // today: the day the bank charged it is what decides which Resumen it
  // lands in. Hers was charged on the 18th of November and marked on the
  // 2nd of December, a whole statement late, with nothing in the app
  // that would have let her say otherwise.
  it('can be settled from here, on the day the bank charged it', async () => {
    render(await houseWithEdenorOnTheVisa())
    await screen.findByText('Luz')
    fireEvent.click(screen.getByRole('button', { name: 'Con tarjeta' }))
    await screen.findByText('Edenor')

    fireEvent.click(screen.getByRole('button', { name: 'Ya lo pagué' }))

    expect(await screen.findByText('Pagar Edenor')).toBeInTheDocument()
    expect(screen.getByLabelText('Cuándo')).toBeInTheDocument()
  })

  // And the other half of it. Per direct feedback -- "si yo pago con
  // tarjeta, ¿por qué tengo ya lo pagué? si es la tarjeta, ya está, no
  // tengo que marcar nada" -- a bill the bank takes on its own, for an
  // amount the app already knows, is settled without anybody touching
  // it. A button there reads as a chore that does not exist, and tempts
  // marking a bill the bank has not charged yet.
  it('offers no button when the bank takes it on its own', async () => {
    render(await houseWithEdenorOnTheVisa(true))
    await screen.findByText('Luz')
    fireEvent.click(screen.getByRole('button', { name: 'Con tarjeta' }))

    // The bill is there, with its badge. What is gone is the chore.
    expect(await screen.findByText('Edenor')).toBeInTheDocument()
    expect(screen.getByText('Débito automático')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ya lo pagué' })).toBeNull()
  })
})

// A bill paid in more than one go. The row has one big figure, and which
// figure it is depends on whether anything is still owed: on an open bill
// it is what is left to hand over, and on a settled one it is what the
// bill was worth. A paid row reading $0 is the bug this guards.
describe('a servicio paid in more than one go', () => {
  it('shows what is left, and says how much of how much is in', async () => {
    const session = await house()
    const [expensas] = (
      await session.db.listPendientes({
        householdId: session.householdId ?? '',
      })
    ).filter((bill) => bill.name === 'Expensas')
    if (expensas === undefined) throw new Error('missing Expensas')
    await session.db.payPendientePartially({
      householdId: session.householdId ?? '',
      pendienteId: expensas.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      amount: 50_000,
      paymentDate: DUE(12),
    })

    render(session)

    expect(await screen.findByText('$ 38.000')).toBeInTheDocument()
    expect(
      await screen.findByText('Pagaste $ 50.000 de $ 88.000'),
    ).toBeInTheDocument()
    // And the footer asks for the rest, not for the whole thing again.
    expect(
      await screen.findByRole('button', { name: /Pagar lo que falta/ }),
    ).toBeInTheDocument()
  })

  it('shows a settled bill for what it was worth, not for zero', async () => {
    const session = await house()
    const [luz] = (
      await session.db.listPendientes({
        householdId: session.householdId ?? '',
      })
    ).filter((bill) => bill.name === 'Luz')
    if (luz === undefined) throw new Error('missing Luz')
    await session.db.payPendientePartially({
      householdId: session.householdId ?? '',
      pendienteId: luz.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      amount: 16_800,
      paymentDate: DUE(9),
    })
    await session.db.markPendientePaid({
      householdId: session.householdId ?? '',
      pendienteId: luz.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      finalAmount: 20_000,
      paymentDate: DUE(11),
    })

    render(session)

    // Read off that row in particular: the figure beside Luz is the
    // bill, 36.800, and not the nothing it has left to pay.
    const row = await screen.findByRole('button', { name: 'Editar Luz' })
    expect(within(row).getByText('$ 36.800')).toBeInTheDocument()
    expect(within(row).queryByText('$ 0')).not.toBeInTheDocument()
  })
})

// Three figures of one month, not two: what it has already paid, what it
// still owes, and what the card pays for it. Per direct feedback.
describe('the three figures of the month', () => {
  it('counts a settled bill as paid and an open one as owed', async () => {
    const session = await house()
    const [luz] = (
      await session.db.listPendientes({
        householdId: session.householdId ?? '',
      })
    ).filter((bill) => bill.name === 'Luz')
    if (luz === undefined) throw new Error('missing Luz')
    await session.db.markPendientePaid({
      householdId: session.householdId ?? '',
      pendienteId: luz.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      finalAmount: 36_800,
      paymentDate: DUE(9),
    })

    render(session)

    expect(await heroFigure('Servicios que ya pagaste')).toBe('$ 36.800')
    expect(await heroFigure('Servicios que faltan pagar')).toBe('$ 88.000')
  })

  // The half of a part-paid bill that has gone in is money that left the
  // account, so it belongs on the paid side -- and the other half stays
  // owed. Between them they come to the bill, counted once.
  it('splits a part-paid bill across the two figures', async () => {
    const session = await house()
    const [expensas] = (
      await session.db.listPendientes({
        householdId: session.householdId ?? '',
      })
    ).filter((bill) => bill.name === 'Expensas')
    if (expensas === undefined) throw new Error('missing Expensas')
    await session.db.payPendientePartially({
      householdId: session.householdId ?? '',
      pendienteId: expensas.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      amount: 50_000,
      paymentDate: DUE(12),
    })

    render(session)

    // $50.000 out, and $36.800 + $38.000 still owed.
    expect(await heroFigure('Servicios que ya pagaste')).toBe('$ 50.000')
    expect(await heroFigure('Servicios que faltan pagar')).toBe('$ 74.800')
  })
})

// Her own words, after a week of using it: "me está costando la lectura,
// siempre leo todo y es como, tengo que identificar cada cosa lo que es".
// The three cards above the search said what they were in a caption on a
// ground all three shared -- so telling "ya pagado" from "va al resumen
// del mes que viene" meant reading. Each one carries its state's ground
// now: amarillo lo que falta, verde lo que salió, naranja lo que no sale
// este mes.
describe('the three states, each on its own ground', () => {
  // The class is the carrier of the colour, so it is what a test can
  // hold: jsdom has no painted pixels. What matters and what this
  // asserts is that the three are not the same.
  function groundOf(label: string | RegExp): string {
    const card = screen.getByText(label).closest('.card')
    if (card === null) throw new Error(`no hero card for ${String(label)}`)
    const ground = [...card.classList].find((c) => c.startsWith('st-'))
    if (ground === undefined) {
      throw new Error(`the card for ${String(label)} has no state ground`)
    }
    return ground
  }

  it('gives a different colour to what is owed, what is paid and what the card takes', async () => {
    render(await house())
    await screen.findByText('Luz')

    expect(groundOf('Servicios que faltan pagar')).toBe('st-owed')
    expect(groundOf('Servicios que ya pagaste')).toBe('st-paid')
    expect(groundOf(/pagaste con tarjeta de crédito/)).toBe('st-card')
  })

  it('turns the first card green once the month owes nothing', async () => {
    const session = await house()
    const householdId = session.householdId ?? ''
    const bills = await session.db.listPendientes({ householdId })
    for (const bill of bills) {
      await session.db.markPendientePaid({
        householdId,
        pendienteId: bill.id,
        memberId: FLOR,
        authorDisplayName: 'Flor',
        finalAmount: bill.expectedAmount ?? 0,
        paymentDate: DUE(20),
      })
    }
    render(session)
    await screen.findByText(/Pagaron todo en/)

    // The slot that holds what is owed is still the first card; with
    // nothing owed it is not a warning, so it does not wear the warning
    // colour.
    expect(groundOf(/Pagaron todo en/)).toBe('st-paid')
  })
})

// A bill settled with a credit card is the one "pagado" whose money has
// not left: it went to next month's resumen. It used to wear the same
// grey badge as a bill paid in cash, which is the exact confusion Flor
// asked to end -- "que yo me dé cuenta en todos lados que esto todavía
// no entró y que es para el mes que viene".
describe('a servicio paid with a credit card', () => {
  it('wears the card badge, not the grey one every other method gets', async () => {
    const session = await house()
    const householdId = session.householdId ?? ''
    const visa = await session.db.createCard({
      householdId,
      name: 'Visa Santander',
      kind: 'credito',
      currency: 'ARS',
      brand: 'visa',
    })
    const [luz] = await session.db.listPendientes({ householdId })
    if (luz === undefined) throw new Error('no bill to pay')
    await markPendientePaidWithCard({
      db: session.db,
      householdId,
      pendienteId: luz.id,
      cardId: visa.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      finalAmount: 36_800,
      cuotas: 1,
      paymentDate: DUE(20),
    })
    render(session)

    fireEvent.click(await screen.findByRole('button', { name: 'Con tarjeta' }))

    const badge = await screen.findByText('Con Visa Santander')
    expect(badge).toHaveClass('credit')
    expect(badge).not.toHaveClass('soft')
  })
})

// Ordering the month, per direct request: "agregar un orden por en los
// gastos y en los servicios, puede ser por fecha o por orden alfabético --
// o sea fecha de vencimiento".
describe('ordenar los servicios', () => {
  // The rows in the order the screen puts them: each one opens its form
  // from a button labelled with its name.
  const names = (): readonly string[] =>
    screen
      .getAllByRole('button', { name: /^Editar / })
      .map((node) =>
        (node.getAttribute('aria-label') ?? '').slice('Editar '.length),
      )

  it('offers the date this list is about, and the name', async () => {
    render(await house())

    const field = await screen.findByLabelText('Ordenar por')
    const labels = [...field.querySelectorAll('option')].map(
      (option) => option.textContent,
    )
    expect(labels).toEqual(['Vencimiento', 'Nombre'])
  })

  it('starts by vencimiento, so what falls due first is read first', async () => {
    render(await house())

    await screen.findByRole('button', { name: 'Editar Luz' })
    // Luz is due the 10th and Expensas the 13th.
    expect(names()).toEqual(['Luz', 'Expensas'])
  })

  it('sorts alphabetically when that is picked', async () => {
    render(await house())
    await screen.findByRole('button', { name: 'Editar Luz' })

    fireEvent.change(screen.getByLabelText('Ordenar por'), {
      target: { value: 'nombre' },
    })

    expect(names()).toEqual(['Expensas', 'Luz'])
  })

  it('goes back to the vencimiento', async () => {
    render(await house())
    await screen.findByRole('button', { name: 'Editar Luz' })

    const field = screen.getByLabelText('Ordenar por')
    fireEvent.change(field, { target: { value: 'nombre' } })
    fireEvent.change(field, { target: { value: 'fecha' } })

    expect(names()).toEqual(['Luz', 'Expensas'])
  })
})

// What a settled cuenta is worth, when a card paid it.
//
// The figure on a paid row used to be the bill's own expectedAmount,
// which is the estimate it carried before anybody paid it -- and a paid
// bill's estimate is frozen on purpose. So Tarjetas showed the consumo's
// total and Servicios showed the estimate: two stored numbers for one
// gasto, agreeing only on the day the payment was written. Correcting one
// left the other saying something else.
//
// "La página de tarjetas es como se muestra a la vista trayendo los datos
// de o gastos o servicios. No duplica el gasto. El gasto es el mismo en
// los dos casos... es simplemente cómo en la interfaz mostramos el mismo
// dato."
describe('a cuenta a card already paid', () => {
  async function houseWithEdenorCharged(charged: number): Promise<BetaSession> {
    const session = await house()
    const householdId = session.householdId ?? ''
    const visa = await session.db.createCard({
      householdId,
      name: 'Visa',
      kind: 'credito',
      currency: 'ARS',
      brand: 'visa',
    })
    const servicios = await session.db.findOrCreateCategory({
      householdId,
      name: 'Servicios',
    })
    const bill = await session.db.createPendiente({
      householdId,
      categoryId: servicios.id,
      name: 'Edenor',
      dueDate: DUE(18),
      // What it was estimated at, which is not what the card was charged.
      expectedAmount: 42_000,
      recurring: true,
      autoDebit: false,
      paymentMethodId: visa.id,
      currency: 'ARS',
    })
    await markPendientePaidWithCard({
      db: session.db,
      householdId,
      pendienteId: bill.id,
      cardId: visa.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      finalAmount: charged,
      cuotas: 1,
      paymentDate: DUE(18),
      currency: 'ARS',
    })
    return session
  }

  it('is worth what the card was charged, not what it was estimated at', async () => {
    render(await houseWithEdenorCharged(57_300))
    fireEvent.click(await screen.findByRole('button', { name: 'Con tarjeta' }))

    const row = await screen.findByRole('button', { name: 'Editar Edenor' })
    expect(within(row).getByText('$ 57.300')).toBeInTheDocument()
    // The frozen estimate is nowhere on it.
    expect(within(row).queryByText('$ 42.000')).not.toBeInTheDocument()
  })
})

// The mark on a figure that came from last month.
//
// "Pasar recurrentes" copies what the bill said last month, and that is a
// guess: "los precios cambian mes a mes, yo paso todo con el 'pasar
// recurrentes' pero el valor lo tengo que ir tocando a mano... habría que
// ver la forma de ponerle algún flag como 'revisá si el valor es
// correcto'". The figure is shown -- the money has to be budgeted before
// the bill arrives -- and the row says nobody has checked it.
describe('una cuenta con el monto del mes pasado', () => {
  async function houseWithACarriedLuz(
    amountCarried: boolean,
  ): Promise<BetaSession> {
    const session = await house()
    const householdId = session.householdId ?? ''
    const servicios = await session.db.findOrCreateCategory({
      householdId,
      name: 'Servicios',
    })
    await session.db.createPendiente({
      householdId,
      categoryId: servicios.id,
      name: 'Edenor',
      dueDate: DUE(18),
      expectedAmount: 42_000,
      recurring: true,
      autoDebit: false,
      currency: 'ARS',
      amountCarried,
    })
    return session
  }

  it('says so on the row, without hiding the figure', async () => {
    render(await houseWithACarriedLuz(true))

    const row = await screen.findByRole('button', { name: 'Editar Edenor' })
    expect(within(row).getByText('Revisá el monto')).toBeInTheDocument()
    // The guess is still the figure to budget against.
    expect(within(row).getByText('$ 42.000')).toBeInTheDocument()
  })

  it('says nothing on a figure somebody typed', async () => {
    render(await houseWithACarriedLuz(false))

    const row = await screen.findByRole('button', { name: 'Editar Edenor' })
    expect(within(row).queryByText('Revisá el monto')).toBeNull()
  })
})
