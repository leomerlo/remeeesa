import { fireEvent, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { createCard, createCardPurchase } from '@/lib/cards'
import { markPendientePaid } from '@/lib/pendientes'
import { createMemoryHouseholdsDb } from '@/test/memoryHouseholdsDb'
import { renderWithProviders } from '@/test/renderWithProviders'
import { MonthProvider } from '../MonthContext'
import { Gastos } from './Gastos'
import type { BetaSession } from '../data'

const FLOR = 'flor'
// The suite's clock is frozen at 25 Sep 2026, and the screen opens on the
// month that is running.
const DAY = (day: number): Date => new Date(2026, 8, day, 12)

function render(session: BetaSession): void {
  renderWithProviders(
    <MemoryRouter>
      <MonthProvider>
        <Gastos session={session} />
      </MonthProvider>
    </MemoryRouter>,
  )
}

// What pays a cuenta belongs to Servicios, which is where the cuenta is.
// The card half of this screen always left out a consumo that came from a
// bill; the cash half leaned on isService, which markPendientePaid only
// sets when the bill is marked recurring. Per direct feedback, with ARBA
// -- paid every month, bill not flagged -- sitting in the list: "Arba lo
// uso todos los meses... es servicio, me figura como gasto".
describe('what pays a cuenta is not a gasto', () => {
  async function houseWithAPaidBill(recurring: boolean): Promise<BetaSession> {
    const db = createMemoryHouseholdsDb().asUser(FLOR)
    const { household } = await db.createHouseholdAndMembership({
      userId: FLOR,
      name: 'Casa Merlo',
      monthlyBudget: 500_000,
      displayName: 'Flor',
    })
    const casa = await db.findOrCreateCategory({
      householdId: household.id,
      name: 'Casa',
    })
    const bill = await db.createPendiente({
      householdId: household.id,
      categoryId: casa.id,
      name: 'ARBA',
      dueDate: DAY(2),
      expectedAmount: 1,
      recurring,
      autoDebit: false,
      currency: 'ARS',
    })
    await markPendientePaid({
      db,
      householdId: household.id,
      pendienteId: bill.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      finalAmount: 1,
      paymentDate: DAY(2),
    })
    // Something that really is a gasto, so the screen has a list at all.
    await db.createExpense({
      householdId: household.id,
      categoryId: casa.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      name: 'Limpieza aire',
      price: 200_000,
      comments: '',
      expenseDate: DAY(2),
      currency: 'ARS',
      paymentMethodId: null,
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

  it('leaves it out even when the bill is not marked recurring', async () => {
    render(await houseWithAPaidBill(false))

    expect(await screen.findByText('Limpieza aire')).toBeInTheDocument()
    expect(screen.queryByText('ARBA')).toBeNull()
  })

  it('leaves out a recurring one too, as it always did', async () => {
    render(await houseWithAPaidBill(true))

    expect(await screen.findByText('Limpieza aire')).toBeInTheDocument()
    expect(screen.queryByText('ARBA')).toBeNull()
  })
})

// A purchase in cuotas, on the card side of this screen.
//
// The whole price used to stand in the row, and it read as money the
// month had spent: hers was Easy at $228.534 in three, and Tarjetas
// already split it -- the Resumen it lands in only ever asks for one
// cuota. "Es raro ver un monto grande en la pantalla de gastos con
// tarjeta sin saber que son en cuotas... mostrando el valor como cuota y
// quizá una badge que indique en cuotas y cuál es el total."
describe('a purchase in cuotas', () => {
  async function houseWithEasy(cuotas: number): Promise<BetaSession> {
    const db = createMemoryHouseholdsDb().asUser(FLOR)
    const { household } = await db.createHouseholdAndMembership({
      userId: FLOR,
      name: 'Casa Merlo',
      monthlyBudget: 500_000,
      displayName: 'Flor',
    })
    const casa = await db.findOrCreateCategory({
      householdId: household.id,
      name: 'Casa',
    })
    const card = await createCard({
      db,
      householdId: household.id,
      name: 'Visa',
      currency: 'ARS',
    })
    await createCardPurchase({
      db,
      householdId: household.id,
      cardId: card.id,
      categoryId: casa.id,
      memberId: FLOR,
      authorDisplayName: 'Flor',
      name: 'Easy',
      total: 228_534,
      cuotas,
      purchaseDate: DAY(10),
      comments: '',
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

  it('shows the cuota, and keeps the price on a badge', async () => {
    render(await houseWithEasy(3))
    fireEvent.click(await screen.findByRole('button', { name: 'Con tarjeta' }))

    const row = await screen.findByRole('button', { name: 'Editar Easy' })
    // 228.534 in three goes in exactly.
    expect(within(row).getByText('$ 76.178')).toBeInTheDocument()
    expect(within(row).getByText(/3 cuotas/u)).toBeInTheDocument()
    // The price is still said, as a fact about the purchase.
    expect(within(row).getByText(/228\.534 en total/u)).toBeInTheDocument()
  })

  it('counts the cuota in the month, not the whole price', async () => {
    // The figure above the list and the list itself are the same money,
    // so the one has to be what the other comes to.
    render(await houseWithEasy(3))
    fireEvent.click(await screen.findByRole('button', { name: 'Con tarjeta' }))
    await screen.findByRole('button', { name: 'Editar Easy' })

    expect(screen.getAllByText('$ 76.178').length).toBeGreaterThan(1)
    expect(screen.queryByText('$ 228.534')).toBeNull()
  })

  it('says nothing about cuotas when it was paid in one go', async () => {
    render(await houseWithEasy(1))
    fireEvent.click(await screen.findByRole('button', { name: 'Con tarjeta' }))

    const row = await screen.findByRole('button', { name: 'Editar Easy' })
    expect(within(row).getByText('$ 228.534')).toBeInTheDocument()
    expect(within(row).queryByText(/cuotas/u)).toBeNull()
  })
})
