import { screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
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
